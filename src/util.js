// Small shared helpers. Dates are local calendar dates as 'YYYY-MM-DD' strings; months as 'YYYY-MM'.

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const pad = n => String(n).padStart(2, '0');
export const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const todayIso = () => iso(new Date());
export const monthOf = dateStr => dateStr.slice(0, 7);
export const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export const daysIn = (y, m0) => new Date(y, m0 + 1, 0).getDate();
export const addMonths = (mk, n) => {
  const [y, m] = mk.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + n, 1));
};
export const monthDiff = (fromMk, toMk) => {
  const [y1, m1] = fromMk.split('-').map(Number), [y2, m2] = toMk.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
};
export const addDays = (dateStr, n) => { const d = parseDate(dateStr); d.setDate(d.getDate() + n); return iso(d); };
export const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
