'use strict';
/* SpendAnalyser — offline-first expense tracker. All data stays in this browser (localStorage). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const KEY = 'spendanalyser.v1';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayIso = () => iso(new Date());
const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const round2 = n => Math.round(n * 100) / 100;

const DEFAULT_CATS = [
  { id: 'food', name: 'Food & Dining', emoji: '🍔', color: '#f97316', type: 'expense' },
  { id: 'groceries', name: 'Groceries', emoji: '🛒', color: '#22c55e', type: 'expense' },
  { id: 'transport', name: 'Transport', emoji: '🚌', color: '#3b82f6', type: 'expense' },
  { id: 'shopping', name: 'Shopping', emoji: '🛍️', color: '#ec4899', type: 'expense' },
  { id: 'bills', name: 'Bills', emoji: '💡', color: '#eab308', type: 'expense' },
  { id: 'home', name: 'Home & Rent', emoji: '🏠', color: '#8b5cf6', type: 'expense' },
  { id: 'health', name: 'Health', emoji: '💊', color: '#14b8a6', type: 'expense' },
  { id: 'fun', name: 'Fun', emoji: '🎬', color: '#ef4444', type: 'expense' },
  { id: 'travel', name: 'Travel', emoji: '✈️', color: '#06b6d4', type: 'expense' },
  { id: 'subs', name: 'Subscriptions', emoji: '🔁', color: '#6366f1', type: 'expense' },
  { id: 'other', name: 'Other', emoji: '📦', color: '#64748b', type: 'expense' },
  { id: 'salary', name: 'Salary', emoji: '💼', color: '#16a34a', type: 'income' },
  { id: 'gift', name: 'Gifts', emoji: '🎁', color: '#d946ef', type: 'income' },
  { id: 'other-in', name: 'Other income', emoji: '💰', color: '#0ea5e9', type: 'income' },
];
const PALETTE = ['#f97316', '#22c55e', '#3b82f6', '#ec4899', '#eab308', '#8b5cf6', '#14b8a6', '#ef4444', '#06b6d4', '#6366f1', '#84cc16', '#f43f5e'];

const defaultState = () => ({
  tx: [],
  cats: DEFAULT_CATS.map(c => ({ ...c })),
  budgets: { total: 0, byCat: {} },
  recurring: [],
  presets: [
    { id: uid(), amount: 3.5, cat: 'food', note: 'Coffee', type: 'expense' },
    { id: uid(), amount: 12, cat: 'food', note: 'Lunch', type: 'expense' },
    { id: uid(), amount: 2.5, cat: 'transport', note: 'Bus', type: 'expense' },
  ],
  settings: { currency: 'EUR', theme: 'system', pinHash: null, pinLen: 0 },
});

let state = load();
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaultState(), ...JSON.parse(raw) };
  } catch (e) { /* storage unavailable or corrupt: start fresh */ }
  return defaultState();
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { toast('Could not save — storage is unavailable'); }
}

const ui = { tab: 'home', month: firstOfMonth(new Date()), q: '', fType: '', fCat: '' };
function firstOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }

/* ---------- formatting & lookups ---------- */
let fmtCache = {};
function money(n, opts = {}) {
  const cur = state.settings.currency;
  const k = cur + (opts.compact ? 'c' : '');
  if (!fmtCache[k]) {
    try {
      fmtCache[k] = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: opts.compact ? 0 : 2 });
    } catch (e) { fmtCache[k] = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }); }
  }
  return fmtCache[k].format(n);
}
const cat = id => state.cats.find(c => c.id === id) || { id, name: 'Unknown', emoji: '❔', color: '#94a3b8', type: 'expense' };
const fmtDay = s => {
  const d = parseDate(s), t = todayIso();
  const y = iso(new Date(Date.now() - 864e5));
  if (s === t) return 'Today';
  if (s === y) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
const monthLabel = d => d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const inMonth = (t, d) => t.date.startsWith(monthKey(d));
const sum = arr => round2(arr.reduce((a, t) => a + t.amount, 0));

/* ---------- recurring ---------- */
function advance(dateStr, freq, anchorDay) {
  const d = parseDate(dateStr);
  if (freq === 'weekly') d.setDate(d.getDate() + 7);
  else if (freq === 'monthly') {
    const y = d.getFullYear(), m = d.getMonth() + 1;
    return iso(new Date(y, m, Math.min(anchorDay, daysIn(y, m))));
  } else if (freq === 'yearly') {
    const y = d.getFullYear() + 1, m = d.getMonth();
    return iso(new Date(y, m, Math.min(anchorDay, daysIn(y, m))));
  }
  return iso(d);
}
function runRecurring() {
  const t = todayIso();
  let added = 0;
  for (const r of state.recurring) {
    let guard = 0;
    while (r.next <= t && guard++ < 500) {
      state.tx.push({ id: uid(), type: r.type, amount: r.amount, cat: r.cat, note: r.note, date: r.next, ts: Date.now(), recurId: r.id });
      r.next = advance(r.next, r.freq, r.day);
      added++;
    }
  }
  if (added) { save(); toast(`Added ${added} recurring transaction${added > 1 ? 's' : ''}`); }
}

/* ---------- rendering ---------- */
const view = $('#view');
function render() {
  $$('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  $('#lockBtn').hidden = !state.settings.pinHash;
  view.innerHTML = ({ home: viewHome, history: viewHistory, stats: viewStats, plan: viewPlan, settings: viewSettings }[ui.tab])();
}

function monthNav() {
  const isCurrent = monthKey(ui.month) === monthKey(new Date());
  return `<div class="month-nav">
    <button data-act="month" data-dir="-1" aria-label="Previous month">‹</button>
    <strong>${esc(monthLabel(ui.month))}</strong>
    <button data-act="month" data-dir="1" aria-label="Next month" ${isCurrent ? 'disabled style="opacity:.35"' : ''}>›</button>
  </div>`;
}

function txItem(t) {
  const c = cat(t.cat);
  const sign = t.type === 'income' ? '+' : '−';
  return `<li class="tx" data-act="edit-tx" data-id="${t.id}">
    <div class="ico" style="background:${c.color}22">${c.emoji}</div>
    <div class="body"><div class="title">${esc(t.note || c.name)}</div>
      <div class="sub">${esc(c.name)} · ${esc(fmtDay(t.date))}${t.recurId ? ' · 🔁' : ''}</div></div>
    <div class="amt ${t.type}">${sign}${money(t.amount)}</div>
  </li>`;
}

function budgetBar(spent, budget) {
  const pct = budget > 0 ? Math.min(100, spent / budget * 100) : 0;
  const cls = spent > budget ? 'over' : pct >= 80 ? 'warn' : '';
  return `<div class="bar ${cls}"><i style="width:${pct}%"></i></div>`;
}

function viewHome() {
  const m = ui.month;
  const txm = state.tx.filter(t => inMonth(t, m));
  const spent = sum(txm.filter(t => t.type === 'expense'));
  const income = sum(txm.filter(t => t.type === 'income'));
  const budget = +state.budgets.total || 0;
  const now = new Date();
  const isCurrent = monthKey(m) === monthKey(now);
  const daysLeft = isCurrent ? daysIn(m.getFullYear(), m.getMonth()) - now.getDate() + 1 : 0;
  const todaySpent = sum(state.tx.filter(t => t.type === 'expense' && t.date === todayIso()));

  let budgetCard = '';
  if (budget > 0) {
    const left = round2(budget - spent);
    budgetCard = `<div class="card"><h3>Monthly budget <span class="muted small">${money(spent)} / ${money(budget)}</span></h3>
      ${budgetBar(spent, budget)}
      <p class="small ${left < 0 ? 'expense' : 'muted'}" style="margin:10px 0 0">
      ${left < 0 ? `Over budget by ${money(-left)}` : `${money(left)} left${isCurrent && daysLeft > 0 ? ` · about <b>${money(left / daysLeft)}</b>/day for ${daysLeft} day${daysLeft > 1 ? 's' : ''}` : ''}`}</p></div>`;
  } else {
    budgetCard = `<div class="card"><h3>No budget yet</h3><p class="muted small" style="margin:0 0 10px">Set a monthly limit to see a safe-to-spend amount per day.</p>
      <button class="btn" data-tab-go="plan">Set a budget</button></div>`;
  }

  const byCat = groupByCat(txm.filter(t => t.type === 'expense')).slice(0, 4);
  const recent = [...state.tx].sort(sortTx).slice(0, 6);

  return `${monthNav()}
  <div class="card">
    <div class="muted small">Spent ${isCurrent ? 'this month' : 'in ' + esc(monthLabel(m))}${isCurrent ? ` · today ${money(todaySpent)}` : ''}</div>
    <div class="hero">${money(spent)}</div>
    <div class="summary" style="margin-top:12px">
      <div><div class="lbl">Income</div><div class="val income">${money(income)}</div></div>
      <div><div class="lbl">Expenses</div><div class="val expense">${money(spent)}</div></div>
      <div><div class="lbl">Net</div><div class="val">${money(round2(income - spent))}</div></div>
    </div>
  </div>
  ${budgetCard}
  <div class="card"><h3>Quick add <span class="muted small">one tap logs it today</span></h3>
    <div class="presets">${state.presets.map(p => `<button class="chip" data-act="preset" data-id="${p.id}">${cat(p.cat).emoji} ${esc(p.note || cat(p.cat).name)} · ${money(p.amount)}</button>`).join('') || '<span class="muted small">Tick “Save as quick button” when adding to create one.</span>'}</div>
  </div>
  ${byCat.length ? `<div class="card"><h3>Top categories</h3>${byCat.map(([c, v]) => catRow(c, v, spent)).join('')}</div>` : ''}
  <div class="card"><h3>Recent <button class="btn small" data-tab-go="history">See all</button></h3>
    ${recent.length ? `<ul class="list">${recent.map(txItem).join('')}</ul>` : `<div class="empty">No transactions yet.<br>Tap <b>+</b> to log your first expense.</div>`}
  </div>`;
}

function catRow(catId, value, total, budget) {
  const c = cat(catId);
  const pct = total > 0 ? Math.round(value / total * 100) : 0;
  return `<div class="cat-row"><span>${c.emoji}</span><span>${esc(c.name)}</span>
    <b>${money(value)} <span class="muted small">${budget ? '/ ' + money(budget) : pct + '%'}</span></b>
    ${budget ? budgetBar(value, budget) : `<div class="bar"><i style="width:${pct}%;background:${c.color}"></i></div>`}</div>`;
}

function groupByCat(list) {
  const map = {};
  for (const t of list) map[t.cat] = round2((map[t.cat] || 0) + t.amount);
  return Object.entries(map).sort((a, b) => b[1] - a[1]);
}
const sortTx = (a, b) => (b.date.localeCompare(a.date)) || (b.ts - a.ts);

function viewHistory() {
  const q = ui.q.toLowerCase();
  const list = state.tx.filter(t =>
    (!ui.fType || t.type === ui.fType) &&
    (!ui.fCat || t.cat === ui.fCat) &&
    (!q || (t.note || '').toLowerCase().includes(q) || cat(t.cat).name.toLowerCase().includes(q) || String(t.amount).includes(q))
  ).sort(sortTx);

  const groups = {};
  for (const t of list) (groups[t.date] ||= []).push(t);

  const body = Object.entries(groups).map(([d, items]) => {
    const net = round2(items.reduce((a, t) => a + (t.type === 'income' ? t.amount : -t.amount), 0));
    return `<div class="day-head"><span>${esc(fmtDay(d))}</span><span>${net >= 0 ? '+' : '−'}${money(Math.abs(net))}</span></div>
      <ul class="list">${items.map(txItem).join('')}</ul>`;
  }).join('');

  const totalOut = sum(list.filter(t => t.type === 'expense'));
  const totalIn = sum(list.filter(t => t.type === 'income'));

  return `<div class="filters">
      <input type="search" id="q" placeholder="Search notes, categories, amounts" value="${esc(ui.q)}">
      <select id="fType"><option value="">All types</option><option value="expense" ${ui.fType === 'expense' ? 'selected' : ''}>Expenses</option><option value="income" ${ui.fType === 'income' ? 'selected' : ''}>Income</option></select>
      <select id="fCat"><option value="">All categories</option>${state.cats.map(c => `<option value="${c.id}" ${ui.fCat === c.id ? 'selected' : ''}>${c.emoji} ${esc(c.name)}</option>`).join('')}</select>
    </div>
    <div class="card" id="historyList">
      <div class="muted small">${list.length} transaction${list.length === 1 ? '' : 's'} · out <span class="expense">${money(totalOut)}</span> · in <span class="income">${money(totalIn)}</span></div>
      ${body || '<div class="empty">Nothing matches.</div>'}
    </div>`;
}

function donut(entries) {
  const total = entries.reduce((a, [, v]) => a + v, 0);
  const r = 52, C = 2 * Math.PI * r;
  let acc = 0;
  const arcs = entries.map(([id, v]) => {
    const len = v / total * C;
    const s = `<circle r="${r}" cx="70" cy="70" fill="none" stroke="${cat(id).color}" stroke-width="22"
      stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-acc}" transform="rotate(-90 70 70)"><title>${esc(cat(id).name)}: ${money(v)}</title></circle>`;
    acc += len;
    return s;
  }).join('');
  return `<svg viewBox="0 0 140 140" width="150" height="150" role="img" aria-label="Spending by category">${arcs}
    <text x="70" y="66" text-anchor="middle" style="font-size:9px">Total</text>
    <text x="70" y="82" text-anchor="middle" style="font-size:13px;font-weight:700;fill:var(--text)">${esc(money(total, { compact: true }))}</text></svg>`;
}

function dailyBars(m) {
  const y = m.getFullYear(), mo = m.getMonth(), n = daysIn(y, mo);
  const vals = Array.from({ length: n }, (_, i) => sum(state.tx.filter(t => t.type === 'expense' && t.date === `${y}-${pad(mo + 1)}-${pad(i + 1)}`)));
  const max = Math.max(...vals, 1), W = 310, H = 110, bw = W / n;
  const bars = vals.map((v, i) => {
    const h = v / max * (H - 18);
    return `<rect x="${i * bw + 1}" y="${H - 14 - h}" width="${Math.max(bw - 2, 1)}" height="${h}" rx="2" fill="var(--accent)"><title>${i + 1}: ${money(v)}</title></rect>`;
  }).join('');
  const labels = [1, 10, 20, n].map(d => `<text x="${(d - .5) * bw}" y="${H - 2}" text-anchor="middle">${d}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Daily spending">${bars}${labels}</svg>`;
}

function trend(m) {
  const months = Array.from({ length: 6 }, (_, i) => new Date(m.getFullYear(), m.getMonth() - 5 + i, 1));
  const data = months.map(d => {
    const list = state.tx.filter(t => inMonth(t, d));
    return { d, out: sum(list.filter(t => t.type === 'expense')), inc: sum(list.filter(t => t.type === 'income')) };
  });
  const max = Math.max(...data.flatMap(x => [x.out, x.inc]), 1), W = 310, H = 120, gw = W / 6;
  const bars = data.map((x, i) => {
    const ho = x.out / max * (H - 20), hi = x.inc / max * (H - 20);
    return `<rect x="${i * gw + 8}" y="${H - 14 - ho}" width="${gw / 2 - 10}" height="${ho}" rx="2" fill="var(--expense)"><title>Spent ${money(x.out)}</title></rect>
      <rect x="${i * gw + gw / 2 + 2}" y="${H - 14 - hi}" width="${gw / 2 - 10}" height="${hi}" rx="2" fill="var(--income)"><title>Income ${money(x.inc)}</title></rect>
      <text x="${i * gw + gw / 2}" y="${H - 2}" text-anchor="middle">${esc(x.d.toLocaleDateString(undefined, { month: 'short' }))}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Six month trend">${bars}</svg>
    <div class="legend" style="display:flex;gap:16px"><div><i style="background:var(--expense)"></i>Spent</div><div><i style="background:var(--income)"></i>Income</div></div>`;
}

function viewStats() {
  const m = ui.month;
  const exp = state.tx.filter(t => inMonth(t, m) && t.type === 'expense');
  const total = sum(exp);
  const prev = new Date(m.getFullYear(), m.getMonth() - 1, 1);
  const prevTotal = sum(state.tx.filter(t => inMonth(t, prev) && t.type === 'expense'));
  const entries = groupByCat(exp);
  const isCurrent = monthKey(m) === monthKey(new Date());
  const days = isCurrent ? new Date().getDate() : daysIn(m.getFullYear(), m.getMonth());
  const biggest = exp.reduce((a, t) => (!a || t.amount > a.amount ? t : a), null);
  const change = prevTotal > 0 ? Math.round((total - prevTotal) / prevTotal * 100) : null;

  return `${monthNav()}
    <div class="card"><h3>Where it went</h3>
      ${entries.length ? `<div class="donut-wrap">${donut(entries)}<div class="legend">${entries.map(([id, v]) =>
        `<div><i style="background:${cat(id).color}"></i><span>${cat(id).emoji} ${esc(cat(id).name)}</span><span>${money(v)} · ${Math.round(v / total * 100)}%</span></div>`).join('')}</div></div>`
      : '<div class="empty">No expenses this month.</div>'}
    </div>
    <div class="card"><h3>Insights</h3><div class="insights">
      <div><span class="muted small">Daily average</span><b>${money(total / Math.max(days, 1))}</b></div>
      <div><span class="muted small">vs last month</span><b class="${change > 0 ? 'expense' : 'income'}">${change === null ? '—' : (change > 0 ? '▲ ' : '▼ ') + Math.abs(change) + '%'}</b></div>
      <div><span class="muted small">Top category</span><b>${entries[0] ? cat(entries[0][0]).emoji + ' ' + esc(cat(entries[0][0]).name) : '—'}</b></div>
      <div><span class="muted small">Biggest expense</span><b>${biggest ? money(biggest.amount) : '—'}</b><span class="muted small">${biggest ? esc(biggest.note || cat(biggest.cat).name) : ''}</span></div>
    </div></div>
    <div class="card"><h3>Daily spending</h3>${dailyBars(m)}</div>
    <div class="card"><h3>6-month trend</h3>${trend(m)}</div>`;
}

function viewPlan() {
  const m = ui.month;
  const exp = state.tx.filter(t => inMonth(t, m) && t.type === 'expense');
  const spent = sum(exp);
  const byCat = Object.fromEntries(groupByCat(exp));
  const total = +state.budgets.total || 0;
  const expCats = state.cats.filter(c => c.type === 'expense');
  const freqLbl = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };

  return `${monthNav()}
    <div class="card"><h3>Monthly budget <span class="muted small">${money(spent)} spent</span></h3>
      <input type="number" inputmode="decimal" min="0" step="1" data-budget="total" value="${total || ''}" placeholder="e.g. 1500">
      ${total ? `<div style="margin-top:10px">${budgetBar(spent, total)}</div>` : ''}
    </div>
    <div class="card"><h3>Category budgets <span class="muted small">optional</span></h3>
      ${expCats.map(c => {
        const b = +state.budgets.byCat[c.id] || 0, v = byCat[c.id] || 0;
        return `<div style="margin-bottom:12px">
          <div class="setting" style="padding:0 0 6px"><span>${c.emoji} ${esc(c.name)} <span class="muted small">${money(v)}</span></span>
          <input type="number" inputmode="decimal" min="0" step="1" data-budget="${c.id}" value="${b || ''}" placeholder="No limit" style="max-width:120px"></div>
          ${b ? budgetBar(v, b) : ''}</div>`;
      }).join('')}
    </div>
    <div class="card"><h3>Recurring <span class="muted small">auto-added on the due date</span></h3>
      ${state.recurring.length ? `<ul class="list">${state.recurring.map(r => `<li class="tx" style="cursor:default">
        <div class="ico" style="background:${cat(r.cat).color}22">${cat(r.cat).emoji}</div>
        <div class="body"><div class="title">${esc(r.note || cat(r.cat).name)}</div><div class="sub">${freqLbl[r.freq]} · next ${esc(fmtDay(r.next))}</div></div>
        <div class="amt ${r.type}">${money(r.amount)}</div>
        <button class="del" data-act="del-recurring" data-id="${r.id}" aria-label="Stop recurring">✕</button></li>`).join('')}</ul>`
      : '<p class="muted small" style="margin:0">Add rent, salary or subscriptions with <b>Repeat</b> in the add screen.</p>'}
    </div>`;
}

const CURRENCIES = ['EUR', 'USD', 'GBP', 'DKK', 'SEK', 'NOK', 'CHF', 'INR', 'JPY', 'AUD', 'CAD', 'SGD', 'AED', 'CNY', 'BRL', 'ZAR', 'PLN'];
function viewSettings() {
  const s = state.settings;
  const base = location.href.split('?')[0].split('#')[0];
  return `<div class="card"><h3>General</h3>
      <div class="setting"><span>Currency</span><select id="setCurrency">${CURRENCIES.map(c => `<option ${c === s.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="setting"><span>Theme</span><select id="setTheme">${['system', 'light', 'dark'].map(t => `<option value="${t}" ${t === s.theme ? 'selected' : ''}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></div>
    </div>
    <div class="card"><h3>Passcode lock</h3>
      ${s.pinHash ? `<p class="muted small" style="margin:0 0 10px">The app asks for your PIN when it opens.</p><button class="btn danger" data-act="remove-pin">Remove PIN</button>`
      : `<div class="setting"><input type="password" id="newPin" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="4–6 digits" style="max-width:none"><button class="btn primary" data-act="set-pin">Set PIN</button></div>`}
      <p class="muted small" style="margin:10px 0 0">Keeps casual eyes out on a shared device. Data is stored unencrypted in this browser.</p>
    </div>
    <div class="card"><h3>Categories</h3>
      <ul class="list">${state.cats.map(c => `<li class="tx" style="cursor:default;padding:6px 4px">
        <div class="ico" style="background:${c.color}22;width:32px;height:32px">${c.emoji}</div>
        <div class="body"><div class="title">${esc(c.name)}</div><div class="sub">${c.type}</div></div>
        <button class="del" data-act="del-cat" data-id="${c.id}" aria-label="Delete ${esc(c.name)}">✕</button></li>`).join('')}</ul>
      <div class="row2" style="grid-template-columns:60px 1fr 1fr auto;margin-top:10px">
        <input type="text" id="newCatEmoji" placeholder="🙂" maxlength="4">
        <input type="text" id="newCatName" placeholder="Name" maxlength="24">
        <select id="newCatType"><option value="expense">Expense</option><option value="income">Income</option></select>
        <button class="btn" data-act="add-cat">Add</button>
      </div>
    </div>
    <div class="card"><h3>Quick buttons</h3>
      ${state.presets.length ? `<ul class="list">${state.presets.map(p => `<li class="tx" style="cursor:default;padding:6px 4px"><div class="body">${cat(p.cat).emoji} ${esc(p.note || cat(p.cat).name)}</div><b>${money(p.amount)}</b>
        <button class="del" data-act="del-preset" data-id="${p.id}" aria-label="Remove quick button">✕</button></li>`).join('')}</ul>` : '<p class="muted small" style="margin:0">None yet.</p>'}
    </div>
    <div class="card"><h3>Log without opening the app</h3>
      <p class="muted small" style="margin:0 0 8px">Add this link to an iPhone Shortcut (then assign it to Back Tap or Siri) or an Android home-screen shortcut. It logs the expense instantly:</p>
      <code>${esc(base)}?add=4.5&amp;cat=food&amp;note=Coffee</code>
      <p class="muted small" style="margin:8px 0 0">Use <code>?add</code> alone to just open the add screen. Category ids: ${state.cats.map(c => `<code>${esc(c.id)}</code>`).join(' ')}</p>
    </div>
    <div class="card"><h3>Your data</h3>
      <div class="btn-row">
        <button class="btn" data-act="export-csv">Export CSV</button>
        <button class="btn" data-act="export-json">Backup (JSON)</button>
        <label class="btn">Import<input type="file" id="importFile" accept=".json,.csv,text/csv,application/json" hidden></label>
        <button class="btn" data-act="demo">Load demo data</button>
        <button class="btn danger" data-act="reset">Erase all</button>
      </div>
      <p class="muted small" style="margin:10px 0 0">${state.tx.length} transactions stored on this device only.</p>
    </div>
    <p class="muted small" style="text-align:center">SpendAnalyser · works offline · v1.0</p>`;
}

/* ---------- add / edit sheet ---------- */
const sheet = { type: 'expense', amount: '', cat: 'food', editId: null };
function openSheet(tx) {
  sheet.editId = tx ? tx.id : null;
  sheet.type = tx ? tx.type : 'expense';
  sheet.amount = tx ? String(tx.amount) : '';
  sheet.cat = tx ? tx.cat : (state.cats.find(c => c.type === 'expense') || {}).id;
  $('#noteInput').value = tx ? tx.note || '' : '';
  $('#dateInput').value = tx ? tx.date : todayIso();
  $('#repeatInput').value = '';
  $('#repeatInput').disabled = !!tx;
  $('#presetInput').checked = false;
  $('#sheetTitle').textContent = tx ? 'Edit transaction' : 'Add transaction';
  $('#deleteBtn').hidden = !tx;
  $('#sheet').hidden = false;
  $('#backdrop').hidden = false;
  drawSheet();
}
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; }
function drawSheet() {
  $$('.seg button').forEach(b => b.classList.toggle('active', b.dataset.type === sheet.type));
  const cats = state.cats.filter(c => c.type === sheet.type);
  if (!cats.some(c => c.id === sheet.cat)) sheet.cat = cats[0]?.id;
  $('#catGrid').innerHTML = cats.map(c => `<button data-cat="${c.id}" class="${c.id === sheet.cat ? 'active' : ''}"><span>${c.emoji}</span>${esc(c.name)}</button>`).join('');
  const n = parseFloat(sheet.amount || '0');
  $('#amountDisplay').textContent = sheet.amount ? (sheet.amount.endsWith('.') || /\.\d?0$/.test(sheet.amount) ? sheet.amount : money(n)) : money(0);
  $('#amountDisplay').className = 'amount-display ' + sheet.type;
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
function saveSheet() {
  const amount = round2(parseFloat(sheet.amount));
  if (!(amount > 0)) { toast('Enter an amount'); return; }
  if (!sheet.cat) { toast('Pick a category'); return; }
  const note = $('#noteInput').value.trim();
  const date = $('#dateInput').value || todayIso();
  if (sheet.editId) {
    const t = state.tx.find(x => x.id === sheet.editId);
    Object.assign(t, { type: sheet.type, amount, cat: sheet.cat, note, date });
    toast('Saved');
  } else {
    const repeat = $('#repeatInput').value;
    const tx = { id: uid(), type: sheet.type, amount, cat: sheet.cat, note, date, ts: Date.now() };
    if (repeat) {
      const r = { id: uid(), type: sheet.type, amount, cat: sheet.cat, note, freq: repeat, day: parseDate(date).getDate(), next: date };
      state.recurring.push(r);
      tx.recurId = r.id;
      r.next = advance(date, repeat, r.day);
    }
    state.tx.push(tx);
    if ($('#presetInput').checked) state.presets.push({ id: uid(), amount, cat: sheet.cat, note, type: sheet.type });
    toastUndo(`${sheet.type === 'income' ? 'Income' : 'Expense'} ${money(amount)} added`, tx.id);
    if (repeat) runRecurring();
  }
  save(); closeSheet(); render();
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, html) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${html || ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}
function toastUndo(msg, id) { toast(msg, `<button data-act="undo" data-id="${id}">Undo</button>`); }

/* ---------- quick log (presets & URL) ---------- */
function quickLog({ amount, cat: c, note, type }) {
  const a = round2(+amount);
  if (!(a > 0)) return false;
  const known = state.cats.find(x => x.id === c);
  const t = { id: uid(), type: type || known?.type || 'expense', amount: a, cat: known ? c : 'other', note: note || '', date: todayIso(), ts: Date.now() };
  state.tx.push(t); save(); render();
  toastUndo(`${cat(t.cat).emoji} ${money(a)} logged`, t.id);
  return true;
}
function handleUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.has('add')) return;
  const amount = p.get('add');
  history.replaceState(null, '', location.pathname);
  if (amount && quickLog({ amount, cat: p.get('cat') || 'other', note: p.get('note') || '', type: p.get('type') })) return;
  openSheet();
  if (p.get('cat')) { sheet.cat = p.get('cat'); drawSheet(); }
}

/* ---------- PIN lock ---------- */
async function hashPin(pin) {
  const data = new TextEncoder().encode('spendanalyser:' + pin);
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 5381; for (const b of data) h = ((h << 5) + h + b) >>> 0; return 'djb2:' + h;
}
let pinEntry = '';
let afterUnlock = null;
function showLock(cb) { pinEntry = ''; afterUnlock = cb; drawDots(); $('#lock').hidden = false; }
function drawDots() { $('#pinDots').innerHTML = Array.from({ length: state.settings.pinLen }, (_, i) => `<i class="${i < pinEntry.length ? 'on' : ''}"></i>`).join(''); }
async function pinKey(k) {
  if (k === 'back') pinEntry = pinEntry.slice(0, -1);
  else if (/^\d$/.test(k) && pinEntry.length < state.settings.pinLen) pinEntry += k;
  drawDots();
  if (pinEntry.length === state.settings.pinLen) {
    if (await hashPin(pinEntry) === state.settings.pinHash) {
      $('#lock').hidden = true; pinEntry = '';
      if (afterUnlock) { const cb = afterUnlock; afterUnlock = null; cb(); }
    } else {
      const d = $('#pinDots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake');
      pinEntry = ''; setTimeout(drawDots, 300);
    }
  }
}

/* ---------- import / export ---------- */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
function exportCsv() {
  const rows = [['Date', 'Type', 'Category', 'Amount', 'Note']]
    .concat([...state.tx].sort(sortTx).map(t => [t.date, t.type, cat(t.cat).name, t.amount.toFixed(2), t.note || '']));
  download(`spendanalyser-${todayIso()}.csv`, rows.map(r => r.map(csvCell).join(',')).join('\n'), 'text/csv');
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function importCsv(text) {
  const rows = parseCsv(text);
  const head = rows.shift().map(h => h.trim().toLowerCase());
  const ix = n => head.indexOf(n);
  if (ix('date') < 0 || ix('amount') < 0) throw new Error('CSV needs at least Date and Amount columns');
  let n = 0;
  for (const r of rows) {
    const date = (r[ix('date')] || '').trim();
    let amount = parseFloat((r[ix('amount')] || '').replace(/[^\d.-]/g, ''));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amount) continue;
    let type = ix('type') >= 0 ? (r[ix('type')] || '').trim().toLowerCase() : '';
    if (type !== 'income' && type !== 'expense') type = 'expense';
    amount = Math.abs(amount);
    const catName = ix('category') >= 0 ? (r[ix('category')] || '').trim() : '';
    let c = state.cats.find(x => x.name.toLowerCase() === catName.toLowerCase() || x.id === catName);
    if (!c && catName) {
      c = { id: uid(), name: catName.slice(0, 24), emoji: '🏷️', color: PALETTE[state.cats.length % PALETTE.length], type };
      state.cats.push(c);
    }
    state.tx.push({ id: uid(), type, amount: round2(amount), cat: c ? c.id : (type === 'income' ? 'other-in' : 'other'), note: ix('note') >= 0 ? (r[ix('note')] || '').trim() : '', date, ts: Date.now() });
    n++;
  }
  return n;
}
async function importFile(file) {
  const text = await file.text();
  try {
    if (file.name.toLowerCase().endsWith('.json')) {
      const data = JSON.parse(text);
      if (!Array.isArray(data.tx) || !Array.isArray(data.cats)) throw new Error('Not a SpendAnalyser backup');
      if (!confirm(`Replace all current data with this backup (${data.tx.length} transactions)?`)) return;
      state = { ...defaultState(), ...data, settings: { ...defaultState().settings, ...data.settings } };
      fmtCache = {};
      toast('Backup restored');
    } else {
      toast(`Imported ${importCsv(text)} transactions`);
    }
    save(); applyTheme(); render();
  } catch (e) { toast('Import failed: ' + e.message); }
}

function loadDemo() {
  const d = new Date(); const out = [];
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const items = [['food', 'Coffee', 3, 5], ['food', 'Lunch', 9, 16], ['groceries', 'Supermarket', 20, 80], ['transport', 'Metro', 2, 4],
    ['shopping', 'Clothes', 25, 90], ['fun', 'Cinema', 10, 25], ['health', 'Pharmacy', 6, 30], ['bills', 'Phone', 20, 30]];
  for (let i = 0; i < 150; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() - Math.floor(Math.random() * 150));
    const [c, note, lo, hi] = pick(items);
    out.push({ id: uid(), type: 'expense', amount: round2(lo + Math.random() * (hi - lo)), cat: c, note, date: iso(day), ts: Date.now() - i });
  }
  for (let k = 0; k < 6; k++) {
    const m = new Date(d.getFullYear(), d.getMonth() - k, 1);
    out.push({ id: uid(), type: 'income', amount: 3200, cat: 'salary', note: 'Salary', date: iso(m), ts: Date.now() });
    out.push({ id: uid(), type: 'expense', amount: 1100, cat: 'home', note: 'Rent', date: iso(new Date(m.getFullYear(), m.getMonth(), 2)), ts: Date.now() });
  }
  state.tx.push(...out.filter(t => t.date <= todayIso()));
  if (!state.budgets.total) state.budgets.total = 2000;
  save(); render(); toast('Demo data loaded');
}

/* ---------- theme ---------- */
function applyTheme() {
  const t = state.settings.theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { ui.tab = tabBtn.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const go = e.target.closest('[data-tab-go]');
  if (go) { ui.tab = go.dataset.tabGo; render(); window.scrollTo(0, 0); return; }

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
  if (!el) return;
  const id = el.dataset.id;
  switch (el.dataset.act) {
    case 'open-add': openSheet(); break;
    case 'close-add': closeSheet(); break;
    case 'save-tx': saveSheet(); break;
    case 'edit-tx': openSheet(state.tx.find(t => t.id === id)); break;
    case 'delete-tx': {
      const t = state.tx.find(x => x.id === sheet.editId);
      state.tx = state.tx.filter(x => x.id !== sheet.editId);
      save(); closeSheet(); render();
      toast('Deleted', `<button data-act="restore">Undo</button>`);
      lastDeleted = t;
      break;
    }
    case 'restore': if (lastDeleted) { state.tx.push(lastDeleted); lastDeleted = null; save(); render(); $('#toast').hidden = true; } break;
    case 'undo': state.tx = state.tx.filter(t => t.id !== id); save(); render(); $('#toast').hidden = true; break;
    case 'month': {
      const nm = new Date(ui.month.getFullYear(), ui.month.getMonth() + +el.dataset.dir, 1);
      if (nm <= firstOfMonth(new Date())) { ui.month = nm; render(); }
      break;
    }
    case 'preset': { const p = state.presets.find(x => x.id === id); if (p) quickLog(p); break; }
    case 'del-preset': state.presets = state.presets.filter(p => p.id !== id); save(); render(); break;
    case 'del-recurring':
      if (confirm('Stop this recurring transaction? Past entries are kept.')) { state.recurring = state.recurring.filter(r => r.id !== id); save(); render(); }
      break;
    case 'add-cat': {
      const name = $('#newCatName').value.trim();
      if (!name) { toast('Give the category a name'); break; }
      state.cats.push({ id: uid(), name, emoji: $('#newCatEmoji').value.trim() || '🏷️', color: PALETTE[state.cats.length % PALETTE.length], type: $('#newCatType').value });
      save(); render(); break;
    }
    case 'del-cat': {
      const c = cat(id);
      const used = state.tx.filter(t => t.cat === id).length;
      const fallback = c.type === 'income' ? 'other-in' : 'other';
      if (id === fallback) { toast('This fallback category cannot be deleted'); break; }
      if (!confirm(used ? `Delete “${c.name}”? Its ${used} transactions move to “${cat(fallback).name}”.` : `Delete “${c.name}”?`)) break;
      state.tx.forEach(t => { if (t.cat === id) t.cat = fallback; });
      state.recurring.forEach(r => { if (r.cat === id) r.cat = fallback; });
      state.presets = state.presets.filter(p => p.cat !== id);
      delete state.budgets.byCat[id];
      state.cats = state.cats.filter(x => x.id !== id);
      save(); render(); break;
    }
    case 'set-pin': {
      const pin = $('#newPin').value.trim();
      if (!/^\d{4,6}$/.test(pin)) { toast('PIN must be 4–6 digits'); break; }
      state.settings.pinHash = await hashPin(pin); state.settings.pinLen = pin.length;
      save(); render(); toast('PIN set'); break;
    }
    case 'remove-pin': state.settings.pinHash = null; state.settings.pinLen = 0; save(); render(); toast('PIN removed'); break;
    case 'lock-now': if (state.settings.pinHash) showLock(); break;
    case 'export-csv': exportCsv(); break;
    case 'export-json': download(`spendanalyser-backup-${todayIso()}.json`, JSON.stringify(state, null, 2), 'application/json'); break;
    case 'demo': loadDemo(); break;
    case 'reset':
      if (confirm('Erase all transactions, budgets and settings on this device? This cannot be undone.')) { state = defaultState(); fmtCache = {}; save(); applyTheme(); render(); toast('All data erased'); }
      break;
  }
});
let lastDeleted = null;

document.addEventListener('input', e => {
  if (e.target.id === 'q') {
    ui.q = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos);
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'fType') { ui.fType = t.value; render(); }
  else if (t.id === 'fCat') { ui.fCat = t.value; render(); }
  else if (t.id === 'setCurrency') { state.settings.currency = t.value; fmtCache = {}; save(); render(); }
  else if (t.id === 'setTheme') { state.settings.theme = t.value; save(); applyTheme(); }
  else if (t.dataset.budget) {
    const v = Math.max(0, round2(parseFloat(t.value) || 0));
    if (t.dataset.budget === 'total') state.budgets.total = v;
    else if (v) state.budgets.byCat[t.dataset.budget] = v; else delete state.budgets.byCat[t.dataset.budget];
    save(); render();
  } else if (t.id === 'importFile' && t.files[0]) importFile(t.files[0]);
});
document.addEventListener('keydown', e => {
  if (!$('#lock').hidden) {
    if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === 'Backspace') pinKey('back');
    return;
  }
  if ($('#sheet').hidden) return;
  if (e.key === 'Escape') { closeSheet(); return; }
  if (e.target.matches('input, select')) { if (e.key === 'Enter') saveSheet(); return; }
  if (/^[\d.]$/.test(e.key)) keyIn(e.key);
  else if (e.key === 'Backspace') keyIn('back');
  else if (e.key === 'Enter') saveSheet();
});

/* ---------- boot ---------- */
applyTheme();
runRecurring();
render();
if (state.settings.pinHash) showLock(handleUrl); else handleUrl();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
