// CSV parsing/writing and bank-statement helpers.

export function detectDelimiter(text) {
  const line = text.split(/\r?\n/).find(l => l.trim()) || '';
  const counts = [',', ';', '\t'].map(d => [d, line.split(d).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : ',';
}

export function parseCsv(text, delim = detectDelimiter(text)) {
  text = text.replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

const cell = v => /[",\n\r;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
export const toCsv = rows => '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n');

// Parses "1,234.56", "1.234,56", "-12", "(12.50)", "12.50-", "€ 9,99". decimal is '.' or ','.
export function parseAmount(str, decimal = '.') {
  let s = String(str ?? '').trim();
  if (!s) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  s = s.replace(/[^\d.,\-+]/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.startsWith('+')) s = s.slice(1);
  if (decimal === ',') s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return NaN;
  const n = parseFloat(s);
  return neg ? -n : n;
}

// fmt: 'YMD' | 'DMY' | 'MDY'. Returns 'YYYY-MM-DD' or null.
export function parseDateFmt(str, fmt) {
  const parts = String(str ?? '').trim().split(/[^\d]+/).filter(Boolean).slice(0, 3);
  if (parts.length < 3) return null;
  let y, m, d;
  if (fmt === 'YMD') [y, m, d] = parts;
  else if (fmt === 'DMY') [d, m, y] = parts;
  else [m, d, y] = parts;
  y = +y; m = +m; d = +d;
  if (y < 100) y += 2000;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function detectDateFormat(samples) {
  const vals = samples.filter(Boolean);
  for (const f of ['YMD', 'DMY', 'MDY']) if (vals.length && vals.every(v => parseDateFmt(v, f))) return f;
  return 'DMY';
}

export function detectDecimal(samples) {
  // "1.234,56" or "12,50" → comma decimal
  return samples.some(s => /,\d{1,2}\s*-?$/.test(String(s).trim())) && !samples.some(s => /\.\d{1,2}\s*-?$/.test(String(s).trim())) ? ',' : '.';
}

// Guesses which columns hold what, from header names.
export function guessColumns(header) {
  const h = header.map(x => x.trim().toLowerCase());
  const find = (...words) => h.findIndex(x => words.some(w => x.includes(w)));
  return {
    date: find('booking date', 'transaction date', 'date', 'dato', 'datum', 'fecha'),
    desc: find('description', 'text', 'narrative', 'payee', 'details', 'merchant', 'memo', 'tekst', 'beskrivelse', 'name', 'reference'),
    amount: find('amount', 'beløb', 'belob', 'betrag', 'importe', 'value'),
    debit: find('debit', 'withdrawal', 'paid out', 'money out'),
    credit: find('credit', 'deposit', 'paid in', 'money in'),
  };
}
