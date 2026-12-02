// SpendAnalyser UI. Calculations live in calc.js (unit-tested); this file wires state, views and events.
import { uid, iso, parseDate, todayIso, monthOf, monthKey, daysIn, addMonths, addDays, round2, esc } from './util.js';
import * as C from './calc.js';
import { parseCsv, toCsv, parseAmount, parseDateFmt, detectDateFormat, detectDecimal, guessColumns } from './csv.js';
import { buildXlsx } from './xlsx.js';
import { deriveKey, encryptJson, decryptJson, randomSalt } from './crypto.js';
import * as store from './store.js';
import { SupabaseSync } from './sync.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const LEGACY_KEY = 'spendanalyser.v1';
const FALLBACK_KEY = 'spendanalyser.v2';

/* ================= defaults & persistence ================= */
const DEFAULT_CATS = [
  ['food', 'Food & Dining', '🍔', '#f97316', 'expense'], ['groceries', 'Groceries', '🛒', '#22c55e', 'expense'],
  ['transport', 'Transport', '🚌', '#3b82f6', 'expense'], ['shopping', 'Shopping', '🛍️', '#ec4899', 'expense'],
  ['bills', 'Bills', '💡', '#eab308', 'expense'], ['home', 'Home & Rent', '🏠', '#8b5cf6', 'expense'],
  ['health', 'Health', '💊', '#14b8a6', 'expense'], ['fun', 'Fun', '🎬', '#ef4444', 'expense'],
  ['travel', 'Travel', '✈️', '#06b6d4', 'expense'], ['subs', 'Subscriptions', '🔁', '#6366f1', 'expense'],
  ['invest', 'Investments', '📈', '#0d9488', 'expense', 'investment'], ['saving', 'Savings', '🐷', '#84cc16', 'expense', 'savings'],
  ['interest', 'Interest & fees', '🏦', '#a16207', 'expense'], ['other', 'Other', '📦', '#64748b', 'expense'],
  ['salary', 'Salary', '💼', '#16a34a', 'income'], ['gift', 'Gifts', '🎁', '#d946ef', 'income'],
  ['other-in', 'Other income', '💰', '#0ea5e9', 'income'],
].map(([id, name, emoji, color, type, linkType]) => ({ id, name, emoji, color, type, ...(linkType ? { linkType } : {}), updatedAt: 0 }));
const PALETTE = ['#f97316', '#22c55e', '#3b82f6', '#ec4899', '#eab308', '#8b5cf6', '#14b8a6', '#ef4444', '#06b6d4', '#6366f1', '#84cc16', '#f43f5e'];
const ACCOUNT_TYPES = { bank: ['🏦', 'Bank'], cash: ['💵', 'Cash'], savings: ['🐷', 'Savings'], investment: ['📈', 'Investment'], asset: ['🏡', 'Other asset'], credit: ['💳', 'Credit card'], loan: ['📄', 'Loan'] };
const CURRENCIES = ['EUR', 'USD', 'GBP', 'DKK', 'SEK', 'NOK', 'CHF', 'INR', 'JPY', 'AUD', 'CAD', 'SGD', 'AED', 'CNY', 'BRL', 'ZAR', 'PLN'];

const defaultState = () => ({
  tx: [],
  cats: DEFAULT_CATS.map(c => ({ ...c })),
  accounts: [{ id: 'main', name: 'Main account', type: 'bank', opening: 0, updatedAt: 0 }, { id: 'cash', name: 'Cash', type: 'cash', opening: 0, updatedAt: 0 }],
  recurring: [],
  presets: [
    { id: 'p_coffee', amount: 3.5, cat: 'food', note: 'Coffee', type: 'expense', updatedAt: 0 },
    { id: 'p_lunch', amount: 12, cat: 'food', note: 'Lunch', type: 'expense', updatedAt: 0 },
    { id: 'p_bus', amount: 2.5, cat: 'transport', note: 'Bus', type: 'expense', updatedAt: 0 },
  ],
  goals: [],
  budgets: { total: 0, byCat: {}, annualTotal: 0, annualByCat: {}, updatedAt: 0 },
  prefs: { currency: 'EUR', members: [], updatedAt: 0 },
  tombstones: {},
  local: { theme: 'system', pinHash: null, pinLen: 0, defaultAccount: 'main', alerts: {}, notify: false, dirty: {}, sync: null, lastReminderDay: '' },
});

function normalize(s) {
  const d = defaultState();
  s = { ...d, ...s, local: { ...d.local, ...(s.local || {}) }, prefs: { ...d.prefs, ...(s.prefs || {}) }, budgets: { ...d.budgets, ...(s.budgets || {}) } };
  for (const k of C.COLLECTIONS) if (!Array.isArray(s[k])) s[k] = d[k];
  for (const [id, b] of Object.entries(s.budgets.byCat)) if (typeof b === 'number') s.budgets.byCat[id] = { amount: b };
  if (!s.accounts.length) s.accounts = d.accounts;
  const acc0 = s.accounts[0].id;
  s.tx.forEach(t => { if (!t.account) t.account = acc0; if (t.updatedAt == null) t.updatedAt = t.ts || 1; });
  s.recurring.forEach(r => { if (!r.account) r.account = acc0; if (!r.mode) r.mode = 'auto'; });
  s.tombstones ||= {};
  // New built-in categories (e.g. Investments) reach existing users too, ahead of "Other", unless they deleted them.
  for (const c of d.cats) {
    if (s.cats.some(x => x.id === c.id) || s.tombstones[`cats:${c.id}`]) continue;
    const i = s.cats.findIndex(x => x.id === 'interest' || x.id === 'other');
    s.cats.splice(i < 0 ? s.cats.length : i, 0, c);
  }
  s.local.dirty ||= {};
  s.local.alerts ||= {};
  return s;
}

function migrateV1(old) {
  return {
    tx: old.tx || [], cats: old.cats, recurring: old.recurring || [], presets: old.presets,
    budgets: { total: old.budgets?.total || 0, byCat: old.budgets?.byCat || {}, annualTotal: 0, annualByCat: {}, updatedAt: 1 },
    prefs: { currency: old.settings?.currency || 'EUR', members: [], updatedAt: 1 },
    local: { theme: old.settings?.theme || 'system', pinHash: old.settings?.pinHash || null, pinLen: old.settings?.pinLen || 0 },
  };
}

let state;
let useIdb = true;
async function loadState() {
  let s = null;
  try { s = await store.kvGet('state'); } catch { useIdb = false; }
  if (!s) {
    try {
      const fallback = localStorage.getItem(FALLBACK_KEY);
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (fallback) s = JSON.parse(fallback);
      else if (legacy) s = migrateV1(JSON.parse(legacy));
    } catch { /* unreadable storage: start fresh */ }
  }
  return normalize(s || defaultState());
}
let saveQueued = false;
function save() {
  if (saveQueued) return;
  saveQueued = true;
  queueMicrotask(async () => {
    saveQueued = false;
    try {
      if (useIdb) await store.kvSet('state', state);
      else localStorage.setItem(FALLBACK_KEY, JSON.stringify(state));
    } catch { toast('Could not save — storage is unavailable'); }
  });
}

/* ================= record mutations (all changes go through these, so sync sees them) ================= */
let lastT = 0;
const now = () => (lastT = Math.max(Date.now(), lastT + 1));
const markDirty = (key, t) => { state.local.dirty[key] = t; };
function put(kind, obj) {
  obj.updatedAt = now();
  const arr = state[kind], i = arr.findIndex(x => x.id === obj.id);
  if (i >= 0) arr[i] = obj; else arr.push(obj);
  delete state.tombstones[`${kind}:${obj.id}`];
  markDirty(`${kind}:${obj.id}`, obj.updatedAt);
  return obj;
}
function del(kind, id) {
  const t = now();
  state[kind] = state[kind].filter(x => x.id !== id);
  state.tombstones[`${kind}:${id}`] = t;
  markDirty(`${kind}:${id}`, t);
}
function putDoc(kind, patch) {
  state[kind] = { ...state[kind], ...patch, updatedAt: now() };
  markDirty(`${kind}:${kind}`, state[kind].updatedAt);
}
async function putReceipt(id, dataUrl) { await store.receiptPut(id, dataUrl); markDirty(`receipt:${id}`, now()); }
async function delReceipt(id) { try { await store.receiptDel(id); } catch { /* already gone */ } markDirty(`receipt:${id}`, now()); }
function commit() { save(); scheduleSync(); render(); }

/* ================= lookups & formatting ================= */
const ui = { tab: 'home', month: monthKey(new Date()), q: '', fType: '', fCat: '', fAcc: '', range: 'all', from: '', to: '', selectMode: false, selected: new Set(), statCat: '', editAcc: null, editGoal: null, bank: null };
let fmtCache = {};
function money(n, compact) {
  const cur = state.prefs.currency, k = cur + (compact ? 'c' : '');
  if (!fmtCache[k]) {
    try { fmtCache[k] = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: compact ? 0 : 2 }); }
    catch { fmtCache[k] = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }); }
  }
  return fmtCache[k].format(n);
}
const cat = id => state.cats.find(c => c.id === id) || { id, name: id ? 'Unknown' : 'Transfer', emoji: id ? '❔' : '⇄', color: '#94a3b8', type: 'expense' };
const acc = id => state.accounts.find(a => a.id === id) || { id, name: 'Unknown account', type: 'bank', opening: 0 };
const liveAccounts = () => state.accounts.filter(a => !a.archived);
const isLiability = a => C.LIABILITY_TYPES.includes(a.type);
const monthLabel = mk => parseDate(mk + '-01').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shortMonth = mk => parseDate(mk + '-01').toLocaleDateString(undefined, { month: 'short' });
function fmtDay(s) {
  const t = todayIso();
  if (s === t) return 'Today';
  if (s === addDays(t, -1)) return 'Yesterday';
  if (s === addDays(t, 1)) return 'Tomorrow';
  const d = parseDate(s);
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
const sortTx = (a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0);
const pct = n => (n == null ? '—' : `${n}%`);

/* ================= recurring & reminders ================= */
function runRecurring() {
  const ids = new Set(state.tx.map(t => t.id));
  const { created, updatedRules } = C.generateRecurring(state.recurring, todayIso(), id => ids.has(id) || !!state.tombstones['tx:' + id]);
  created.forEach(t => put('tx', { ...t, ts: Date.now() }));
  for (const r of updatedRules) if (state.recurring.find(x => x.id === r.id)?.next !== r.next) put('recurring', r);
  return created.length;
}
function upcoming(days = 7) {
  const t = todayIso(), until = addDays(t, days), items = [];
  for (const r of state.recurring) if (r.mode === 'remind' && r.next <= until) items.push({ kind: 'rule', r, date: r.next });
  for (const a of liveAccounts()) {
    if (!['credit', 'loan'].includes(a.type) || !a.dueDay) continue;
    const owed = -C.accountBalance(a, state.tx);
    if (!(owed > 0)) continue;
    const date = C.nextDueDate(+a.dueDay, t);
    if (date && date <= until) items.push({ kind: 'due', a, date, owed });
  }
  return items.sort((x, y) => x.date.localeCompare(y.date));
}
function logReminder(ruleId, skip) {
  const r = state.recurring.find(x => x.id === ruleId);
  if (!r) return;
  if (!skip) {
    const id = C.occurrenceId(r.id, r.next);
    if (!state.tx.some(t => t.id === id)) {
      const before = budgetSnapshot(monthOf(r.next), r.cat);
      put('tx', { id, type: r.type, amount: r.amount, cat: r.cat, account: r.account, toAccount: r.toAccount, note: r.note, member: r.member, date: r.next, recurId: r.id, ts: Date.now() });
      if (r.type === 'expense') fireAlerts(monthOf(r.next), r.cat, before);
    }
  }
  put('recurring', { ...r, next: C.nextDate(r.next, r.freq, r.day) });
  toast(skip ? 'Skipped' : `${r.note || cat(r.cat).name} logged`);
  commit();
}

/* ================= alerts & notifications ================= */
function budgetSnapshot(mk, catId) {
  return { month: C.monthSpent(state.tx, mk), cat: catId ? C.catSpent(state.tx, catId, mk) : 0, year: C.yearSpent(state.tx, mk.slice(0, 4)), yearCat: catId ? C.yearSpent(state.tx, mk.slice(0, 4), catId) : 0 };
}
function fireAlerts(mk, catId, before) {
  if (mk !== monthKey(new Date())) return;
  const after = budgetSnapshot(mk, catId), b = state.budgets, msgs = [];
  const add = (scope, ths, label, spent, limit) => ths.forEach(th => {
    const key = `${scope}|${th}`;
    if (state.local.alerts[key]) return;
    state.local.alerts[key] = 1;
    msgs.push({ th, text: `${label}: ${th}% used (${money(spent)} of ${money(limit)})` });
  });
  add(`${mk}|total`, C.crossedThresholds(before.month, after.month, b.total), 'Monthly budget', after.month, b.total);
  const cb = b.byCat[catId];
  if (cb?.amount) {
    const avail = C.budgetAvailable(cb, state.tx, catId, mk);
    add(`${mk}|${catId}`, C.crossedThresholds(before.cat, after.cat, avail), `${cat(catId).name} budget`, after.cat, avail);
  }
  const y = mk.slice(0, 4);
  add(`${y}|year`, C.crossedThresholds(before.year, after.year, b.annualTotal), `${y} annual budget`, after.year, b.annualTotal);
  if (b.annualByCat[catId]) add(`${y}|year|${catId}`, C.crossedThresholds(before.yearCat, after.yearCat, b.annualByCat[catId]), `${y} ${cat(catId).name} budget`, after.yearCat, b.annualByCat[catId]);
  if (!msgs.length) return;
  msgs.sort((a, b2) => b2.th - a.th);
  setTimeout(() => toast((msgs[0].th >= 100 ? '🚨 ' : '⚠️ ') + msgs[0].text), 1200);
  msgs.forEach(m => notify('Budget alert', m.text));
}
async function notify(title, body) {
  if (!state.local.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: 'icons/icon-192.png' });
    else new Notification(title, { body, icon: 'icons/icon-192.png' });
  } catch { /* notifications unsupported here */ }
}
function dailyReminderCheck() {
  const t = todayIso();
  if (state.local.lastReminderDay === t) return;
  const due = upcoming(3);
  if (due.length) notify('Bills due soon', due.map(d => `${d.kind === 'rule' ? (d.r.note || cat(d.r.cat).name) : d.a.name} · ${fmtDay(d.date)}`).join('\n'));
  state.local.lastReminderDay = t;
  save();
}

/* ================= rendering ================= */
const view = $('#view');
function render() {
  $$('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  $('#lockBtn').hidden = !state.local.pinHash;
  drawSyncBadge();
  const views = { home: viewHome, history: viewHistory, stats: viewStats, accounts: viewAccounts, plan: viewPlan, settings: viewSettings };
  view.innerHTML = (views[ui.tab] || viewHome)();
}

function monthNav() {
  const isCurrent = ui.month === monthKey(new Date());
  return `<div class="month-nav">
    <button data-act="month" data-dir="-1" aria-label="Previous month">‹</button>
    <strong>${esc(monthLabel(ui.month))}</strong>
    <button data-act="month" data-dir="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>›</button>
  </div>`;
}
function delta(cur, prev, upIsGood, unit = '%') {
  const p = unit === 'pts' ? (cur == null || prev == null ? null : round2(cur - prev)) : C.pctChange(cur, prev);
  if (p == null) return '<span class="muted small">no prior data</span>';
  if (p === 0) return '<span class="muted small">no change</span>';
  const good = (p > 0) === upIsGood;
  return `<span class="small ${good ? 'income' : 'expense'}">${p > 0 ? '▲' : '▼'} ${Math.abs(p)}${unit === 'pts' ? ' pts' : '%'}</span>`;
}
function bar(value, limit, color) {
  const p = limit > 0 ? Math.min(100, value / limit * 100) : 0;
  const cls = color ? '' : value > limit ? 'over' : p >= 80 ? 'warn' : p >= 50 ? 'mid' : '';
  return `<div class="bar ${cls}"><i style="width:${p}%${color ? `;background:${color}` : ''}"></i></div>`;
}

function txItem(t) {
  const c = cat(t.cat);
  const transfer = t.type === 'transfer';
  const sign = t.type === 'income' ? '+' : transfer ? '' : '−';
  const title = t.note || (transfer ? (t.cat ? c.name : `${acc(t.account).name} → ${acc(t.toAccount).name}`) : c.name);
  const sub = transfer ? `${t.cat && t.note ? c.name + ' · ' : t.cat ? '' : 'Transfer · '}${acc(t.account).name} → ${acc(t.toAccount).name}` : `${c.name}${state.accounts.length > 1 ? ' · ' + acc(t.account).name : ''}`;
  const sel = ui.selectMode;
  return `<li class="tx${sel && ui.selected.has(t.id) ? ' selected' : ''}" data-act="${sel ? 'toggle-sel' : 'edit-tx'}" data-id="${esc(t.id)}">
    ${sel ? `<input type="checkbox" tabindex="-1" ${ui.selected.has(t.id) ? 'checked' : ''} aria-label="Select">` : ''}
    <div class="ico" style="background:${c.color}22">${c.emoji}</div>
    <div class="body"><div class="title">${esc(title)}</div>
      <div class="sub">${esc(sub)} · ${esc(fmtDay(t.date))}${t.recurId ? ' · 🔁' : ''}${t.receiptId ? ' · 📎' : ''}${t.member ? ' · ' + esc(t.member) : ''}</div></div>
    <div class="amt ${transfer ? '' : t.type}">${sign}${money(t.amount)}</div>
  </li>`;
}

function upcomingCard() {
  const items = upcoming(7);
  if (!items.length) return '';
  const t = todayIso();
  return `<div class="card"><h3>Due soon <span class="muted small">next 7 days</span></h3><ul class="list">${items.map(it => it.kind === 'rule'
    ? `<li class="tx static"><div class="ico" style="background:${cat(it.r.cat).color}22">${cat(it.r.cat).emoji}</div>
        <div class="body"><div class="title">${esc(it.r.note || cat(it.r.cat).name)}</div><div class="sub ${it.date < t ? 'expense' : ''}">${it.date < t ? 'Overdue · ' : ''}${esc(fmtDay(it.date))} · ${money(it.r.amount)}</div></div>
        <button class="btn small primary" data-act="log-reminder" data-id="${it.r.id}">Log</button><button class="btn small" data-act="skip-reminder" data-id="${it.r.id}">Skip</button></li>`
    : `<li class="tx static"><div class="ico" style="background:#f9731622">${ACCOUNT_TYPES[it.a.type][0]}</div>
        <div class="body"><div class="title">${esc(it.a.name)} payment</div><div class="sub">Due ${esc(fmtDay(it.date))} · owed ${money(it.owed)}${it.a.emi ? ' · EMI ' + money(it.a.emi) : ''}</div></div>
        <button class="btn small primary" data-act="pay-account" data-id="${it.a.id}">Pay</button></li>`).join('')}</ul></div>`;
}

/* ---------- Home: monthly dashboard ---------- */
function viewHome() {
  const mk = ui.month, prevMk = addMonths(mk, -1);
  const cur = C.monthTotals(state.tx, mk), prev = C.monthTotals(state.tx, prevMk);
  const cf = C.cashFlow(state.accounts, state.tx, mk);
  const saved = C.savedInMonth(state.accounts, state.tx, mk);
  const nw = C.netWorth(state.accounts, state.tx);
  const isCurrent = mk === monthKey(new Date());
  const today = new Date();
  const daysLeft = isCurrent ? daysIn(today.getFullYear(), today.getMonth()) - today.getDate() + 1 : 0;
  const budget = +state.budgets.total || 0;
  const util = C.utilization(cur.expense, budget);

  const watch = state.cats.filter(c => state.budgets.byCat[c.id]?.amount).map(c => {
    const avail = C.budgetAvailable(state.budgets.byCat[c.id], state.tx, c.id, mk);
    const spent = C.catSpent(state.tx, c.id, mk);
    return { c, spent, avail, u: C.utilization(spent, avail) ?? 100 };
  }).filter(x => x.u >= 50).sort((a, b) => b.u - a.u);

  const budgetCard = budget > 0 || watch.length ? `<div class="card"><h3>Budgets ${budget ? `<span class="muted small">${pct(util)} used</span>` : ''}</h3>
      ${budget ? `${bar(cur.expense, budget)}<p class="small ${cur.expense > budget ? 'expense' : 'muted'}" style="margin:8px 0 12px">${cur.expense > budget ? `Over budget by ${money(cur.expense - budget)}` : `${money(budget - cur.expense)} left of ${money(budget)}${isCurrent ? ` · about <b>${money((budget - cur.expense) / daysLeft)}</b>/day` : ''}`}</p>` : ''}
      ${watch.map(w => `<div class="cat-row"><span>${w.c.emoji}</span><span>${esc(w.c.name)}</span><b>${pct(w.u)} <span class="muted small">${money(w.spent)} / ${money(w.avail)}</span></b>${bar(w.spent, w.avail)}</div>`).join('')}
    </div>` : `<div class="card"><h3>No budget yet</h3><p class="muted small" style="margin:0 0 10px">Set monthly or category limits to get 50%, 80% and 100% alerts.</p><button class="btn" data-tab="plan">Set budgets</button></div>`;

  const byCat = C.groupByCat(C.txInMonth(state.tx, mk).filter(t => t.type === 'expense')).slice(0, 5);
  const recent = [...state.tx].sort(sortTx).slice(0, 6);

  return `${monthNav()}
  <div class="card">
    <div class="tiles">
      <div><span class="lbl">Income</span><b class="income">${money(cur.income)}</b>${delta(cur.income, prev.income, true)}</div>
      <div><span class="lbl">Expenses</span><b class="expense">${money(cur.expense)}</b>${delta(cur.expense, prev.expense, false)}</div>
      <div><span class="lbl">Net savings</span><b>${money(cur.savings)}</b>${delta(cur.savings, prev.savings, true)}</div>
      <div><span class="lbl">Savings rate</span><b>${pct(cur.rate)}</b>${delta(cur.rate, prev.rate, true, 'pts')}</div>
    </div>
    <p class="muted small" style="margin:10px 0 0">Compared with ${esc(monthLabel(prevMk))}. Transfers between your accounts are excluded.</p>
  </div>
  <div class="card"><h3>Net cash flow <span class="muted small">cash &amp; bank accounts</span></h3>
    <div class="summary">
      <div><div class="lbl">In</div><div class="val income">${money(cf.inflow)}</div></div>
      <div><div class="lbl">Out</div><div class="val expense">${money(cf.outflow)}</div></div>
      <div><div class="lbl">Net</div><div class="val">${money(cf.net)}</div></div>
    </div>
    ${saved ? `<p class="small" style="margin:10px 0 0">📈 Saved &amp; invested <b>${money(saved)}</b> <span class="muted">· included in Out, not in Expenses</span></p>` : ''}
    <button class="linkish" data-tab="accounts">Net worth <b>${money(nw.net)}</b> ›</button>
  </div>
  ${budgetCard}
  ${upcomingCard()}
  <div class="card"><h3>Quick add <span class="muted small">one tap logs it today</span></h3>
    <div class="presets">${state.presets.map(p => `<button class="chip" data-act="preset" data-id="${p.id}">${cat(p.cat).emoji} ${esc(p.note || cat(p.cat).name)} · ${money(p.amount)}</button>`).join('') || '<span class="muted small">Tick “Save as quick button” when adding to create one.</span>'}</div>
  </div>
  ${byCat.length ? `<div class="card"><h3>Top categories <button class="btn small" data-tab="stats">Analyse</button></h3>${byCat.map(([id, v]) => catRow(id, v, cur.expense)).join('')}</div>` : ''}
  <div class="card"><h3>Recent <button class="btn small" data-tab="history">See all</button></h3>
    ${recent.length ? `<ul class="list">${recent.map(txItem).join('')}</ul>` : `<div class="empty">No transactions yet.<br>Tap <b>+</b> to log your first expense, or load demo data in Settings.</div>`}
  </div>`;
}
function catRow(catId, value, total) {
  const c = cat(catId), p = total > 0 ? Math.round(value / total * 100) : 0;
  return `<div class="cat-row"><span>${c.emoji}</span><span>${esc(c.name)}</span><b>${money(value)} <span class="muted small">${p}%</span></b>${bar(value, total, c.color)}</div>`;
}

/* ---------- History ---------- */
function rangeBounds() {
  const t = todayIso(), cur = monthKey(new Date()), y = t.slice(0, 4);
  switch (ui.range) {
    case 'this-month': return C.monthBounds(cur);
    case 'last-month': return C.monthBounds(addMonths(cur, -1));
    case '30d': return { from: addDays(t, -29), to: t };
    case '90d': return { from: addDays(t, -89), to: t };
    case 'this-year': return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'last-year': return { from: `${+y - 1}-01-01`, to: `${+y - 1}-12-31` };
    case 'custom': return { from: ui.from, to: ui.to };
    default: return { from: '', to: '' };
  }
}
function filteredTx() {
  const q = ui.q.trim().toLowerCase(), { from, to } = rangeBounds();
  return C.txInRange(state.tx, from, to).filter(t =>
    (!ui.fType || t.type === ui.fType) && (!ui.fCat || t.cat === ui.fCat) &&
    (!ui.fAcc || t.account === ui.fAcc || t.toAccount === ui.fAcc) &&
    (!q || (t.note || '').toLowerCase().includes(q) || cat(t.cat).name.toLowerCase().includes(q) || String(t.amount).includes(q) || (t.member || '').toLowerCase().includes(q))
  ).sort(sortTx);
}
const opt = (v, label, selected) => `<option value="${esc(v)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
function viewHistory() {
  const list = filteredTx();
  const groups = {};
  for (const t of list) (groups[t.date] ||= []).push(t);
  const body = Object.entries(groups).map(([d, items]) => {
    const net = items.reduce((a, t) => a + (t.type === 'income' ? C.cents(t.amount) : t.type === 'expense' ? -C.cents(t.amount) : 0), 0) / 100;
    return `<div class="day-head"><span>${esc(fmtDay(d))}</span><span>${net > 0 ? '+' : net < 0 ? '−' : ''}${money(Math.abs(net))}</span></div><ul class="list">${items.map(txItem).join('')}</ul>`;
  }).join('');
  const tot = C.totals(list);
  const nSel = ui.selected.size;
  const ranges = [['all', 'All time'], ['this-month', 'This month'], ['last-month', 'Last month'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['this-year', 'This year'], ['last-year', 'Last year'], ['custom', 'Custom range…']];
  return `<div class="filters">
      <input type="search" id="q" placeholder="Search notes, categories, amounts" value="${esc(ui.q)}">
      <select id="fRange">${ranges.map(([v, l]) => opt(v, l, ui.range === v)).join('')}</select>
      <select id="fType">${opt('', 'All types')}${opt('expense', 'Expenses', ui.fType === 'expense')}${opt('income', 'Income', ui.fType === 'income')}${opt('transfer', 'Transfers', ui.fType === 'transfer')}</select>
      <select id="fCat">${opt('', 'All categories')}${state.cats.map(c => opt(c.id, `${c.emoji} ${c.name}`, ui.fCat === c.id)).join('')}</select>
      <select id="fAcc">${opt('', 'All accounts')}${state.accounts.map(a => opt(a.id, a.name, ui.fAcc === a.id)).join('')}</select>
      ${ui.range === 'custom' ? `<input type="date" id="fFrom" value="${esc(ui.from)}" aria-label="From"><input type="date" id="fTo" value="${esc(ui.to)}" aria-label="To">` : ''}
    </div>
    ${ui.selectMode ? `<div class="card bulk">
      <div class="bulk-head"><b>${nSel} selected</b><button class="btn small" data-act="select-all">${nSel === list.length && nSel ? 'Clear' : 'Select all ' + list.length}</button><button class="btn small" data-act="select-done">Done</button></div>
      <div class="filters" style="margin:10px 0 0">
        <select id="bulkCat" ${nSel ? '' : 'disabled'}>${opt('', 'Set category…')}${state.cats.map(c => opt(c.id, `${c.emoji} ${c.name}`)).join('')}</select>
        <select id="bulkAcc" ${nSel ? '' : 'disabled'}>${opt('', 'Set account…')}${liveAccounts().map(a => opt(a.id, a.name)).join('')}</select>
        <input type="date" id="bulkDate" ${nSel ? '' : 'disabled'} aria-label="Set date" title="Set date">
        <button class="btn danger" data-act="bulk-delete" ${nSel ? '' : 'disabled'}>Delete ${nSel || ''}</button>
      </div></div>` : ''}
    <div class="card" id="historyList">
      <div class="list-head"><span class="muted small">${list.length} transaction${list.length === 1 ? '' : 's'} · in <span class="income">${money(tot.income)}</span> · out <span class="expense">${money(tot.expense)}</span></span>
        <span class="btn-row">${ui.selectMode ? '' : '<button class="btn small" data-act="select-mode">Select</button>'}<button class="btn small" data-act="export-csv">CSV</button><button class="btn small" data-act="export-xlsx">Excel</button></span></div>
      ${body || '<div class="empty">Nothing matches.</div>'}
    </div>`;
}

/* ---------- Stats: category analytics ---------- */
function donut(entries) {
  const total = entries.reduce((a, [, v]) => a + v, 0), r = 52, Cc = 2 * Math.PI * r;
  let accum = 0;
  const arcs = entries.map(([id, v]) => {
    const len = v / total * Cc;
    const s = `<circle r="${r}" cx="70" cy="70" fill="none" stroke="${cat(id).color}" stroke-width="22" stroke-dasharray="${len} ${Cc - len}" stroke-dashoffset="${-accum}" transform="rotate(-90 70 70)"><title>${esc(cat(id).name)}: ${money(v)}</title></circle>`;
    accum += len;
    return s;
  }).join('');
  return `<svg viewBox="0 0 140 140" width="150" height="150" role="img" aria-label="Spending by category">${arcs}
    <text x="70" y="66" text-anchor="middle">Total</text><text x="70" y="82" text-anchor="middle" class="strong">${esc(money(total, true))}</text></svg>`;
}
function bars(values, labels, color, H = 110) {
  const n = values.length, max = Math.max(...values.map(v => v.value), 1), W = 310, bw = W / n;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img">${values.map((v, i) => {
    const h = v.value / max * (H - 18);
    return `<rect x="${i * bw + Math.min(2, bw * .15)}" y="${H - 14 - h}" width="${Math.max(bw - Math.min(4, bw * .3), 1)}" height="${h}" rx="2" fill="${v.color || color}"><title>${esc(v.title)}</title></rect>`;
  }).join('')}${labels.map(([i, l]) => `<text x="${(i + .5) * bw}" y="${H - 2}" text-anchor="middle">${esc(l)}</text>`).join('')}</svg>`;
}
function viewStats() {
  const mk = ui.month, prevMk = addMonths(mk, -1);
  const exp = C.txInMonth(state.tx, mk).filter(t => t.type === 'expense');
  const total = C.sumAmt(exp);
  const entries = C.groupByCat(exp);
  const expCats = state.cats.filter(c => c.type === 'expense');
  const rows = expCats.map(c => {
    const now_ = C.catSpent(state.tx, c.id, mk), last = C.catSpent(state.tx, c.id, prevMk);
    const avg = C.categorySeries(state.tx, c.id, prevMk, 6).reduce((a, x) => a + x.value, 0) / 6;
    return { c, now_, last, avg };
  }).filter(r => r.now_ || r.last || r.avg).sort((a, b) => b.now_ - a.now_);
  const statCat = ui.statCat || entries[0]?.[0] || rows[0]?.c.id || 'food';
  const series = C.categorySeries(state.tx, statCat, mk, 12);
  const [y, m] = mk.split('-').map(Number), n = daysIn(y, m - 1);
  const daily = Array.from({ length: n }, (_, i) => {
    const d = `${mk}-${String(i + 1).padStart(2, '0')}`;
    const v = C.sumAmt(exp.filter(t => t.date === d));
    return { value: v, title: `${i + 1}: ${money(v)}` };
  });
  const trend = C.monthlySeries(state.tx, mk, 6);
  const tmax = Math.max(...trend.flatMap(x => [x.income, x.expense]), 1);
  const biggest = exp.reduce((a, t) => (!a || t.amount > a.amount ? t : a), null);
  const isCurrent = mk === monthKey(new Date());
  const days = isCurrent ? new Date().getDate() : n;
  const byMember = state.prefs.members.length ? C.groupBy(exp, 'member') : [];
  const byAcc = C.groupBy(exp, 'account');

  return `${monthNav()}
    <div class="card"><h3>Where it went</h3>
      ${entries.length ? `<div class="donut-wrap">${donut(entries)}<div class="legend">${entries.map(([id, v]) =>
      `<div><i style="background:${cat(id).color}"></i><span>${cat(id).emoji} ${esc(cat(id).name)}</span><span>${money(v)} · ${Math.round(v / total * 100)}%</span></div>`).join('')}</div></div>`
      : '<div class="empty">No expenses this month.</div>'}
    </div>
    <div class="card"><h3>Insights</h3><div class="insights">
      <div><span class="muted small">Daily average</span><b>${money(total / Math.max(days, 1))}</b></div>
      <div><span class="muted small">vs last month</span><b>${delta(total, C.monthSpent(state.tx, prevMk), false)}</b></div>
      <div><span class="muted small">Largest category</span><b>${entries[0] ? cat(entries[0][0]).emoji + ' ' + esc(cat(entries[0][0]).name) : '—'}</b></div>
      <div><span class="muted small">Largest expense</span><b>${biggest ? money(biggest.amount) : '—'}</b><span class="muted small">${biggest ? esc(biggest.note || cat(biggest.cat).name) : ''}</span></div>
    </div></div>
    <div class="card"><h3>Category breakdown <span class="muted small">tap a row for its trend</span></h3>
      ${rows.length ? `<table class="tbl"><thead><tr><th>Category</th><th>${esc(shortMonth(mk))}</th><th>${esc(shortMonth(prevMk))}</th><th>Change</th><th>6-mo avg</th></tr></thead><tbody>
      ${rows.map(r => `<tr data-act="stat-cat" data-id="${r.c.id}" class="${r.c.id === statCat ? 'active' : ''}"><td>${r.c.emoji} ${esc(r.c.name)}</td><td>${money(r.now_, true)}</td><td>${money(r.last, true)}</td><td>${delta(r.now_, r.last, false)}</td><td>${money(r.avg, true)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No category spending yet.</div>'}
    </div>
    <div class="card"><h3>${cat(statCat).emoji} ${esc(cat(statCat).name)} · 12-month trend</h3>
      ${bars(series.map(s => ({ value: s.value, title: `${monthLabel(s.mk)}: ${money(s.value)}` })), series.map((s, i) => [i, shortMonth(s.mk).slice(0, 3)]).filter((_, i) => i % 2 === 1), cat(statCat).color)}
      <p class="muted small" style="margin:6px 0 0">12-month total ${money(series.reduce((a, s) => a + s.value, 0))} · average ${money(series.reduce((a, s) => a + s.value, 0) / 12)}/month</p>
    </div>
    <div class="card"><h3>Daily spending</h3>${bars(daily, [[0, '1'], [9, '10'], [19, '20'], [n - 1, String(n)]], 'var(--accent)')}</div>
    <div class="card"><h3>6-month income, spending &amp; savings</h3>
      <svg viewBox="0 0 310 130" width="100%" role="img">${trend.map((x, i) => {
        const gw = 310 / 6, ho = x.expense / tmax * 96, hi = x.income / tmax * 96;
        return `<rect x="${i * gw + 6}" y="${112 - ho}" width="${gw / 2 - 8}" height="${ho}" rx="2" fill="var(--expense)"><title>Spent ${money(x.expense)}</title></rect>
        <rect x="${i * gw + gw / 2 + 2}" y="${112 - hi}" width="${gw / 2 - 8}" height="${hi}" rx="2" fill="var(--income)"><title>Income ${money(x.income)}</title></rect>
        <text x="${i * gw + gw / 2}" y="126" text-anchor="middle">${esc(shortMonth(x.mk))}</text>`;
      }).join('')}</svg>
      <table class="tbl compact"><tbody><tr><td class="muted">Savings</td>${trend.map(x => `<td class="${x.savings < 0 ? 'expense' : ''}">${money(x.savings, true)}</td>`).join('')}</tr>
      <tr><td class="muted">Rate</td>${trend.map(x => `<td>${pct(x.rate)}</td>`).join('')}</tr></tbody></table>
    </div>
    ${byAcc.length > 1 ? `<div class="card"><h3>Spending by account</h3>${byAcc.map(([id, v]) => `<div class="setting"><span>${ACCOUNT_TYPES[acc(id).type]?.[0] || ''} ${esc(acc(id).name)}</span><b>${money(v)}</b></div>`).join('')}</div>` : ''}
    ${byMember.length ? `<div class="card"><h3>Household · who spent what</h3>${byMember.map(([who, v]) => `<div class="cat-row"><span>👤</span><span>${esc(who || 'Unassigned')}</span><b>${money(v)} <span class="muted small">${Math.round(v / total * 100)}%</span></b>${bar(v, total, 'var(--accent)')}</div>`).join('')}</div>` : ''}`;
}

/* ---------- Accounts & net worth ---------- */
function accountForm(a) {
  const isNew = !a.id, liab = isLiability(a);
  const opening = liab ? -(a.opening || 0) : (a.opening || 0);
  return `<div class="card form" id="accForm"><h3>${isNew ? 'New account' : 'Edit account'}</h3>
    <div class="grid2">
      <label class="field"><span>Name</span><input type="text" id="accName" value="${esc(a.name || '')}" maxlength="30" placeholder="e.g. Visa card"></label>
      <label class="field"><span>Type</span><select id="accType">${Object.entries(ACCOUNT_TYPES).map(([k, [e, l]]) => opt(k, `${e} ${l}`, a.type === k)).join('')}</select></label>
      <label class="field"><span>${liab ? 'Owed at start' : 'Opening balance'}</span><input type="number" step="0.01" id="accOpening" value="${opening || ''}" placeholder="0"></label>
      ${a.type === 'credit' ? `<label class="field"><span>Credit limit</span><input type="number" step="1" min="0" id="accLimit" value="${a.limit || ''}"></label>` : ''}
      ${a.type === 'loan' ? `<label class="field"><span>Interest % / year</span><input type="number" step="0.01" min="0" id="accRate" value="${a.rate || ''}"></label>
        <label class="field"><span>EMI / month</span><input type="number" step="0.01" min="0" id="accEmi" value="${a.emi || ''}"></label>` : ''}
      ${liab ? `<label class="field"><span>Payment due day</span><input type="number" min="1" max="31" id="accDue" value="${a.dueDay || ''}" placeholder="1–31"></label>` : ''}
    </div>
    <p class="muted small">${liab ? 'Enter what you owe as a positive number. Card purchases are expenses on this account; payments are transfers into it.' : isNew ? 'Use the current balance; future transactions adjust it.' : 'Balance = opening balance + money in − money out.'}</p>
    <div class="btn-row">
      <button class="btn primary" data-act="save-acc">Save</button><button class="btn" data-act="cancel-acc">Cancel</button>
      ${isNew ? '' : `<button class="btn" data-act="archive-acc">${a.archived ? 'Unarchive' : 'Archive'}</button><button class="btn danger" data-act="delete-acc">Delete</button>`}
    </div></div>`;
}
function accountRow(a) {
  const bal = C.accountBalance(a, state.tx);
  const [emoji, label] = ACCOUNT_TYPES[a.type] || ['🏦', a.type];
  let sub = label, owedHtml = '';
  if (a.type === 'credit') {
    const owed = Math.max(0, -bal);
    sub = `${label}${a.limit ? ` · ${Math.round(owed / a.limit * 100)}% of ${money(a.limit, true)} limit` : ''}${a.dueDay ? ` · due ${fmtDay(C.nextDueDate(+a.dueDay, todayIso()))}` : ''}`;
    if (a.limit) owedHtml = bar(owed, a.limit);
  } else if (a.type === 'loan') {
    const owed = Math.max(0, -bal), months = C.loanMonthsRemaining(owed, a.rate, a.emi);
    sub = `${label}${a.rate ? ` · ${a.rate}%` : ''}${a.emi ? ` · EMI ${money(a.emi)}` : ''}${months === Infinity ? ' · EMI below interest' : months ? ` · ~${months} months left` : ''}`;
  }
  return `<li class="tx" data-act="edit-acc" data-id="${a.id}"><div class="ico">${emoji}</div>
    <div class="body"><div class="title">${esc(a.name)}</div><div class="sub">${esc(sub)}</div>${owedHtml}</div>
    <div class="amt ${bal < 0 ? 'expense' : ''}">${isLiability(a) ? (bal < 0 ? 'owe ' + money(-bal) : money(bal)) : money(bal)}</div></li>`;
}
function viewAccounts() {
  const nw = C.netWorth(state.accounts, state.tx);
  const live = liveAccounts(), archived = state.accounts.filter(a => a.archived);
  const assets = live.filter(a => !isLiability(a)), liabs = live.filter(isLiability);
  const editing = ui.editAcc === 'new' ? { type: ui.newAccType || 'bank' } : ui.editAcc ? state.accounts.find(a => a.id === ui.editAcc) : null;
  const history = C.monthlySeries(state.tx, monthKey(new Date()), 6).map(s => ({ mk: s.mk, value: C.netWorth(state.accounts, state.tx.filter(t => t.date <= C.monthBounds(s.mk).to)).net }));
  const min = Math.min(...history.map(h => h.value), 0), max = Math.max(...history.map(h => h.value), 1);
  const pts = history.map((h, i) => `${10 + i * 58},${80 - (h.value - min) / (max - min || 1) * 70}`).join(' ');
  return `<div class="card"><h3>Net worth</h3>
      <div class="hero ${nw.net < 0 ? 'expense' : ''}">${money(nw.net)}</div>
      <div class="summary" style="margin-top:10px">
        <div><div class="lbl">Assets</div><div class="val income">${money(nw.assets)}</div></div>
        <div><div class="lbl">Liabilities</div><div class="val expense">${money(nw.liabilities)}</div></div>
        <div><div class="lbl">Accounts</div><div class="val">${live.length}</div></div>
      </div>
      <svg viewBox="0 0 310 96" width="100%" role="img" aria-label="Net worth, last 6 months" style="margin-top:10px">
        <polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>
        ${history.map((h, i) => `<circle cx="${10 + i * 58}" cy="${80 - (h.value - min) / (max - min || 1) * 70}" r="3.5" fill="var(--accent)"><title>${esc(monthLabel(h.mk))}: ${money(h.value)}</title></circle><text x="${10 + i * 58}" y="94" text-anchor="middle">${esc(shortMonth(h.mk))}</text>`).join('')}
      </svg>
    </div>
    <div class="btn-row" style="margin-bottom:14px"><button class="btn" data-act="new-acc">+ Add account</button><button class="btn" data-act="open-transfer">⇄ Transfer</button></div>
    ${editing ? accountForm(editing) : ''}
    <div class="card"><h3>Assets <span class="muted small">${money(assets.reduce((s, a) => s + C.accountBalance(a, state.tx), 0))}</span></h3>
      ${assets.length ? `<ul class="list">${assets.map(accountRow).join('')}</ul>` : '<p class="muted small">No asset accounts.</p>'}</div>
    <div class="card"><h3>Credit cards &amp; loans <span class="muted small">${money(-liabs.reduce((s, a) => s + C.accountBalance(a, state.tx), 0))} owed</span></h3>
      ${liabs.length ? `<ul class="list">${liabs.map(accountRow).join('')}</ul>` : '<p class="muted small" style="margin:0">Add a credit card to track its balance and due date, or a loan to track EMI and outstanding principal.</p>'}</div>
    ${archived.length ? `<details class="card"><summary>Archived (${archived.length})</summary><ul class="list">${archived.map(accountRow).join('')}</ul></details>` : ''}`;
}

/* ---------- Plan: budgets, goals, recurring ---------- */
function goalSaved(g) { return g.account ? Math.max(0, C.accountBalance(acc(g.account), state.tx)) : (+g.saved || 0); }
function goalForm(g) {
  return `<div class="card form"><h3>${g.id ? 'Edit goal' : 'New savings goal'}</h3><div class="grid2">
    <label class="field"><span>Name</span><input type="text" id="goalName" maxlength="30" value="${esc(g.name || '')}" placeholder="Emergency fund"></label>
    <label class="field"><span>Target</span><input type="number" min="0" step="1" id="goalTarget" value="${g.target || ''}"></label>
    <label class="field"><span>Deadline (optional)</span><input type="date" id="goalDeadline" value="${esc(g.deadline || '')}"></label>
    <label class="field"><span>Track</span><select id="goalAccount">${opt('', 'Manual amounts', !g.account)}${liveAccounts().filter(a => !isLiability(a)).map(a => opt(a.id, `Balance of ${a.name}`, g.account === a.id)).join('')}</select></label>
  </div><div class="btn-row" style="margin-top:10px"><button class="btn primary" data-act="save-goal">Save</button><button class="btn" data-act="cancel-goal">Cancel</button>${g.id ? '<button class="btn danger" data-act="delete-goal">Delete</button>' : ''}</div></div>`;
}
function viewPlan() {
  const mk = ui.month, y = mk.slice(0, 4);
  const spent = C.monthSpent(state.tx, mk), b = state.budgets;
  const total = +b.total || 0;
  const expCats = state.cats.filter(c => c.type === 'expense');
  const yearSpent = C.yearSpent(state.tx, y);
  const yearPace = Math.round((C.monthBounds(mk).to.slice(5, 7) === '12' && mk < monthKey(new Date()) ? 1 : (parseDate(todayIso()) - new Date(+y, 0, 1)) / (new Date(+y + 1, 0, 1) - new Date(+y, 0, 1))) * 100);
  const freqLbl = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
  const editingGoal = ui.editGoal === 'new' ? {} : ui.editGoal ? state.goals.find(g => g.id === ui.editGoal) : null;

  return `${monthNav()}
    <div class="card"><h3>Monthly budget <span class="muted small">${money(spent)} spent · ${pct(C.utilization(spent, total))}</span></h3>
      <input type="number" inputmode="decimal" min="0" step="1" data-budget="total" value="${total || ''}" placeholder="Total monthly limit, e.g. 1500">
      ${total ? `<div style="margin-top:10px">${bar(spent, total)}</div>` : ''}
      <p class="muted small" style="margin:8px 0 0">Alerts appear at 50%, 80% and 100%${state.local.notify ? ' and as notifications' : ''}.</p>
    </div>
    <div class="card"><h3>Category limits <span class="muted small">carry-forward rolls unused money into next month</span></h3>
      ${expCats.map(c => {
        const cb = b.byCat[c.id] || {}, v = C.catSpent(state.tx, c.id, mk);
        const avail = C.budgetAvailable(cb, state.tx, c.id, mk), u = C.utilization(v, avail);
        return `<div class="budget-row">
          <div class="setting" style="padding:0 0 6px"><span>${c.emoji} ${esc(c.name)} <span class="muted small">${money(v)}${cb.amount ? ` of ${money(avail)} · ${pct(u)}` : ''}</span></span>
          <input type="number" inputmode="decimal" min="0" step="1" data-budget="${c.id}" value="${cb.amount || ''}" placeholder="No limit" class="num"></div>
          ${cb.amount ? `${bar(v, avail)}<label class="check small"><input type="checkbox" data-carry="${c.id}" ${cb.carry ? 'checked' : ''}> Carry forward${cb.carry && avail !== cb.amount ? ` (${avail > cb.amount ? '+' : '−'}${money(Math.abs(avail - cb.amount))} rolled over)` : ''}</label>` : ''}</div>`;
      }).join('')}
    </div>
    <div class="card"><h3>${y} annual budget <span class="muted small">${money(yearSpent)} spent · ${yearPace}% of year gone</span></h3>
      <input type="number" inputmode="decimal" min="0" step="10" data-annual="total" value="${b.annualTotal || ''}" placeholder="Total yearly limit">
      ${b.annualTotal ? `<div style="margin-top:10px">${bar(yearSpent, b.annualTotal)}</div><p class="muted small" style="margin:6px 0 0">${pct(C.utilization(yearSpent, b.annualTotal))} used · ${money(b.annualTotal - yearSpent)} left</p>` : ''}
      <details style="margin-top:10px"><summary class="small">Yearly limits per category (travel, gifts, insurance…)</summary>
        ${expCats.map(c => {
          const lim = +b.annualByCat[c.id] || 0, v = C.yearSpent(state.tx, y, c.id);
          return `<div class="budget-row"><div class="setting" style="padding:0 0 6px"><span>${c.emoji} ${esc(c.name)} <span class="muted small">${money(v)}${lim ? ' · ' + pct(C.utilization(v, lim)) : ''}</span></span>
            <input type="number" inputmode="decimal" min="0" step="10" data-annual="${c.id}" value="${lim || ''}" placeholder="No limit" class="num"></div>${lim ? bar(v, lim) : ''}</div>`;
        }).join('')}
      </details>
    </div>
    <div class="card"><h3>Savings goals <button class="btn small" data-act="new-goal">+ Goal</button></h3>
      ${editingGoal ? goalForm(editingGoal) : ''}
      ${state.goals.length ? state.goals.map(g => {
        const saved = goalSaved(g), p = C.goalProgress(g, saved, todayIso());
        return `<div class="goal"><div class="setting" style="padding:0 0 6px"><span><b>${esc(g.name)}</b> <span class="muted small">${money(saved)} of ${money(g.target)}</span></span><button class="btn small" data-act="edit-goal" data-id="${g.id}">Edit</button></div>
          ${bar(saved, g.target, 'var(--income)')}
          <p class="muted small" style="margin:6px 0">${p.pct}%${p.remaining > 0 ? ` · ${money(p.remaining)} to go${p.perMonth ? ` · save <b>${money(p.perMonth)}</b>/month to reach it by ${esc(fmtDay(g.deadline))}` : ''}` : ' · reached 🎉'}${g.account ? ` · tracks ${esc(acc(g.account).name)}` : ''}</p>
          ${g.account ? '' : `<div class="inline-add"><input type="number" step="0.01" placeholder="Amount" data-goal-amt="${g.id}"><button class="btn small" data-act="goal-add" data-id="${g.id}">Add</button><button class="btn small" data-act="goal-sub" data-id="${g.id}">Withdraw</button></div>`}</div>`;
      }).join('') : (editingGoal ? '' : '<p class="muted small" style="margin:0">Track an emergency fund, a holiday or a deposit. Link a savings account to follow its balance automatically.</p>')}
    </div>
    <div class="card"><h3>Recurring &amp; reminders</h3>
      ${state.recurring.length ? `<ul class="list">${state.recurring.map(r => `<li class="tx static">
        <div class="ico" style="background:${cat(r.cat).color}22">${cat(r.cat).emoji}</div>
        <div class="body"><div class="title">${esc(r.note || cat(r.cat).name)}</div><div class="sub">${freqLbl[r.freq]} · next ${esc(fmtDay(r.next))} · ${money(r.amount)}</div></div>
        <select data-rule-mode="${r.id}" aria-label="Mode">${opt('auto', 'Auto-add', r.mode !== 'remind')}${opt('remind', 'Remind', r.mode === 'remind')}</select>
        <button class="del" data-act="del-recurring" data-id="${r.id}" aria-label="Stop recurring">✕</button></li>`).join('')}</ul>`
      : '<p class="muted small" style="margin:0">Add rent, salary, EMIs or subscriptions with <b>Repeat</b> in the add screen. Choose “Remind me” for bills you want to confirm before logging.</p>'}
    </div>`;
}

/* ---------- Settings ---------- */
function syncCard() {
  const s = state.local.sync;
  const intro = '<p class="muted small" style="margin:0 0 10px">Use SpendAnalyser on several devices. Data is encrypted on this device with your sync passphrase before upload, so the server only stores ciphertext. Needs a free Supabase project — see the README for the 5-minute setup.</p>';
  if (!s?.url) return `<div class="card"><h3>☁️ Cloud sync <span class="pill">off</span></h3>${intro}
    <div class="grid2"><label class="field"><span>Supabase project URL</span><input type="url" id="sbUrl" placeholder="https://xxxx.supabase.co"></label>
    <label class="field"><span>Anon public key</span><input type="text" id="sbKey" placeholder="eyJhbGciOi…"></label></div>
    <button class="btn primary" data-act="sync-config" style="margin-top:10px">Connect</button></div>`;
  const server = `<p class="muted small" style="margin:10px 0 0">Server: ${esc(s.url)} · <button class="linkish inline" data-act="sync-forget">change</button></p>`;
  if (!s.session) return `<div class="card"><h3>☁️ Cloud sync <span class="pill">signed out</span></h3>${intro}
    <form id="authForm" class="grid2" onsubmit="return false"><label class="field"><span>Email</span><input type="email" id="sbEmail" autocomplete="username" value="${esc(s.email || '')}"></label>
    <label class="field"><span>Password</span><input type="password" id="sbPass" autocomplete="current-password" minlength="8"></label></form>
    <div class="btn-row" style="margin-top:10px"><button class="btn primary" data-act="sync-signin">Sign in</button><button class="btn" data-act="sync-signup">Create account</button></div>${server}</div>`;
  if (!syncKey) return `<div class="card"><h3>☁️ Cloud sync <span class="pill">locked</span></h3>
    <p class="small" style="margin:0 0 10px">Signed in as <b>${esc(s.session.user?.email || '')}</b>. Enter your sync passphrase. Use the same one on every device. It cannot be recovered: if you lose it, your devices keep their local data but cannot read the cloud copy.</p>
    <div class="setting"><input type="password" id="syncPass" placeholder="Sync passphrase (min. 10 characters)" autocomplete="new-password" style="max-width:none"><button class="btn primary" data-act="sync-unlock">Unlock</button></div>
    <button class="btn small" data-act="sync-signout" style="margin-top:8px">Sign out</button>${server}</div>`;
  const pending = Object.keys(state.local.dirty).length;
  return `<div class="card"><h3>☁️ Cloud sync <span class="pill ok">on</span></h3>
    <p class="small" style="margin:0 0 6px">Signed in as <b>${esc(s.session.user?.email || '')}</b> · end-to-end encrypted.</p>
    <p class="muted small" style="margin:0 0 10px" id="syncLine">${esc(syncLine())}${pending ? ` · ${pending} change${pending > 1 ? 's' : ''} waiting` : ''}</p>
    <div class="btn-row"><button class="btn primary" data-act="sync-now">Sync now</button><button class="btn" data-act="sync-signout">Sign out</button></div>
    <p class="muted small" style="margin:10px 0 0">Household sharing: sign in with the same account and passphrase on each family member's phone and tag spending with <b>Who</b> (members below).</p>${server}</div>`;
}
function bankImportCard() {
  const b = ui.bank;
  if (!b) return '';
  const cols = b.header.map((h, i) => [i, h || `Column ${i + 1}`]);
  const sel = (id, val, allowNone) => `<select id="${id}">${allowNone ? opt(-1, '—', val < 0) : ''}${cols.map(([i, h]) => opt(i, h, val === i)).join('')}</select>`;
  const parsed = bankRows(b);
  const valid = parsed.filter(r => r.ok);
  return `<div class="card form"><h3>Import bank statement <span class="muted small">${esc(b.fileName)}</span></h3>
    <div class="grid2">
      <label class="field"><span>Date column</span>${sel('bkDate', b.map.date)}</label>
      <label class="field"><span>Description column</span>${sel('bkDesc', b.map.desc, true)}</label>
      <label class="field"><span>Amount column</span>${sel('bkAmount', b.map.amount, true)}</label>
      <label class="field"><span>…or Debit / Credit</span><span class="pair">${sel('bkDebit', b.map.debit, true)}${sel('bkCredit', b.map.credit, true)}</span></label>
      <label class="field"><span>Date format</span><select id="bkFmt">${[['DMY', 'Day/Month/Year'], ['MDY', 'Month/Day/Year'], ['YMD', 'Year-Month-Day']].map(([v, l]) => opt(v, l, b.fmt === v)).join('')}</select></label>
      <label class="field"><span>Decimal separator</span><select id="bkDec">${opt('.', '1,234.56', b.dec === '.')}${opt(',', '1.234,56', b.dec === ',')}</select></label>
      <label class="field"><span>Into account</span><select id="bkAcc">${liveAccounts().map(a => opt(a.id, a.name, b.account === a.id)).join('')}</select></label>
      <label class="field"><span>Signs</span><select id="bkSign">${opt('normal', 'Negative = spending', b.sign === 'normal')}${opt('invert', 'Positive = spending (cards)', b.sign === 'invert')}</select></label>
    </div>
    <table class="tbl compact" style="margin-top:10px"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Category</th></tr></thead><tbody>
      ${parsed.slice(0, 6).map(r => r.ok ? `<tr><td>${esc(r.date)}</td><td>${esc(r.note)}</td><td class="${r.type}">${r.type === 'income' ? '+' : '−'}${money(r.amount)}</td><td>${cat(r.cat).emoji}</td></tr>` : `<tr><td colspan="4" class="muted">Skipped: ${esc(r.why)}</td></tr>`).join('')}
    </tbody></table>
    <p class="muted small">${valid.length} of ${parsed.length} rows readable. Categories are guessed from your earlier transactions with the same description; duplicates already in the account are skipped.</p>
    <div class="btn-row"><button class="btn primary" data-act="bank-import" ${valid.length ? '' : 'disabled'}>Import ${valid.length}</button><button class="btn" data-act="bank-cancel">Cancel</button></div></div>`;
}
function viewSettings() {
  const s = state.local, base = location.href.split('?')[0].split('#')[0];
  const notifyOk = 'Notification' in window;
  return `${bankImportCard()}
    ${syncCard()}
    <div class="card"><h3>General</h3>
      <div class="setting"><span>Currency</span><select id="setCurrency">${CURRENCIES.map(c => opt(c, c, c === state.prefs.currency)).join('')}</select></div>
      <div class="setting"><span>Theme</span><select id="setTheme">${['system', 'light', 'dark'].map(t => opt(t, t[0].toUpperCase() + t.slice(1), t === s.theme)).join('')}</select></div>
      <div class="setting"><span>Default account</span><select id="setDefAcc">${liveAccounts().map(a => opt(a.id, a.name, a.id === s.defaultAccount)).join('')}</select></div>
      <div class="setting"><span>Budget &amp; bill notifications</span>${notifyOk ? `<button class="btn small" data-act="toggle-notify">${s.notify && Notification.permission === 'granted' ? 'On · turn off' : 'Turn on'}</button>` : '<span class="muted small">Not supported here</span>'}</div>
    </div>
    <div class="card"><h3>Passcode lock</h3>
      ${s.pinHash ? `<p class="muted small" style="margin:0 0 10px">The app asks for your PIN when it opens on this device.</p><button class="btn danger" data-act="remove-pin">Remove PIN</button>`
      : `<div class="setting"><input type="password" id="newPin" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="4–6 digits" style="max-width:none"><button class="btn primary" data-act="set-pin">Set PIN</button></div>`}
      <p class="muted small" style="margin:10px 0 0">Keeps casual eyes out on a shared device. Local data is not encrypted by the PIN; cloud data is encrypted by your sync passphrase.</p>
    </div>
    <div class="card"><h3>Categories</h3>
      <p class="muted small" style="margin:0 0 8px">Link a category to one of your accounts and anything you log in it becomes a transfer to that account: it adds to your savings or investments and net worth instead of counting as spending.</p>
      <ul class="list">${state.cats.map(c => `<li class="tx static compact"><div class="ico sm" style="background:${c.color}22">${c.emoji}</div>
        <div class="body"><div class="title">${esc(c.name)}</div><div class="sub">${c.type}</div></div>
        ${c.type === 'expense' ? `<select class="cat-link" data-link-cat="${c.id}" aria-label="Where ${esc(c.name)} money goes">${linkOptions(c)}</select>` : ''}
        <button class="del" data-act="del-cat" data-id="${c.id}" aria-label="Delete ${esc(c.name)}">✕</button></li>`).join('')}</ul>
      <div class="add-row"><input type="text" id="newCatEmoji" placeholder="🙂" maxlength="4"><input type="text" id="newCatName" placeholder="Name" maxlength="24">
        <select id="newCatType">${opt('expense', 'Expense')}${opt('income', 'Income')}</select><button class="btn" data-act="add-cat">Add</button></div>
    </div>
    <div class="card"><h3>Household members</h3>
      <p class="muted small" style="margin:0 0 8px">Optional. Adds a <b>Who</b> field to transactions and a per-person breakdown in Stats.</p>
      <div class="presets">${state.prefs.members.map(m => `<span class="chip">👤 ${esc(m)} <button class="del" data-act="del-member" data-id="${esc(m)}" aria-label="Remove ${esc(m)}">✕</button></span>`).join('')}</div>
      <div class="add-row two"><input type="text" id="newMember" placeholder="Name" maxlength="20"><button class="btn" data-act="add-member">Add</button></div>
    </div>
    <div class="card"><h3>Quick buttons</h3>
      ${state.presets.length ? `<ul class="list">${state.presets.map(p => `<li class="tx static compact"><div class="body">${cat(p.cat).emoji} ${esc(p.note || cat(p.cat).name)}</div><b>${money(p.amount)}</b>
        <button class="del" data-act="del-preset" data-id="${p.id}" aria-label="Remove quick button">✕</button></li>`).join('')}</ul>` : '<p class="muted small" style="margin:0">None yet.</p>'}
    </div>
    <div class="card"><h3>Log without opening the app</h3>
      <p class="muted small" style="margin:0 0 8px">Add this link to an iPhone Shortcut (then assign it to Back Tap or Siri) or an Android home-screen shortcut:</p>
      <code>${esc(base)}?add=4.5&amp;cat=food&amp;note=Coffee</code>
      <p class="muted small" style="margin:8px 0 0">Optional: <code>&amp;account=main</code>, <code>&amp;type=income</code>. Use <code>?add</code> alone to open the add screen. Category ids: ${state.cats.map(c => `<code>${esc(c.id)}</code>`).join(' ')}</p>
    </div>
    <div class="card"><h3>Your data</h3>
      <div class="btn-row">
        <button class="btn" data-act="export-csv-all">Export CSV</button>
        <button class="btn" data-act="export-xlsx-all">Export Excel</button>
        <label class="btn">Import CSV / bank statement<input type="file" id="importCsv" accept=".csv,text/csv,.txt" hidden></label>
      </div>
      <h4>Backup &amp; restore</h4>
      <div class="setting"><input type="password" id="backupPass" placeholder="Backup passphrase (optional, encrypts the file)" autocomplete="new-password" style="max-width:none"></div>
      <div class="btn-row">
        <button class="btn" data-act="export-backup">Download backup</button>
        <label class="btn">Restore backup<input type="file" id="importBackup" accept=".json,application/json" hidden></label>
      </div>
      <h4>Other</h4>
      <div class="btn-row"><button class="btn" data-act="demo">Load demo data</button><button class="btn danger" data-act="reset">Erase all data</button></div>
      <p class="muted small" style="margin:10px 0 0">${state.tx.length} transactions · ${state.accounts.length} accounts · stored on this device${state.local.sync?.session ? ' and synced' : ' only'}.</p>
    </div>
    <p class="muted small" style="text-align:center">SpendAnalyser v2.1 · works offline</p>`;
}

/* ================= add / edit sheet ================= */
const sheet = { type: 'expense', amount: '', cat: 'food', account: 'main', toAccount: '', editId: null, receipt: null, receiptId: null, receiptRemoved: false };
function accountOptions(selected, exclude) {
  return liveAccounts().filter(a => a.id !== exclude).map(a => opt(a.id, `${ACCOUNT_TYPES[a.type]?.[0] || ''} ${a.name}`, a.id === selected)).join('');
}
async function openSheet(tx, preset = {}) {
  sheet.editId = tx?.id || null;
  sheet.type = tx?.type === 'transfer' && tx.cat ? 'expense' : tx?.type || preset.type || 'expense';
  sheet.amount = tx ? String(tx.amount) : preset.amount ? String(preset.amount) : '';
  sheet.cat = tx?.cat || preset.cat || state.cats.find(c => c.type === sheet.type)?.id;
  sheet.account = tx?.account || preset.account || state.local.defaultAccount || liveAccounts()[0]?.id;
  if (!state.accounts.some(a => a.id === sheet.account)) sheet.account = liveAccounts()[0]?.id;
  sheet.toAccount = tx?.toAccount || preset.toAccount || '';
  sheet.receipt = null; sheet.receiptRemoved = false; sheet.receiptId = tx?.receiptId || null;
  $('#noteInput').value = tx?.note || preset.note || '';
  $('#dateInput').value = tx?.date || todayIso();
  $('#repeatInput').value = ''; $('#repeatInput').disabled = !!tx; $('#repeatMode').value = 'auto';
  $('#presetInput').checked = false;
  $('#memberInput').innerHTML = opt('', '—') + state.prefs.members.map(m => opt(m, m, tx?.member === m)).join('');
  $('#memberWrap').hidden = !state.prefs.members.length;
  $('#sheetTitle').textContent = tx ? 'Edit transaction' : 'Add transaction';
  $('#deleteBtn').hidden = !tx;
  $('#sheet').hidden = false; $('#backdrop').hidden = false;
  drawSheet();
  await drawReceipt();
}
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; }
function drawSheet() {
  const transfer = sheet.type === 'transfer';
  $$('.seg [data-type]').forEach(b => b.classList.toggle('active', b.dataset.type === sheet.type));
  const cats = state.cats.filter(c => c.type === sheet.type);
  if (!transfer && !cats.some(c => c.id === sheet.cat)) sheet.cat = cats[0]?.id;
  $('#catGrid').hidden = transfer;
  $('#catGrid').innerHTML = cats.map(c => `<button data-cat="${c.id}" class="${c.id === sheet.cat ? 'active' : ''}"><span>${c.emoji}</span>${esc(c.name)}</button>`).join('');
  $('#accLabel').textContent = transfer ? 'From' : 'Account';
  $('#accInput').innerHTML = accountOptions(sheet.account);
  $('#toAccWrap').hidden = !transfer;
  if (transfer) {
    if (!sheet.toAccount || sheet.toAccount === sheet.account) sheet.toAccount = liveAccounts().find(a => a.id !== sheet.account)?.id || '';
    $('#toAccInput').innerHTML = accountOptions(sheet.toAccount, sheet.account);
  }
  drawLinkHint();
  $('#repeatModeWrap').hidden = !$('#repeatInput').value;
  const n = parseFloat(sheet.amount || '0');
  $('#amountDisplay').textContent = sheet.amount && (sheet.amount.endsWith('.') || /\.\d?0$/.test(sheet.amount)) ? sheet.amount : money(n);
  $('#amountDisplay').className = 'amount-display ' + (transfer ? '' : sheet.type);
}
// Expense in a linked category (e.g. Investments): say where the money goes, or how to set that up.
function drawLinkHint() {
  const el = $('#linkHint'), c = state.cats.find(x => x.id === sheet.cat);
  const linked = sheet.type === 'expense' && c && (c.linkAccount || c.linkType);
  el.hidden = !linked;
  if (!linked) return;
  const from = $('#accInput').value || sheet.account;
  const target = C.linkTarget(c, state.accounts, from);
  el.innerHTML = target
    ? `${ACCOUNT_TYPES[target.type]?.[0] || '⇄'} Moves to <b>${esc(target.name)}</b> · counted as saving, not spending`
    : `No ${esc(ACCOUNT_TYPES[c.linkType]?.[1].toLowerCase() || 'linked')} account yet, so this counts as spending. <button class="linkish inline" data-act="new-link-acc" data-type="${esc(c.linkType || 'investment')}">Add one</button>`;
}
async function drawReceipt() {
  const img = $('#receiptThumb');
  let src = sheet.receipt;
  if (!src && sheet.receiptId && !sheet.receiptRemoved) { try { src = await store.receiptGet(sheet.receiptId); } catch { src = null; } }
  img.hidden = !src; $('#receiptRemove').hidden = !src;
  if (src) img.src = src; else img.removeAttribute('src');
}
function keyIn(k) {
  let a = sheet.amount;
  if (k === 'back') a = a.slice(0, -1);
  else if (k === '.') { if (!a.includes('.')) a = (a || '0') + '.'; }
  else if (/^\d$/.test(k)) {
    if (a.includes('.') && a.split('.')[1].length >= 2) return;
    if (a.replace('.', '').length >= 9) return;
    a = a === '0' ? k : a + k;
  }
  sheet.amount = a;
  drawSheet();
}
async function compressImage(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.72);
}
async function saveSheet() {
  const amount = round2(parseFloat(sheet.amount));
  if (!(amount > 0)) { toast('Enter an amount'); return; }
  const transfer = sheet.type === 'transfer';
  sheet.account = $('#accInput').value;
  if (transfer) {
    sheet.toAccount = $('#toAccInput').value;
    if (!sheet.toAccount || sheet.toAccount === sheet.account) { toast('Pick two different accounts'); return; }
  } else if (!sheet.cat) { toast('Pick a category'); return; }
  const date = $('#dateInput').value || todayIso();
  const fields = C.applyCategoryLink({
    type: sheet.type, amount, cat: transfer ? null : sheet.cat, account: sheet.account, toAccount: transfer ? sheet.toAccount : null,
    note: $('#noteInput').value.trim(), date, member: $('#memberInput').value || null,
  }, state.cats, state.accounts);
  const linked = !transfer && fields.type === 'transfer';
  let receiptId = sheet.receiptRemoved ? null : sheet.receiptId;
  if ((sheet.receipt || sheet.receiptRemoved) && sheet.receiptId) await delReceipt(sheet.receiptId);
  if (sheet.receipt) { receiptId = uid(); await putReceipt(receiptId, sheet.receipt); }
  fields.receiptId = receiptId;
  const before = budgetSnapshot(monthOf(date), sheet.cat);

  if (sheet.editId) {
    const old = state.tx.find(x => x.id === sheet.editId);
    put('tx', { ...old, ...fields });
    toast('Saved');
  } else {
    const tx = { id: uid(), ts: Date.now(), ...fields };
    const repeat = $('#repeatInput').value;
    if (repeat) {
      const day = parseDate(date).getDate();
      const rule = put('recurring', { id: uid(), ...fields, receiptId: null, freq: repeat, day, mode: $('#repeatMode').value, next: C.nextDate(date, repeat, day) });
      tx.recurId = rule.id;
    }
    put('tx', tx);
    if ($('#presetInput').checked && !transfer) put('presets', { id: uid(), amount, cat: sheet.cat, note: fields.note, type: sheet.type, account: sheet.account });
    toast(linked ? `${money(amount)} moved to ${acc(fields.toAccount).name}` : `${transfer ? 'Transfer' : sheet.type === 'income' ? 'Income' : 'Expense'} ${money(amount)} added`, `<button data-act="undo" data-id="${tx.id}">Undo</button>`);
    if (repeat) runRecurring();
  }
  if (fields.type === 'expense') fireAlerts(monthOf(date), sheet.cat, before);
  closeSheet(); commit();
}

/* ================= toast ================= */
let toastTimer;
function toast(msg, html) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${html || ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

/* ================= linked categories ================= */
function linkOptions(c) {
  const val = c.linkAccount ? 'acc:' + c.linkAccount : c.linkType ? 'type:' + c.linkType : '';
  const o = [opt('', 'Spending'), ...C.SAVE_TYPES.map(ty => opt('type:' + ty, `→ any ${ACCOUNT_TYPES[ty][1].toLowerCase()} account`))];
  o.push(...liveAccounts().filter(a => a.type !== 'credit' && a.type !== 'loan').map(a => opt('acc:' + a.id, `→ ${a.name}`)));
  return o.map(h => h.replace(`value="${esc(val)}"`, `value="${esc(val)}" selected`)).join('');
}
// Offers to turn earlier expenses in linked categories into transfers (after a link or account is added).
function convertLinked() {
  const hits = state.tx.map(t => [t, C.applyCategoryLink(t, state.cats, state.accounts)]).filter(([a, b]) => a !== b);
  if (!hits.length) return;
  const names = [...new Set(hits.map(([t]) => cat(t.cat).name))].join(', ');
  if (!confirm(`Also move ${hits.length} earlier ${names} expense${hits.length > 1 ? 's' : ''} into the linked account? They will stop counting as spending.`)) return;
  hits.forEach(([, b]) => put('tx', b));
  toast(`Moved ${hits.length} transaction${hits.length > 1 ? 's' : ''}`);
}

/* ================= quick log (presets & URL) ================= */
function quickLog({ amount, cat: c, note, type, account }) {
  const a = round2(+amount);
  if (!(a > 0)) return false;
  const known = state.cats.find(x => x.id === c);
  const ty = type === 'income' || type === 'expense' ? type : known?.type || 'expense';
  const accId = state.accounts.some(x => x.id === account) ? account : state.local.defaultAccount;
  const catId = known && known.type === ty ? c : (ty === 'income' ? 'other-in' : 'other');
  const before = budgetSnapshot(monthOf(todayIso()), catId);
  const t = put('tx', C.applyCategoryLink({ id: uid(), type: ty, amount: a, cat: catId, account: accId, note: note || '', date: todayIso(), ts: Date.now() }, state.cats, state.accounts));
  toast(t.type === 'transfer' ? `${cat(t.cat).emoji} ${money(a)} moved to ${acc(t.toAccount).name}` : `${cat(t.cat).emoji} ${money(a)} logged`, `<button data-act="undo" data-id="${t.id}">Undo</button>`);
  if (t.type === 'expense') fireAlerts(monthOf(t.date), catId, before);
  commit();
  return true;
}
function handleUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.has('add')) return;
  history.replaceState(null, '', location.pathname);
  const amount = p.get('add');
  if (amount && quickLog({ amount, cat: p.get('cat') || 'other', note: p.get('note') || '', type: p.get('type'), account: p.get('account') })) return;
  openSheet(null, { cat: p.get('cat') || undefined, type: p.get('type') === 'income' ? 'income' : undefined });
}

/* ================= PIN lock ================= */
async function hashPin(pin) {
  const data = new TextEncoder().encode('spendanalyser:' + pin);
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 5381; for (const b of data) h = ((h << 5) + h + b) >>> 0; return 'djb2:' + h;
}
let pinEntry = '', afterUnlock = null;
function showLock(cb) { pinEntry = ''; afterUnlock = cb; drawDots(); $('#lock').hidden = false; }
function drawDots() { $('#pinDots').innerHTML = Array.from({ length: state.local.pinLen }, (_, i) => `<i class="${i < pinEntry.length ? 'on' : ''}"></i>`).join(''); }
async function pinKey(k) {
  if (k === 'back') pinEntry = pinEntry.slice(0, -1);
  else if (/^\d$/.test(k) && pinEntry.length < state.local.pinLen) pinEntry += k;
  drawDots();
  if (pinEntry.length === state.local.pinLen) {
    if (await hashPin(pinEntry) === state.local.pinHash) {
      $('#lock').hidden = true; pinEntry = '';
      if (afterUnlock) { const cb = afterUnlock; afterUnlock = null; cb(); }
    } else {
      const d = $('#pinDots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake');
      pinEntry = ''; setTimeout(drawDots, 300);
    }
  }
}

/* ================= import / export ================= */
function download(name, data, type) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const TX_HEADER = ['Date', 'Type', 'Category', 'Account', 'To account', 'Amount', 'Signed amount', 'Note', 'Who', 'Receipt'];
const txRow = t => [t.date, t.type, t.cat ? cat(t.cat).name : '', acc(t.account).name, t.toAccount ? acc(t.toAccount).name : '',
  t.amount, t.type === 'income' ? t.amount : t.type === 'expense' ? -t.amount : 0, t.note || '', t.member || '', t.receiptId ? 'yes' : ''];
function exportCsv(list) {
  download(`spendanalyser-${todayIso()}.csv`, toCsv([TX_HEADER, ...list.map(txRow)]), 'text/csv;charset=utf-8');
}
function exportXlsx(list) {
  const end = monthKey(new Date());
  const months = C.monthlySeries(state.tx, end, 12);
  const cats = C.groupByCat(list.filter(t => t.type === 'expense'));
  const total = cats.reduce((a, [, v]) => a + v, 0);
  const bytes = buildXlsx([
    { name: 'Transactions', rows: [TX_HEADER, ...list.map(txRow)] },
    { name: 'Monthly summary', rows: [['Month', 'Income', 'Expenses', 'Net savings', 'Savings rate %'], ...months.map(m => [m.mk, m.income, m.expense, m.savings, m.rate ?? ''])] },
    { name: 'Categories', rows: [['Category', 'Spent', 'Share %'], ...cats.map(([id, v]) => [cat(id).name, v, total ? Math.round(v / total * 1000) / 10 : 0])] },
    { name: 'Accounts', rows: [['Account', 'Type', 'Balance'], ...state.accounts.map(a => [a.name, ACCOUNT_TYPES[a.type]?.[1] || a.type, C.accountBalance(a, state.tx)])] },
  ]);
  download(`spendanalyser-${todayIso()}.xlsx`, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

const normNote = s => String(s || '').toLowerCase().replace(/\d{3,}/g, '').replace(/\s+/g, ' ').trim();
function guessCategory(note, type) {
  const n = normNote(note);
  if (n) {
    const hit = [...state.tx].sort(sortTx).find(t => t.type === type && t.cat && normNote(t.note) === n);
    if (hit) return hit.cat;
  }
  return type === 'income' ? 'other-in' : 'other';
}
function bankRows(b) {
  return b.rows.map(r => {
    const date = parseDateFmt(r[b.map.date], b.fmt);
    if (!date) return { ok: false, why: `unreadable date “${r[b.map.date] ?? ''}”` };
    let amt;
    if (b.map.amount >= 0) amt = parseAmount(r[b.map.amount], b.dec);
    else {
      const d = b.map.debit >= 0 ? parseAmount(r[b.map.debit], b.dec) : NaN, c = b.map.credit >= 0 ? parseAmount(r[b.map.credit], b.dec) : NaN;
      amt = (Number.isNaN(c) ? 0 : Math.abs(c)) - (Number.isNaN(d) ? 0 : Math.abs(d));
    }
    if (!amt || Number.isNaN(amt)) return { ok: false, why: 'no amount' };
    if (b.sign === 'invert') amt = -amt;
    const type = amt < 0 ? 'expense' : 'income';
    const note = b.map.desc >= 0 ? String(r[b.map.desc] || '').trim().slice(0, 80) : '';
    return { ok: true, date, amount: round2(Math.abs(amt)), type, note, cat: guessCategory(note, type) };
  });
}
function startBankImport(fileName, rows) {
  const header = rows.shift();
  const g = guessColumns(header);
  const amountCol = g.amount >= 0 ? g.amount : -1;
  ui.bank = {
    fileName, header, rows,
    map: { date: Math.max(0, g.date), desc: g.desc, amount: amountCol, debit: amountCol >= 0 ? -1 : g.debit, credit: amountCol >= 0 ? -1 : g.credit },
    account: state.local.defaultAccount, sign: 'normal',
  };
  ui.bank.fmt = detectDateFormat(rows.slice(0, 30).map(r => r[ui.bank.map.date]));
  ui.bank.dec = detectDecimal(rows.slice(0, 30).flatMap(r => [r[amountCol], r[g.debit], r[g.credit]]).filter(Boolean));
  ui.tab = 'settings';
  render(); window.scrollTo(0, 0);
}
function finishBankImport() {
  const b = ui.bank;
  const seen = new Set(state.tx.filter(t => t.account === b.account).map(t => `${t.date}|${t.type}|${C.cents(t.amount)}|${normNote(t.note)}`));
  let added = 0, dup = 0;
  for (const r of bankRows(b)) {
    if (!r.ok) continue;
    const k = `${r.date}|${r.type}|${C.cents(r.amount)}|${normNote(r.note)}`;
    if (seen.has(k)) { dup++; continue; }
    seen.add(k);
    put('tx', C.applyCategoryLink({ id: uid(), type: r.type, amount: r.amount, cat: r.cat, account: b.account, note: r.note, date: r.date, ts: Date.now(), imported: true }, state.cats, state.accounts));
    added++;
  }
  ui.bank = null;
  toast(`Imported ${added} transactions${dup ? `, skipped ${dup} duplicates` : ''}`);
  commit();
}
function importOwnCsv(rows) {
  const head = rows.shift().map(h => h.trim().toLowerCase());
  const ix = n => head.indexOf(n);
  let n = 0;
  for (const r of rows) {
    const date = (r[ix('date')] || '').trim();
    const amount = Math.abs(parseAmount(r[ix('amount')]));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amount) continue;
    let type = (r[ix('type')] || '').trim().toLowerCase();
    if (!['income', 'expense', 'transfer'].includes(type)) type = 'expense';
    const findAcc = name => state.accounts.find(a => a.name.toLowerCase() === String(name || '').trim().toLowerCase())?.id;
    const account = findAcc(r[ix('account')]) || state.local.defaultAccount;
    const toAccount = type === 'transfer' ? findAcc(r[ix('to account')]) : null;
    if (type === 'transfer' && !toAccount) continue;
    const name = (r[ix('category')] || '').trim();
    let c = name ? state.cats.find(x => x.name.toLowerCase() === name.toLowerCase() || x.id === name) : null;
    if (type !== 'transfer' && !c && name) c = put('cats', { id: uid(), name: name.slice(0, 24), emoji: '🏷️', color: PALETTE[state.cats.length % PALETTE.length], type });
    put('tx', { id: uid(), type, amount: round2(amount), cat: type === 'transfer' ? (c?.id || null) : c ? c.id : (type === 'income' ? 'other-in' : 'other'), account, toAccount,
      note: ix('note') >= 0 ? (r[ix('note')] || '').trim() : '', member: ix('who') >= 0 ? (r[ix('who')] || '').trim() || null : null, date, ts: Date.now() });
    n++;
  }
  return n;
}
async function importCsvFile(file) {
  const rows = parseCsv(await file.text());
  if (rows.length < 2) { toast('That file has no rows'); return; }
  const head = rows[0].map(h => h.trim().toLowerCase());
  if (['date', 'type', 'category', 'amount'].every(h => head.includes(h))) { toast(`Imported ${importOwnCsv(rows)} transactions`); commit(); }
  else startBankImport(file.name, rows);
}

async function exportBackup() {
  const data = {};
  for (const k of [...C.COLLECTIONS, ...C.DOCS]) data[k] = state[k];
  data.receipts = {};
  for (const t of state.tx) if (t.receiptId) { try { const r = await store.receiptGet(t.receiptId); if (r) data.receipts[t.receiptId] = r; } catch { /* missing */ } }
  const pass = $('#backupPass')?.value || '';
  let file = { app: 'spendanalyser', version: 2, exported: new Date().toISOString(), data };
  if (pass) {
    const salt = randomSalt();
    file = { app: 'spendanalyser', version: 2, exported: file.exported, encrypted: { salt, iterations: 310000, data: await encryptJson(await deriveKey(pass, salt), data) } };
  }
  download(`spendanalyser-backup-${todayIso()}${pass ? '-encrypted' : ''}.json`, JSON.stringify(file), 'application/json');
  toast(pass ? 'Encrypted backup downloaded' : 'Backup downloaded (not encrypted)');
}
async function restoreBackup(file) {
  try {
    const parsed = JSON.parse(await file.text());
    let data;
    if (parsed.encrypted) {
      const pass = $('#backupPass')?.value || '';
      if (!pass) { toast('Enter the backup passphrase first'); return; }
      try { data = await decryptJson(await deriveKey(pass, parsed.encrypted.salt, parsed.encrypted.iterations), parsed.encrypted.data); }
      catch { toast('Wrong passphrase for this backup'); return; }
    } else if (parsed.app === 'spendanalyser' && parsed.data) data = parsed.data;
    else if (Array.isArray(parsed.tx)) data = migrateV1(parsed); // v1 backup
    else throw new Error('Not a SpendAnalyser backup');
    if (!confirm(`Replace all data with this backup (${data.tx?.length || 0} transactions)?${state.local.sync?.session ? ' Synced devices will be updated too.' : ''}`)) return;
    replaceAll(data);
    for (const [id, img] of Object.entries(data.receipts || {})) await putReceipt(id, img);
    toast('Backup restored');
    commit();
  } catch (e) { toast('Restore failed: ' + e.message); }
}
// Replaces all synced data via put/del so other devices receive the same change.
function replaceAll(data) {
  const n = normalize({ ...data, local: state.local, tombstones: state.tombstones });
  for (const k of C.COLLECTIONS) {
    const keep = new Set(n[k].map(x => x.id));
    for (const x of [...state[k]]) if (!keep.has(x.id)) del(k, x.id);
    for (const x of n[k]) put(k, { ...x });
  }
  for (const k of C.DOCS) { const { updatedAt, ...rest } = n[k]; putDoc(k, rest); }
  fmtCache = {};
}

function loadDemo() {
  const t = new Date(), today = todayIso(), out = [];
  const rnd = (lo, hi) => round2(lo + Math.random() * (hi - lo));
  const ensureAcc = a => { if (!state.accounts.some(x => x.id === a.id)) put('accounts', a); };
  ensureAcc({ id: 'savings', name: 'Savings', type: 'savings', opening: 4000 });
  ensureAcc({ id: 'broker', name: 'Index funds', type: 'investment', opening: 6000 });
  ensureAcc({ id: 'visa', name: 'Visa card', type: 'credit', opening: -250, limit: 3000, dueDay: 15 });
  ensureAcc({ id: 'carloan', name: 'Car loan', type: 'loan', opening: -14000, rate: 6.5, emi: 380, dueDay: 5 });
  const cashAcc = state.accounts.find(a => a.id === 'cash');
  if (cashAcc && !cashAcc.opening) put('accounts', { ...cashAcc, opening: 300 });
  const main = state.accounts.find(a => a.id === 'main');
  if (main && !main.opening) put('accounts', { ...main, opening: 2500 });
  const items = [['food', 'Coffee', 3, 5, 'visa'], ['food', 'Lunch', 9, 16, 'main'], ['groceries', 'Supermarket', 20, 85, 'main'], ['transport', 'Metro', 2, 4, 'cash'],
    ['shopping', 'Clothes', 25, 90, 'visa'], ['fun', 'Cinema', 10, 25, 'visa'], ['health', 'Pharmacy', 6, 30, 'main'], ['bills', 'Phone', 20, 30, 'main'], ['travel', 'Train tickets', 30, 120, 'visa']];
  for (let i = 0; i < 160; i++) {
    const d = iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - Math.floor(Math.random() * 170)));
    const [c, note, lo, hi, a] = items[Math.floor(Math.random() * items.length)];
    out.push({ type: 'expense', amount: rnd(lo, hi), cat: c, note, date: d, account: a });
  }
  for (let k = 0; k < 6; k++) {
    const m = (day) => iso(new Date(t.getFullYear(), t.getMonth() - k, day));
    out.push({ type: 'income', amount: 3400, cat: 'salary', note: 'Salary', date: m(1), account: 'main' });
    out.push({ type: 'expense', amount: 1100, cat: 'home', note: 'Rent', date: m(2), account: 'main' });
    out.push({ type: 'transfer', amount: 300, note: 'Monthly saving', date: m(3), account: 'main', toAccount: 'savings' });
    out.push({ type: 'transfer', amount: 250, cat: 'invest', note: 'Monthly index fund', date: m(4), account: 'main', toAccount: 'broker' });
    out.push({ type: 'transfer', amount: 380, note: 'Car loan EMI', date: m(5), account: 'main', toAccount: 'carloan' });
    out.push({ type: 'expense', amount: 75, cat: 'interest', note: 'Loan interest', date: m(5), account: 'carloan' });
    out.push({ type: 'transfer', amount: 400, note: 'Card payment', date: m(14), account: 'main', toAccount: 'visa' });
  }
  out.filter(x => x.date <= today).forEach(x => put('tx', { id: uid(), ts: Date.now(), ...x, cat: x.cat || null, toAccount: x.toAccount || null }));
  if (!state.budgets.total) putDoc('budgets', { total: 2200, byCat: { ...state.budgets.byCat, food: { amount: 150, carry: true, since: addMonths(monthKey(t), -3) }, shopping: { amount: 120 } }, annualByCat: { ...state.budgets.annualByCat, travel: 1500 } });
  if (!state.goals.length) {
    put('goals', { id: uid(), name: 'Emergency fund', target: 10000, account: 'savings', deadline: iso(new Date(t.getFullYear() + 1, 5, 30)) });
    put('goals', { id: uid(), name: 'Summer holiday', target: 2000, saved: 650, deadline: iso(new Date(t.getFullYear() + 1, 5, 1)) });
  }
  if (!state.recurring.some(r => r.note === 'Internet')) {
    const due = addDays(today, 3);
    put('recurring', { id: uid(), type: 'expense', amount: 39, cat: 'bills', account: 'main', note: 'Internet', freq: 'monthly', day: parseDate(due).getDate(), next: due, mode: 'remind' });
  }
  toast('Demo data loaded');
  commit();
}

/* ================= cloud sync ================= */
let syncClient = null, syncKey = null, syncing = false, syncAgain = false, syncTimer = null;
let syncState = { status: 'idle', error: '' };
const syncReady = () => !!(syncClient && state.local.sync?.session && syncKey);
function syncLine() {
  const s = state.local.sync;
  if (syncState.status === 'syncing') return 'Syncing…';
  if (syncState.status === 'error') return 'Last sync failed: ' + syncState.error;
  return s?.lastSync ? `Last synced ${new Date(s.lastSync).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}` : 'Not synced yet';
}
function drawSyncBadge() {
  const b = $('#syncBadge'), on = !!state.local.sync?.session;
  b.hidden = !on;
  if (!on) return;
  b.className = 'icon-btn sync-badge ' + (!syncKey ? 'warn' : syncState.status);
  b.title = !syncKey ? 'Sync locked — enter passphrase in Settings' : syncLine();
  const line = $('#syncLine'); if (line) line.textContent = syncLine();
}
function setSyncState(status, error = '') { syncState = { status, error }; drawSyncBadge(); }
function makeClient() {
  const s = state.local.sync;
  syncClient = s?.url ? new SupabaseSync(s, s.session, sess => { state.local.sync.session = sess; save(); }) : null;
}
function scheduleSync(delay = 2000) {
  if (!syncReady()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}
async function buildRow(key, dirtyT) {
  const i = key.indexOf(':'), kind = key.slice(0, i), id = key.slice(i + 1);
  let data = null, updatedAt = dirtyT;
  if (kind === 'receipt') { try { data = await store.receiptGet(id); } catch { data = null; } }
  else if (C.DOCS.includes(kind)) { const { updatedAt: u, ...rest } = state[kind]; data = rest; updatedAt = u; }
  else {
    const obj = state[kind]?.find(x => x.id === id);
    if (obj) { const { updatedAt: u, ...rest } = obj; data = rest; updatedAt = u ?? dirtyT; }
    else updatedAt = state.tombstones[key] ?? dirtyT;
  }
  return { id: key, kind, payload: data == null ? null : await encryptJson(syncKey, data), client_updated: updatedAt || 0, deleted: data == null };
}
async function syncNow() {
  if (!syncReady()) return;
  if (syncing) { syncAgain = true; return; }
  if (!navigator.onLine) { setSyncState('error', 'offline'); return; }
  syncing = true; setSyncState('syncing');
  try {
    // 1. push local changes
    const snapshot = { ...state.local.dirty }, keys = Object.keys(snapshot);
    for (let i = 0; i < keys.length;) {
      const batch = []; let bytes = 0;
      while (i < keys.length && batch.length < 200 && bytes < 1.5e6) {
        const row = await buildRow(keys[i], snapshot[keys[i]]); i++;
        batch.push(row); bytes += row.payload?.length || 0;
      }
      await syncClient.push(batch);
      for (const r of batch) if (state.local.dirty[r.id] === snapshot[r.id]) delete state.local.dirty[r.id];
      save();
    }
    // 2. pull remote changes
    const rows = await syncClient.pull(state.local.sync.cursor || 0);
    let changed = false;
    for (const row of rows) {
      state.local.sync.cursor = Math.max(state.local.sync.cursor || 0, Number(row.seq));
      if (row.kind === 'meta') continue;
      const i = row.id.indexOf(':'), kind = row.id.slice(0, i), id = row.id.slice(i + 1);
      if (state.local.dirty[row.id] && state.local.dirty[row.id] > Number(row.client_updated)) continue; // our newer edit is still queued
      let data = null;
      if (!row.deleted) {
        try { data = await decryptJson(syncKey, row.payload); }
        catch { throw new Error('cannot decrypt cloud data — wrong sync passphrase on this device?'); }
      }
      if (kind === 'receipt') { if (row.deleted) await store.receiptDel(id).catch(() => {}); else await store.receiptPut(id, data); continue; }
      if (C.applyRecord(state, { kind, id, updatedAt: Number(row.client_updated), deleted: row.deleted, data })) changed = true;
    }
    state.local.sync.lastSync = Date.now();
    if (changed) { fmtCache = {}; runRecurring(); }
    save();
    setSyncState('ok');
    if (changed && !isTyping()) render();
    if (Object.keys(state.local.dirty).length) syncAgain = true;
  } catch (e) {
    setSyncState('error', e.message);
    if (/Not signed in|refresh token|invalid.*token|JWT/i.test(e.message)) { state.local.sync.session = null; save(); render(); }
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; scheduleSync(800); }
  }
}
const isTyping = () => document.activeElement?.matches?.('input, textarea, select') || !$('#sheet').hidden;
function markAllDirty() {
  for (const k of C.COLLECTIONS) for (const x of state[k]) markDirty(`${k}:${x.id}`, x.updatedAt || 0);
  for (const [key, t] of Object.entries(state.tombstones)) markDirty(key, t);
  for (const k of C.DOCS) markDirty(`${k}:${k}`, state[k].updatedAt || 0);
  for (const t of state.tx) if (t.receiptId) markDirty(`receipt:${t.receiptId}`, t.updatedAt || 1);
}
async function syncAction(act) {
  const s = state.local.sync;
  try {
    if (act === 'sync-config') {
      const url = $('#sbUrl').value.trim(), anonKey = $('#sbKey').value.trim();
      if (!/^https?:\/\/.+/.test(url) || anonKey.length < 20) { toast('Enter the project URL and anon key from Supabase → Project Settings → API'); return; }
      state.local.sync = { url, anonKey, session: null, cursor: 0 };
      makeClient(); save(); render();
    } else if (act === 'sync-signin' || act === 'sync-signup') {
      const email = $('#sbEmail').value.trim(), pass = $('#sbPass').value;
      if (!email || pass.length < 8) { toast('Enter your email and a password of at least 8 characters'); return; }
      s.email = email;
      const session = act === 'sync-signin' ? await syncClient.signIn(email, pass) : await syncClient.signUp(email, pass);
      if (!session) { toast('Account created. Confirm the email Supabase sent you, then sign in.'); render(); return; }
      s.cursor = 0;
      save(); render(); toast('Signed in. Now set your sync passphrase.');
    } else if (act === 'sync-unlock') {
      const pass = $('#syncPass').value;
      if (pass.length < 10) { toast('Use at least 10 characters for the sync passphrase'); return; }
      toast('Checking passphrase…');
      const key = await deriveKey(pass, 'spendanalyser-sync:' + s.session.user.id);
      const check = await syncClient.getOne('meta:keycheck');
      if (check) {
        try { await decryptJson(key, check.payload); }
        catch { toast('That passphrase does not match the one used on your other devices'); return; }
      } else {
        await syncClient.push([{ id: 'meta:keycheck', kind: 'meta', payload: await encryptJson(key, 'spendanalyser'), client_updated: Date.now(), deleted: false }]);
      }
      syncKey = key;
      try { await store.kvSet('syncKey', key); } catch { /* key kept for this session only */ }
      s.cursor = 0;
      markAllDirty(); save(); render();
      toast('Sync is on');
      await syncNow();
    } else if (act === 'sync-now') {
      await syncNow();
      toast(syncState.status === 'error' ? 'Sync failed: ' + syncState.error : 'Synced');
      render();
    } else if (act === 'sync-signout') {
      if (!confirm('Sign out of cloud sync on this device? Your data stays on this device.')) return;
      await syncClient?.signOut();
      syncKey = null;
      try { await store.kvDel('syncKey'); } catch { /* ignore */ }
      s.session = null; s.cursor = 0;
      save(); render();
    } else if (act === 'sync-forget') {
      if (s.session) { toast('Sign out first'); return; }
      state.local.sync = null; syncClient = null; save(); render();
    }
  } catch (e) { toast(e.message); }
}

/* ================= theme ================= */
function applyTheme() {
  const t = state.local.theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

/* ================= events ================= */
let lastDeleted = null, pendingReceiptDelete = null;
document.addEventListener('click', async e => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { ui.tab = tabBtn.dataset.tab; ui.selectMode = false; render(); window.scrollTo(0, 0); return; }
  const typeBtn = e.target.closest('.seg [data-type]');
  if (typeBtn) { sheet.type = typeBtn.dataset.type; drawSheet(); return; }
  const catBtn = e.target.closest('#catGrid [data-cat]');
  if (catBtn) { sheet.cat = catBtn.dataset.cat; drawSheet(); return; }
  const kp = e.target.closest('#keypad button');
  if (kp) { keyIn(kp.dataset.key || kp.textContent); return; }
  const pp = e.target.closest('#pinPad button');
  if (pp) { pinKey(pp.dataset.key || pp.textContent); return; }
  if (e.target.id === 'backdrop') { closeSheet(); return; }

  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const id = el.dataset.id;
  const act = el.dataset.act;
  if (act.startsWith('sync-')) { el.disabled = true; await syncAction(act); el.disabled = false; return; }
  switch (act) {
    case 'open-add': openSheet(); break;
    case 'open-transfer': openSheet(null, { type: 'transfer' }); break;
    case 'close-add': closeSheet(); break;
    case 'save-tx': el.disabled = true; try { await saveSheet(); } finally { el.disabled = false; } break;
    case 'edit-tx': openSheet(state.tx.find(t => t.id === id)); break;
    case 'delete-tx': {
      const t = state.tx.find(x => x.id === sheet.editId);
      del('tx', t.id);
      lastDeleted = t;
      if (t.receiptId) { clearTimeout(pendingReceiptDelete); const rid = t.receiptId; pendingReceiptDelete = setTimeout(() => { if (!state.tx.some(x => x.receiptId === rid)) { delReceipt(rid); save(); scheduleSync(); } }, 6000); }
      closeSheet(); commit();
      toast('Deleted', '<button data-act="restore">Undo</button>');
      break;
    }
    case 'restore': if (lastDeleted) { put('tx', lastDeleted); lastDeleted = null; commit(); $('#toast').hidden = true; } break;
    case 'undo': del('tx', id); commit(); $('#toast').hidden = true; break;
    case 'view-receipt': $('#viewerImg').src = $('#receiptThumb').src; $('#viewer').hidden = false; break;
    case 'close-viewer': $('#viewer').hidden = true; break;
    case 'remove-receipt': sheet.receipt = null; sheet.receiptRemoved = true; drawReceipt(); break;
    case 'month': {
      const nm = addMonths(ui.month, +el.dataset.dir);
      if (nm <= monthKey(new Date())) { ui.month = nm; render(); }
      break;
    }
    case 'preset': { const p = state.presets.find(x => x.id === id); if (p) quickLog(p); break; }
    case 'del-preset': del('presets', id); commit(); break;
    case 'log-reminder': logReminder(id, false); break;
    case 'skip-reminder': logReminder(id, true); break;
    case 'pay-account': {
      const a = acc(id), owed = Math.max(0, -C.accountBalance(a, state.tx));
      openSheet(null, { type: 'transfer', toAccount: id, amount: a.type === 'loan' && a.emi ? a.emi : round2(owed), note: `${a.name} payment`, account: liveAccounts().find(x => x.type === 'bank')?.id });
      break;
    }
    case 'del-recurring':
      if (confirm('Stop this recurring transaction? Past entries are kept.')) { del('recurring', id); commit(); }
      break;
    case 'stat-cat': ui.statCat = id; render(); break;
    // history: bulk editing
    case 'select-mode': ui.selectMode = true; ui.selected = new Set(); render(); break;
    case 'select-done': ui.selectMode = false; ui.selected = new Set(); render(); break;
    case 'toggle-sel': ui.selected.has(id) ? ui.selected.delete(id) : ui.selected.add(id); render(); break;
    case 'select-all': {
      const ids = filteredTx().map(t => t.id);
      ui.selected = ui.selected.size === ids.length ? new Set() : new Set(ids);
      render(); break;
    }
    case 'bulk-delete': {
      const n = ui.selected.size;
      if (!confirm(`Delete ${n} transaction${n > 1 ? 's' : ''}? This cannot be undone.`)) break;
      for (const tid of ui.selected) { const t = state.tx.find(x => x.id === tid); if (t?.receiptId) await delReceipt(t.receiptId); del('tx', tid); }
      ui.selected = new Set(); toast(`Deleted ${n}`); commit(); break;
    }
    case 'export-csv': exportCsv(filteredTx()); break;
    case 'export-xlsx': exportXlsx(filteredTx()); break;
    case 'export-csv-all': exportCsv([...state.tx].sort(sortTx)); break;
    case 'export-xlsx-all': exportXlsx([...state.tx].sort(sortTx)); break;
    case 'export-backup': await exportBackup(); break;
    // accounts
    case 'new-acc': ui.editAcc = 'new'; ui.newAccType = null; render(); break;
    case 'new-link-acc': closeSheet(); ui.tab = 'accounts'; ui.editAcc = 'new'; ui.newAccType = el.dataset.type; render(); $('#accForm')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); break;
    case 'edit-acc': ui.editAcc = id; render(); $('#accForm')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); break;
    case 'cancel-acc': ui.editAcc = null; render(); break;
    case 'save-acc': {
      const name = $('#accName').value.trim(), type = $('#accType').value;
      if (!name) { toast('Give the account a name'); break; }
      const base = ui.editAcc === 'new' ? { id: uid() } : { ...state.accounts.find(a => a.id === ui.editAcc) };
      const raw = parseFloat($('#accOpening').value) || 0;
      const a = { ...base, name, type, opening: C.LIABILITY_TYPES.includes(type) ? -Math.abs(raw) : raw };
      const num = sel => { const v = $(sel)?.value; return v ? +v : undefined; };
      if (type === 'credit') a.limit = num('#accLimit');
      if (type === 'loan') { a.rate = num('#accRate'); a.emi = num('#accEmi'); }
      if (C.LIABILITY_TYPES.includes(type)) a.dueDay = num('#accDue');
      put('accounts', a); ui.editAcc = null; ui.newAccType = null;
      convertLinked(); commit(); break;
    }
    case 'archive-acc': { const a = state.accounts.find(x => x.id === ui.editAcc); put('accounts', { ...a, archived: !a.archived }); ui.editAcc = null; commit(); break; }
    case 'delete-acc': {
      const used = state.tx.filter(t => t.account === ui.editAcc || t.toAccount === ui.editAcc).length;
      if (used) { toast(`This account has ${used} transactions — archive it instead`); break; }
      if (liveAccounts().length <= 1) { toast('Keep at least one account'); break; }
      if (!confirm('Delete this account?')) break;
      del('accounts', ui.editAcc);
      if (state.local.defaultAccount === ui.editAcc) state.local.defaultAccount = liveAccounts()[0].id;
      ui.editAcc = null; commit(); break;
    }
    // goals
    case 'new-goal': ui.editGoal = 'new'; render(); break;
    case 'edit-goal': ui.editGoal = id; render(); break;
    case 'cancel-goal': ui.editGoal = null; render(); break;
    case 'save-goal': {
      const name = $('#goalName').value.trim(), target = +$('#goalTarget').value;
      if (!name || !(target > 0)) { toast('Enter a name and a target amount'); break; }
      const base = ui.editGoal === 'new' ? { id: uid(), saved: 0 } : { ...state.goals.find(g => g.id === ui.editGoal) };
      put('goals', { ...base, name, target, deadline: $('#goalDeadline').value || null, account: $('#goalAccount').value || null });
      ui.editGoal = null; commit(); break;
    }
    case 'delete-goal': if (confirm('Delete this goal?')) { del('goals', ui.editGoal); ui.editGoal = null; commit(); } break;
    case 'goal-add': case 'goal-sub': {
      const v = +$(`[data-goal-amt="${id}"]`).value;
      if (!(v > 0)) { toast('Enter an amount'); break; }
      const g = state.goals.find(x => x.id === id);
      put('goals', { ...g, saved: Math.max(0, round2((+g.saved || 0) + (act === 'goal-add' ? v : -v))) }); commit(); break;
    }
    // settings
    case 'add-cat': {
      const name = $('#newCatName').value.trim();
      if (!name) { toast('Give the category a name'); break; }
      put('cats', { id: uid(), name, emoji: $('#newCatEmoji').value.trim() || '🏷️', color: PALETTE[state.cats.length % PALETTE.length], type: $('#newCatType').value });
      commit(); break;
    }
    case 'del-cat': {
      const c = cat(id), used = state.tx.filter(t => t.cat === id);
      const fallback = c.type === 'income' ? 'other-in' : 'other';
      if (id === fallback) { toast('This fallback category cannot be deleted'); break; }
      if (!confirm(used.length ? `Delete “${c.name}”? Its ${used.length} transactions move to “${cat(fallback).name}”.` : `Delete “${c.name}”?`)) break;
      used.forEach(t => put('tx', { ...t, cat: t.type === 'transfer' ? null : fallback }));
      state.recurring.filter(r => r.cat === id).forEach(r => put('recurring', { ...r, cat: r.type === 'transfer' ? null : fallback }));
      state.presets.filter(p => p.cat === id).forEach(p => del('presets', p.id));
      if (state.budgets.byCat[id] || state.budgets.annualByCat[id]) {
        const byCat = { ...state.budgets.byCat }, annualByCat = { ...state.budgets.annualByCat };
        delete byCat[id]; delete annualByCat[id];
        putDoc('budgets', { byCat, annualByCat });
      }
      del('cats', id); commit(); break;
    }
    case 'add-member': {
      const m = $('#newMember').value.trim();
      if (!m || state.prefs.members.includes(m)) break;
      putDoc('prefs', { members: [...state.prefs.members, m] }); commit(); break;
    }
    case 'del-member': putDoc('prefs', { members: state.prefs.members.filter(m => m !== id) }); commit(); break;
    case 'set-pin': {
      const pin = $('#newPin').value.trim();
      if (!/^\d{4,6}$/.test(pin)) { toast('PIN must be 4–6 digits'); break; }
      state.local.pinHash = await hashPin(pin); state.local.pinLen = pin.length;
      save(); render(); toast('PIN set'); break;
    }
    case 'remove-pin': state.local.pinHash = null; state.local.pinLen = 0; save(); render(); toast('PIN removed'); break;
    case 'lock-now': if (state.local.pinHash) showLock(); break;
    case 'toggle-notify': {
      if (state.local.notify && Notification.permission === 'granted') state.local.notify = false;
      else {
        const p = await Notification.requestPermission();
        state.local.notify = p === 'granted';
        if (p !== 'granted') toast('Notifications are blocked in your browser settings');
      }
      save(); render(); break;
    }
    case 'bank-import': finishBankImport(); break;
    case 'bank-cancel': ui.bank = null; render(); break;
    case 'demo': loadDemo(); break;
    case 'reset':
      if (!confirm(`Erase all transactions, accounts, budgets and goals?${state.local.sync?.session ? ' This also erases them on your synced devices.' : ''} This cannot be undone.`)) break;
      replaceAll(defaultState());
      try { await store.receiptClear(); } catch { /* ignore */ }
      toast('All data erased'); commit(); break;
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') {
    ui.q = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos);
  }
});
document.addEventListener('change', async e => {
  const t = e.target;
  const bankMap = { bkDate: 'date', bkDesc: 'desc', bkAmount: 'amount', bkDebit: 'debit', bkCredit: 'credit' };
  if (bankMap[t.id] && ui.bank) { ui.bank.map[bankMap[t.id]] = +t.value; render(); return; }
  if (t.dataset.linkCat) {
    const c = state.cats.find(x => x.id === t.dataset.linkCat), [kind, ref] = t.value.split(':');
    const { linkAccount, linkType, ...rest } = c;
    put('cats', { ...rest, ...(kind === 'acc' ? { linkAccount: ref } : kind === 'type' ? { linkType: ref } : {}) });
    convertLinked(); return commit();
  }
  switch (t.id) {
    case 'fType': ui.fType = t.value; ui.selected.clear(); return render();
    case 'fCat': ui.fCat = t.value; ui.selected.clear(); return render();
    case 'fAcc': ui.fAcc = t.value; ui.selected.clear(); return render();
    case 'fRange': ui.range = t.value; ui.selected.clear(); return render();
    case 'fFrom': ui.from = t.value; return render();
    case 'fTo': ui.to = t.value; return render();
    case 'bulkCat': case 'bulkAcc': case 'bulkDate': {
      if (!t.value) return;
      let n = 0, skipped = 0;
      for (const id of ui.selected) {
        const x = state.tx.find(y => y.id === id);
        if (!x) continue;
        if (t.id === 'bulkCat') { if (x.type === 'transfer' || cat(t.value).type !== x.type) { skipped++; continue; } put('tx', C.applyCategoryLink({ ...x, cat: t.value }, state.cats, state.accounts)); }
        else if (t.id === 'bulkAcc') { if (x.toAccount === t.value) { skipped++; continue; } put('tx', { ...x, account: t.value }); }
        else put('tx', { ...x, date: t.value });
        n++;
      }
      toast(`Updated ${n}${skipped ? `, skipped ${skipped} (type doesn't match)` : ''}`);
      return commit();
    }
    case 'accInput': sheet.account = t.value; return drawSheet();
    case 'toAccInput': sheet.toAccount = t.value; return;
    case 'repeatInput': return drawSheet();
    case 'accType': {
      const cur = ui.editAcc === 'new' ? {} : { ...state.accounts.find(a => a.id === ui.editAcc) };
      const draft = { ...cur, name: $('#accName').value, type: t.value };
      ui.editAcc = ui.editAcc || 'new';
      const holder = $('#accForm');
      holder.outerHTML = accountForm(draft);
      return;
    }
    case 'receiptInput': {
      const f = t.files[0]; if (!f) return;
      try { sheet.receipt = await compressImage(f); sheet.receiptRemoved = false; drawReceipt(); }
      catch { toast('Could not read that image'); }
      t.value = ''; return;
    }
    case 'setCurrency': putDoc('prefs', { currency: t.value }); fmtCache = {}; return commit();
    case 'setTheme': state.local.theme = t.value; save(); return applyTheme();
    case 'setDefAcc': state.local.defaultAccount = t.value; return save();
    case 'importCsv': if (t.files[0]) await importCsvFile(t.files[0]); t.value = ''; return;
    case 'importBackup': if (t.files[0]) await restoreBackup(t.files[0]); t.value = ''; return;
    case 'bkFmt': ui.bank.fmt = t.value; return render();
    case 'bkDec': ui.bank.dec = t.value; return render();
    case 'bkAcc': ui.bank.account = t.value; return render();
    case 'bkSign': ui.bank.sign = t.value; return render();
  }
  if (t.dataset.budget) {
    const v = Math.max(0, round2(parseFloat(t.value) || 0)), k = t.dataset.budget;
    if (k === 'total') putDoc('budgets', { total: v });
    else {
      const byCat = { ...state.budgets.byCat };
      if (v) byCat[k] = { ...(byCat[k] || {}), amount: v }; else delete byCat[k];
      putDoc('budgets', { byCat });
    }
    return commit();
  }
  if (t.dataset.carry) {
    const k = t.dataset.carry, byCat = { ...state.budgets.byCat };
    byCat[k] = { ...byCat[k], carry: t.checked, since: t.checked ? (byCat[k].since && byCat[k].carry ? byCat[k].since : ui.month) : null };
    putDoc('budgets', { byCat });
    return commit();
  }
  if (t.dataset.annual) {
    const v = Math.max(0, round2(parseFloat(t.value) || 0)), k = t.dataset.annual;
    if (k === 'total') putDoc('budgets', { annualTotal: v });
    else { const a = { ...state.budgets.annualByCat }; if (v) a[k] = v; else delete a[k]; putDoc('budgets', { annualByCat: a }); }
    return commit();
  }
  if (t.dataset.ruleMode) {
    const r = state.recurring.find(x => x.id === t.dataset.ruleMode);
    put('recurring', { ...r, mode: t.value });
    if (t.value === 'auto') runRecurring();
    return commit();
  }
});
document.addEventListener('keydown', e => {
  if (!$('#lock').hidden) {
    if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === 'Backspace') pinKey('back');
    return;
  }
  if (!$('#viewer').hidden && e.key === 'Escape') { $('#viewer').hidden = true; return; }
  if ($('#sheet').hidden) return;
  if (e.key === 'Escape') { closeSheet(); return; }
  if (e.target.matches('input, select')) { if (e.key === 'Enter' && e.target.type !== 'file') saveSheet(); return; }
  if (/^[\d.]$/.test(e.key)) keyIn(e.key);
  else if (e.key === 'Backspace') keyIn('back');
  else if (e.key === 'Enter') saveSheet();
});
window.addEventListener('online', () => scheduleSync(500));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (runRecurring()) commit(); scheduleSync(300); } });
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);

/* ================= boot ================= */
(async function boot() {
  state = await loadState();
  if (state.local.sync?.url) {
    makeClient();
    try { syncKey = (await store.kvGet('syncKey')) || null; } catch { syncKey = null; }
  }
  applyTheme();
  const added = runRecurring();
  save();
  render();
  if (added) toast(`Added ${added} recurring transaction${added > 1 ? 's' : ''}`);
  const start = () => { handleUrl(); dailyReminderCheck(); syncNow(); };
  if (state.local.pinHash) showLock(start); else start();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

// Exposed for debugging in the browser console only.
window.__spend = { get state() { return state; }, syncNow };
