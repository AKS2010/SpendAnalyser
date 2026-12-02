import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/calc.js';

const T = (type, amount, date, extra = {}) => ({ id: Math.random().toString(36), type, amount, date, cat: 'food', account: 'bank', ...extra });

test('total income sums only valid income transactions', () => {
  const tx = [T('income', 1000, '2026-11-01'), T('income', 250.55, '2026-11-15'), T('expense', 99, '2026-11-02'), T('transfer', 500, '2026-11-03', { toAccount: 'sav' })];
  assert.equal(C.totals(tx).income, 1250.55);
});

test('total expenses sums only expenses and avoids float drift', () => {
  const tx = Array.from({ length: 10 }, () => T('expense', 0.1, '2026-11-01'));
  assert.equal(C.totals(tx).expense, 1); // 0.1 * 10 in floats is 0.9999999999999999
});

test('net savings = income − expenses; savings rate = savings / income × 100', () => {
  const t = C.totals([T('income', 3000, '2026-11-01'), T('expense', 2250, '2026-11-05')]);
  assert.equal(t.savings, 750);
  assert.equal(t.rate, 25);
});

test('savings rate is null without income and can be negative', () => {
  assert.equal(C.totals([T('expense', 10, '2026-11-01')]).rate, null);
  assert.equal(C.totals([T('income', 100, '2026-11-01'), T('expense', 150, '2026-11-01')]).rate, -50);
});

test('transfers are neither income nor expense (no double counting)', () => {
  const t = C.totals([T('transfer', 500, '2026-11-03', { toAccount: 'sav' })]);
  assert.deepEqual([t.income, t.expense, t.savings], [0, 0, 0]);
});

test('monthly comparison respects calendar-month boundaries', () => {
  const tx = [T('expense', 10, '2026-10-31'), T('expense', 20, '2026-11-01'), T('expense', 30, '2026-11-30'), T('expense', 40, '2026-12-01')];
  assert.equal(C.monthTotals(tx, '2026-10').expense, 10);
  assert.equal(C.monthTotals(tx, '2026-11').expense, 50);
  assert.equal(C.monthTotals(tx, '2026-12').expense, 40);
  assert.deepEqual(C.monthBounds('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(C.monthBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(C.pctChange(50, 10), 400);
  assert.equal(C.pctChange(50, 0), null);
});

test('budget utilization = actual / budget × 100', () => {
  assert.equal(C.utilization(45, 60), 75);
  assert.equal(C.utilization(60, 60), 100);
  assert.equal(C.utilization(10, 0), null);
});

test('alerts fire once when 50/80/100% thresholds are crossed', () => {
  assert.deepEqual(C.crossedThresholds(20, 30, 60), [50]);
  assert.deepEqual(C.crossedThresholds(0, 60, 60), [50, 80, 100]);
  assert.deepEqual(C.crossedThresholds(30, 40, 60), []);
  assert.deepEqual(C.crossedThresholds(47.99, 48, 60), [80]);
});

test('carry-forward rolls unused and overspent budget into next month', () => {
  const b = { amount: 100, carry: true, since: '2026-09' };
  const tx = [T('expense', 70, '2026-09-10'), T('expense', 150, '2026-10-10')];
  assert.equal(C.budgetAvailable(b, tx, 'food', '2026-09'), 100);
  assert.equal(C.budgetAvailable(b, tx, 'food', '2026-10'), 130); // 100 + 30 unused
  assert.equal(C.budgetAvailable(b, tx, 'food', '2026-11'), 80);  // 130 − 150 + 100
  assert.equal(C.budgetAvailable({ amount: 100 }, tx, 'food', '2026-11'), 100);
});

test('annual budget spend covers the whole calendar year only', () => {
  const tx = [T('expense', 10, '2025-12-31'), T('expense', 20, '2026-01-01'), T('expense', 30, '2026-12-31', { cat: 'fun' })];
  assert.equal(C.yearSpent(tx, 2026), 50);
  assert.equal(C.yearSpent(tx, 2026, 'fun'), 30);
});

test('account balance = opening + credits − debits, including transfers', () => {
  const bank = { id: 'bank', opening: 1000 };
  const tx = [T('income', 500, '2026-11-01'), T('expense', 200, '2026-11-02'),
    T('transfer', 300, '2026-11-03', { account: 'bank', toAccount: 'sav' }), T('transfer', 50, '2026-11-04', { account: 'sav', toAccount: 'bank' })];
  assert.equal(C.accountBalance(bank, tx), 1050);
  assert.equal(C.accountBalance({ id: 'sav', opening: 0 }, tx), 250);
  assert.equal(C.accountBalance(bank, tx, '2026-11-01'), 1500);
});

test('net worth = total assets − total liabilities', () => {
  const accounts = [{ id: 'bank', opening: 2000 }, { id: 'card', opening: -300, type: 'credit' }, { id: 'loan', opening: -10000, type: 'loan' }];
  const tx = [T('expense', 100, '2026-11-01', { account: 'card' }), T('transfer', 400, '2026-11-02', { account: 'bank', toAccount: 'loan' })];
  assert.deepEqual(C.netWorth(accounts, tx), { assets: 1600, liabilities: 10000, net: -8400 });
});

test('cash flow ignores transfers between liquid accounts but counts card payments', () => {
  const accounts = [{ id: 'bank', type: 'bank' }, { id: 'cash', type: 'cash' }, { id: 'card', type: 'credit' }];
  const tx = [T('income', 1000, '2026-11-01'), T('transfer', 100, '2026-11-02', { account: 'bank', toAccount: 'cash' }),
    T('expense', 80, '2026-11-03', { account: 'card' }), T('transfer', 80, '2026-11-20', { account: 'bank', toAccount: 'card' })];
  assert.deepEqual(C.cashFlow(accounts, tx, '2026-11'), { inflow: 1000, outflow: 80, net: 920 });
});

test('recurring generation never duplicates occurrences', () => {
  const rule = { id: 'rent', type: 'expense', amount: 900, cat: 'home', freq: 'monthly', day: 31, next: '2026-01-31', mode: 'auto' };
  const existing = new Set();
  const run1 = C.generateRecurring([rule], '2026-04-15', id => existing.has(id));
  assert.deepEqual(run1.created.map(t => t.date), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.equal(run1.updatedRules[0].next, '2026-04-30');
  run1.created.forEach(t => existing.add(t.id));
  // Second device runs from the old rule state: same ids, nothing new.
  const run2 = C.generateRecurring([rule], '2026-04-15', id => existing.has(id));
  assert.equal(run2.created.length, 0);
  // Remind-only rules never auto-create.
  assert.equal(C.generateRecurring([{ ...rule, mode: 'remind' }], '2026-04-15', () => false).created.length, 0);
});

test('weekly and yearly recurrences, including leap day', () => {
  assert.equal(C.nextDate('2026-12-28', 'weekly'), '2027-01-04');
  assert.equal(C.nextDate('2024-02-29', 'yearly', 29), '2025-02-28');
  assert.equal(C.nextDate('2027-02-28', 'yearly', 29), '2028-02-29');
});

test('loan months remaining follows amortisation', () => {
  assert.equal(C.loanMonthsRemaining(12000, 0, 1000), 12);
  assert.equal(C.loanMonthsRemaining(10000, 12, 100), Infinity);
  assert.equal(C.loanMonthsRemaining(10000, 6, 193.33), 60);
});

test('card due date picks next occurrence, clamped to month length', () => {
  assert.equal(C.nextDueDate(15, '2026-11-10'), '2026-11-15');
  assert.equal(C.nextDueDate(15, '2026-11-16'), '2026-12-15');
  assert.equal(C.nextDueDate(31, '2026-02-01'), '2026-02-28');
});

test('savings goal progress and monthly amount needed', () => {
  const p = C.goalProgress({ target: 6000, deadline: '2027-05-31' }, 1500, '2026-12-01');
  assert.equal(p.pct, 25);
  assert.equal(p.remaining, 4500);
  assert.equal(p.monthsLeft, 6);
  assert.equal(p.perMonth, 750);
});

test('sync merge is last-write-wins and respects deletions', () => {
  const s = { tx: [{ id: 'a', amount: 1, updatedAt: 10 }], cats: [], accounts: [], recurring: [], presets: [], goals: [], tombstones: {}, budgets: { updatedAt: 5 }, prefs: { updatedAt: 0 } };
  assert.equal(C.applyRecord(s, { kind: 'tx', id: 'a', updatedAt: 9, data: { amount: 2 } }), false);
  assert.equal(C.applyRecord(s, { kind: 'tx', id: 'a', updatedAt: 11, data: { amount: 3 } }), true);
  assert.equal(s.tx[0].amount, 3);
  assert.equal(C.applyRecord(s, { kind: 'tx', id: 'a', updatedAt: 12, deleted: true }), true);
  assert.equal(s.tx.length, 0);
  // An older edit must not resurrect a deleted record.
  assert.equal(C.applyRecord(s, { kind: 'tx', id: 'a', updatedAt: 11, data: { amount: 3 } }), false);
  assert.equal(C.applyRecord(s, { kind: 'budgets', id: 'budgets', updatedAt: 6, data: { total: 99 } }), true);
  assert.equal(s.budgets.total, 99);
});

test('linked category: expense into Investments becomes a transfer to the investment account', () => {
  const cats = [{ id: 'invest', type: 'expense', linkType: 'investment' }, { id: 'food', type: 'expense' }, { id: 'pinned', type: 'expense', linkAccount: 'sav2' }];
  const accounts = [
    { id: 'main', type: 'bank', opening: 1000 }, { id: 'broker', type: 'investment', opening: 0 },
    { id: 'sav1', type: 'savings', opening: 0 }, { id: 'sav2', type: 'savings', opening: 0 },
  ];
  const inv = C.applyCategoryLink({ type: 'expense', amount: 250, cat: 'invest', account: 'main', date: '2026-03-04' }, cats, accounts);
  assert.equal(inv.type, 'transfer');
  assert.equal(inv.toAccount, 'broker');
  assert.equal(inv.cat, 'invest'); // keeps its category for display
  const food = { type: 'expense', amount: 9, cat: 'food', account: 'main', date: '2026-03-05' };
  assert.equal(C.applyCategoryLink(food, cats, accounts), food);
  // a specific account wins over the first of a type
  assert.equal(C.applyCategoryLink({ type: 'expense', amount: 5, cat: 'pinned', account: 'main' }, cats, accounts).toAccount, 'sav2');
  // income is never linked
  assert.equal(C.applyCategoryLink({ type: 'income', amount: 5, cat: 'invest', account: 'main' }, cats, accounts).type, 'income');

  const tx = [inv, food, { type: 'income', amount: 3000, cat: 'salary', account: 'main', date: '2026-03-01' }];
  const m = C.monthTotals(tx, '2026-03');
  assert.equal(m.expense, 9);              // investment is not spending
  assert.equal(m.savings, 2991);
  assert.equal(C.accountBalance(accounts[0], tx), 3741); // 1000 + 3000 − 250 − 9
  assert.equal(C.accountBalance(accounts[1], tx), 250);
  assert.equal(C.netWorth(accounts, tx).net, 3991); // investing does not change net worth
  assert.equal(C.savedInMonth(accounts, tx, '2026-03'), 250);
  assert.equal(C.savedInMonth(accounts, tx, '2026-04'), 0);
});

test('linked category without a matching account stays an expense', () => {
  const cats = [{ id: 'invest', type: 'expense', linkType: 'investment' }];
  const t = { type: 'expense', amount: 100, cat: 'invest', account: 'main' };
  assert.equal(C.applyCategoryLink(t, cats, [{ id: 'main', type: 'bank' }]), t);
  // archived accounts and the paying account itself are not targets
  assert.equal(C.applyCategoryLink(t, cats, [{ id: 'main', type: 'bank' }, { id: 'old', type: 'investment', archived: true }]), t);
  assert.equal(C.applyCategoryLink({ ...t, account: 'broker' }, cats, [{ id: 'broker', type: 'investment' }]).type, 'expense');
});
