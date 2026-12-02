// Pure financial calculations. No DOM, no storage: everything here is unit-tested in tests/.
// Money is summed in integer cents to avoid floating-point drift.
import { addMonths, daysIn, monthOf, monthDiff, parseDate, iso, pad } from './util.js';

export const cents = n => Math.round((+n || 0) * 100);
export const fromCents = c => c / 100;
export const sumAmt = list => fromCents(list.reduce((c, t) => c + cents(t.amount), 0));

export const ASSET_TYPES = ['bank', 'cash', 'savings', 'investment', 'asset'];
export const LIABILITY_TYPES = ['credit', 'loan'];
export const LIQUID_TYPES = ['bank', 'cash'];

/* ---------- periods ---------- */
export function monthBounds(mk) {
  const [y, m] = mk.split('-').map(Number);
  return { from: `${mk}-01`, to: `${mk}-${pad(daysIn(y, m - 1))}` };
}
export const txInMonth = (tx, mk) => tx.filter(t => monthOf(t.date) === mk);
export const txInRange = (tx, from, to) => tx.filter(t => (!from || t.date >= from) && (!to || t.date <= to));

/* ---------- income / expense / savings ---------- */
// Transfers move money between your own accounts, so they are neither income nor expense.
export function totals(tx) {
  const income = sumAmt(tx.filter(t => t.type === 'income'));
  const expense = sumAmt(tx.filter(t => t.type === 'expense'));
  const savings = fromCents(cents(income) - cents(expense));
  const rate = income > 0 ? Math.round(savings / income * 1000) / 10 : null;
  return { income, expense, savings, rate };
}
export const monthTotals = (tx, mk) => totals(txInMonth(tx, mk));

// Percent change from prev to cur, one decimal. null when there is no baseline.
export function pctChange(cur, prev) {
  if (!prev) return null;
  return Math.round((cur - prev) / Math.abs(prev) * 1000) / 10;
}

export function groupByCat(tx) {
  const map = {};
  for (const t of tx) map[t.cat] = (map[t.cat] || 0) + cents(t.amount);
  return Object.entries(map).map(([k, c]) => [k, fromCents(c)]).sort((a, b) => b[1] - a[1]);
}
export function groupBy(tx, key) {
  const map = {};
  for (const t of tx) { const k = t[key] || ''; map[k] = (map[k] || 0) + cents(t.amount); }
  return Object.entries(map).map(([k, c]) => [k, fromCents(c)]).sort((a, b) => b[1] - a[1]);
}

export function monthlySeries(tx, endMk, n) {
  return Array.from({ length: n }, (_, i) => {
    const mk = addMonths(endMk, i - n + 1);
    return { mk, ...monthTotals(tx, mk) };
  });
}
export function categorySeries(tx, catId, endMk, n) {
  return Array.from({ length: n }, (_, i) => {
    const mk = addMonths(endMk, i - n + 1);
    return { mk, value: catSpent(tx, catId, mk) };
  });
}

/* ---------- accounts ---------- */
// Signed effect of one transaction on one account, in cents.
export function accountDelta(t, accId) {
  let c = 0;
  if (t.type === 'income' && t.account === accId) c += cents(t.amount);
  else if (t.type === 'expense' && t.account === accId) c -= cents(t.amount);
  else if (t.type === 'transfer') {
    if (t.account === accId) c -= cents(t.amount);
    if (t.toAccount === accId) c += cents(t.amount);
  }
  return c;
}
// Balance = opening + credits − debits. Liabilities carry a negative balance (amount owed).
export function accountBalance(acc, tx, upTo) {
  let c = cents(acc.opening);
  for (const t of tx) if (!upTo || t.date <= upTo) c += accountDelta(t, acc.id);
  return fromCents(c);
}
export function netWorth(accounts, tx) {
  let assets = 0, liabilities = 0;
  for (const a of accounts) {
    const b = cents(accountBalance(a, tx));
    if (b >= 0) assets += b; else liabilities -= b;
  }
  return { assets: fromCents(assets), liabilities: fromCents(liabilities), net: fromCents(assets - liabilities) };
}
// Money in and out of cash/bank accounts in a month. Transfers between two liquid accounts cancel out.
export function cashFlow(accounts, tx, mk) {
  const liquid = accounts.filter(a => LIQUID_TYPES.includes(a.type)).map(a => a.id);
  let inflow = 0, outflow = 0;
  for (const t of txInMonth(tx, mk)) {
    const net = liquid.reduce((c, id) => c + accountDelta(t, id), 0);
    if (net > 0) inflow += net; else outflow -= net;
  }
  return { inflow: fromCents(inflow), outflow: fromCents(outflow), net: fromCents(inflow - outflow) };
}
// Next due date for a card or loan with a monthly due day, on or after `from`.
export function nextDueDate(dueDay, from) {
  const d = parseDate(from);
  for (let i = 0; i < 2; i++) {
    const y = d.getFullYear(), m = d.getMonth() + i;
    const due = iso(new Date(y, m, Math.min(dueDay, daysIn(y, m))));
    if (due >= from) return due;
  }
  return null;
}
// Months left on a loan with standard amortisation. Infinity when the payment does not cover interest.
export function loanMonthsRemaining(owed, annualRatePct, payment) {
  if (!(owed > 0) || !(payment > 0)) return null;
  const r = (+annualRatePct || 0) / 100 / 12;
  if (r === 0) return Math.ceil(owed / payment);
  if (payment <= owed * r) return Infinity;
  return Math.ceil(-Math.log(1 - r * owed / payment) / Math.log(1 + r));
}

/* ---------- budgets ---------- */
export const catSpent = (tx, catId, mk) =>
  sumAmt(tx.filter(t => t.type === 'expense' && t.cat === catId && monthOf(t.date) === mk));
export const monthSpent = (tx, mk) => sumAmt(tx.filter(t => t.type === 'expense' && monthOf(t.date) === mk));

// Amount available for a category in month mk. With carry-forward, each month's unused (or overspent)
// amount rolls into the next, starting from the month the budget was set (`since`).
export function budgetAvailable(b, tx, catId, mk) {
  if (!b || !(b.amount > 0)) return 0;
  if (!b.carry || !b.since || mk <= b.since) return b.amount;
  let avail = cents(b.amount);
  for (let m = b.since; m < mk; m = addMonths(m, 1)) avail += cents(b.amount) - cents(catSpent(tx, catId, m));
  return fromCents(avail);
}
export function utilization(spent, budget) {
  return budget > 0 ? Math.round(spent / budget * 1000) / 10 : null;
}
export const ALERT_THRESHOLDS = [50, 80, 100];
// Thresholds newly reached when spending moves from `before` to `after`.
export function crossedThresholds(before, after, budget) {
  if (!(budget > 0)) return [];
  return ALERT_THRESHOLDS.filter(th => before * 100 < th * budget && after * 100 >= th * budget);
}
export function yearSpent(tx, year, catId) {
  return sumAmt(tx.filter(t => t.type === 'expense' && t.date.startsWith(year + '-') && (!catId || t.cat === catId)));
}

/* ---------- recurring ---------- */
export function nextDate(dateStr, freq, anchorDay) {
  const d = parseDate(dateStr);
  if (freq === 'weekly') { d.setDate(d.getDate() + 7); return iso(d); }
  if (freq === 'monthly') {
    const y = d.getFullYear(), m = d.getMonth() + 1;
    return iso(new Date(y, m, Math.min(anchorDay, daysIn(y, m))));
  }
  if (freq === 'yearly') {
    const y = d.getFullYear() + 1, m = d.getMonth();
    return iso(new Date(y, m, Math.min(anchorDay, daysIn(y, m))));
  }
  throw new Error('Unknown frequency ' + freq);
}
// Deterministic id: two devices generating the same occurrence produce the same record, never a duplicate.
export const occurrenceId = (ruleId, date) => `r_${ruleId}_${date}`;
export function dueOccurrences(rule, upTo, limit = 1000) {
  const dates = [];
  let d = rule.next;
  while (d <= upTo && dates.length < limit) { dates.push(d); d = nextDate(d, rule.freq, rule.day); }
  return { dates, next: d };
}
// Generates transactions for auto rules. `exists(id)` must return true for ids present or deleted.
export function generateRecurring(rules, today, exists) {
  const created = [], updatedRules = [];
  for (const r of rules) {
    if (r.mode === 'remind') continue;
    const { dates, next } = dueOccurrences(r, today);
    if (!dates.length) continue;
    for (const date of dates) {
      const id = occurrenceId(r.id, date);
      if (exists(id)) continue;
      created.push({ id, type: r.type, amount: r.amount, cat: r.cat, account: r.account, toAccount: r.toAccount, note: r.note, member: r.member, date, recurId: r.id });
    }
    updatedRules.push({ ...r, next });
  }
  return { created, updatedRules };
}

/* ---------- goals ---------- */
export function goalProgress(goal, saved, today) {
  const target = +goal.target || 0;
  const pct = target > 0 ? Math.min(100, Math.round(saved / target * 1000) / 10) : 0;
  const remaining = Math.max(0, fromCents(cents(target) - cents(saved)));
  let perMonth = null, monthsLeft = null;
  if (goal.deadline && remaining > 0) {
    monthsLeft = Math.max(1, monthDiff(monthOf(today), monthOf(goal.deadline)) + 1);
    perMonth = Math.ceil(remaining / monthsLeft * 100) / 100;
  }
  return { pct, remaining, perMonth, monthsLeft };
}

/* ---------- linked categories (e.g. Investments → investment account) ---------- */
// A category can point at one of your own accounts: a specific one (linkAccount) or the first of a
// type (linkType). Paying into it is then a transfer, so it moves money instead of counting as spending.
export const SAVE_TYPES = ['savings', 'investment'];
export function linkTarget(cat, accounts, fromId) {
  if (!cat || cat.type !== 'expense' || (!cat.linkAccount && !cat.linkType)) return null;
  const live = accounts.filter(a => !a.archived && a.id !== fromId);
  return live.find(a => a.id === cat.linkAccount) || (cat.linkType ? live.find(a => a.type === cat.linkType) : null) || null;
}
// Turns an expense in a linked category into a transfer to the linked account. The category is kept,
// so the transaction still shows as "Investments". Anything else is returned unchanged.
export function applyCategoryLink(t, cats, accounts) {
  if (t.type !== 'expense') return t;
  const target = linkTarget(cats.find(c => c.id === t.cat), accounts, t.account);
  return target ? { ...t, type: 'transfer', toAccount: target.id } : t;
}
// Money moved from cash/bank accounts into savings and investment accounts in a month.
export function savedInMonth(accounts, tx, mk) {
  const type = Object.fromEntries(accounts.map(a => [a.id, a.type]));
  return sumAmt(txInMonth(tx, mk).filter(t => t.type === 'transfer' &&
    LIQUID_TYPES.includes(type[t.account]) && SAVE_TYPES.includes(type[t.toAccount])));
}

/* ---------- sync merge ---------- */
export const COLLECTIONS = ['tx', 'cats', 'accounts', 'recurring', 'presets', 'goals'];
export const DOCS = ['budgets', 'prefs'];
// Last-write-wins merge of one remote record into local state. Returns true when local state changed.
export function applyRecord(state, rec) {
  if (DOCS.includes(rec.kind)) {
    if ((state[rec.kind]?.updatedAt || 0) >= rec.updatedAt) return false;
    state[rec.kind] = { ...rec.data, updatedAt: rec.updatedAt };
    return true;
  }
  if (!COLLECTIONS.includes(rec.kind)) return false;
  const key = `${rec.kind}:${rec.id}`;
  const arr = state[rec.kind];
  const i = arr.findIndex(x => x.id === rec.id);
  const localT = i >= 0 ? (arr[i].updatedAt || 0) : (state.tombstones[key] || 0);
  if (localT >= rec.updatedAt) return false;
  if (rec.deleted) {
    if (i >= 0) arr.splice(i, 1);
    state.tombstones[key] = rec.updatedAt;
  } else {
    const obj = { ...rec.data, id: rec.id, updatedAt: rec.updatedAt };
    if (i >= 0) arr[i] = obj; else arr.push(obj);
    delete state.tombstones[key];
  }
  return true;
}
