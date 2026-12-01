import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv, parseAmount, parseDateFmt, detectDateFormat, detectDelimiter, guessColumns, detectDecimal } from '../src/csv.js';
import { buildXlsx } from '../src/xlsx.js';

test('CSV round trip keeps commas, quotes and newlines', () => {
  const rows = [['Date', 'Note'], ['2026-11-01', 'Vet, "check-up"\nsecond line']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test('semicolon-delimited bank exports are detected', () => {
  const text = 'Dato;Tekst;Beløb\n01.11.2026;Netto;-123,45\n';
  assert.equal(detectDelimiter(text), ';');
  const rows = parseCsv(text);
  assert.deepEqual(rows[1], ['01.11.2026', 'Netto', '-123,45']);
  const g = guessColumns(rows[0]);
  assert.deepEqual([g.date, g.desc, g.amount], [0, 1, 2]);
  assert.equal(detectDecimal(['-123,45', '1.000,00']), ',');
});

test('amount parsing handles locales and negative notations', () => {
  assert.equal(parseAmount('1,234.56'), 1234.56);
  assert.equal(parseAmount('1.234,56', ','), 1234.56);
  assert.equal(parseAmount('(12.50)'), -12.5);
  assert.equal(parseAmount('12.50-'), -12.5);
  assert.equal(parseAmount('€ -9,99', ','), -9.99);
  assert.ok(Number.isNaN(parseAmount('abc')));
});

test('date parsing validates real calendar dates', () => {
  assert.equal(parseDateFmt('31/12/2026', 'DMY'), '2026-12-31');
  assert.equal(parseDateFmt('12/31/26', 'MDY'), '2026-12-31');
  assert.equal(parseDateFmt('2026-02-30', 'YMD'), null);
  assert.equal(detectDateFormat(['13/01/2026', '01/02/2026']), 'DMY');
  assert.equal(detectDateFormat(['01/13/2026']), 'MDY');
});

test('xlsx writer produces a valid zip container', () => {
  const bytes = buildXlsx([{ name: 'Tx', rows: [['Date', 'Amount'], ['2026-11-01', 12.5]] }]);
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
  assert.equal(new DataView(bytes.buffer).getUint32(bytes.length - 22, true), 0x06054b50);
});
