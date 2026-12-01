import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { exportCsv, importCsv, SheetError } = await import(pathToFileURL(resolve('tools/sheet-calc/io.mjs')));

function errorsOf(action) {
  let errors;
  assert.throws(action, (error) => {
    assert.ok(error instanceof SheetError);
    errors = error.errors;
    return true;
  });
  return errors;
}

function csvField(value) {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value);
  return value === '' || value !== value.trim() || /^[="]/.test(value) || /[",\r\n]/.test(value) ||
    numeric || /^(true|false)$/i.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

test('CSV canonically quotes and round-trips all 676 ordered pairs of single-line typed cells at three anchors', () => {
  const values = [null, '', 'text', '0', '007', 'TRUE', 'false', '1e3', '=A1+1', ' leading',
    'trailing ', ',', '"', 'a,"b"', 'a:b', '# heading', 0, -0, 1, -3, 0.125, 1000, true, false,
    'a,,b', '""'];
  for (const [anchor, a, b] of [['A1', 'A1', 'B1'], ['Z9', 'Z9', 'AA9'], ['ZZY9999', 'ZZY9999', 'ZZZ9999']]) {
    for (const left of values) for (const right of values) {
      const sheet = { [a]: left, [b]: right };
      const expected = Object.fromEntries(Object.entries(sheet).filter(([, value]) => value !== null)
        .map(([key, value]) => [key, Object.is(value, -0) ? 0 : value]));
      const csv = exportCsv(sheet, `${b}:${a}`);
      assert.equal(csv, `${csvField(left)},${csvField(right)}\n`, 'written quoting contract');
      assert.deepEqual(importCsv(csv, anchor), expected,
        JSON.stringify({ anchor, left, right }));
    }
  }
});

test('CSV rejects malformed syntax and every nonblank overflow without losing line diagnostics', () => {
  const malformed = ['"open', '"a"x', 'x"y'];
  const messages = ['unterminated quoted field', 'unexpected character after quoted field', 'unexpected quote in unquoted field'];
  for (let first = 0; first < 3; first++) for (let second = 0; second < 3; second++) {
    assert.deepEqual(errorsOf(() => importCsv(`ok\n${malformed[first]}\n${malformed[second]}\n`)),
      [`line 2: ${messages[first]}`, `line 3: ${messages[second]}`]);
  }
  for (const value of ['0', 'FALSE', '""', '"0"', 'text']) {
    assert.deepEqual(errorsOf(() => importCsv(`1,${value}\n${value}\n`, 'ZZZ9999')),
      ['line 1: data exceeds sheet bounds', 'line 2: data exceeds sheet bounds']);
  }
  assert.deepEqual(importCsv('1,,\n,,\n', 'ZZZ9999'), { ZZZ9999: 1 });
});
