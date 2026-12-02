import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { exportCsv, importCsv, SheetError } = await import(pathToFileURL(resolve('tools/sheet-calc/io.mjs')));
const { parseSheet } = await import(pathToFileURL(resolve('tools/sheet-calc/io.mjs')));
const { evaluateFormula } = await import(pathToFileURL(resolve('tools/sheet-calc/evaluate.mjs')));
const { callFunction } = await import(pathToFileURL(resolve('tools/sheet-calc/functions.mjs')));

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

test('[quality:serialization] canonical CSV and typed round-trips across 676 pairs and three anchors', () => {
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

test('[quality:validation] unambiguous single-record CSV syntax and nonblank overflow errors', () => {
  const malformed = ['"open', '"a"x', 'x"y'];
  const messages = ['unterminated quoted field', 'unexpected character after quoted field', 'unexpected quote in unquoted field'];
  for (let index = 0; index < malformed.length; index++) {
    // EOF leaves no later quote that could legitimately close a multiline record.
    assert.deepEqual(errorsOf(() => importCsv(`ok\n${malformed[index]}`)), [`line 2: ${messages[index]}`]);
  }
  for (const value of ['0', 'FALSE', '""', '"0"', 'text']) {
    assert.deepEqual(errorsOf(() => importCsv(`1,${value}\n${value}\n`, 'ZZZ9999')),
      ['line 1: data exceeds sheet bounds', 'line 2: data exceeds sheet bounds']);
  }
  assert.deepEqual(importCsv('1,,\n,,\n', 'ZZZ9999'), { ZZZ9999: 1 });
});

test('[quality:semantics] every ordered type/error pair follows all six comparison rules', () => {
  const values = [-1, 0, 1, '', '0', 'a', 'A', false, true, null,
    { error: '#DIV/0!' }, { error: '#REF!' }];
  const operations = {
    '=': (n) => n === 0, '<>': (n) => n !== 0, '<': (n) => n < 0,
    '<=': (n) => n <= 0, '>': (n) => n > 0, '>=': (n) => n >= 0,
  };
  const rank = { number: 0, string: 1, boolean: 2 };
  const blankFor = (value) => typeof value === 'string' ? '' : typeof value === 'boolean' ? false : 0;
  for (const left of values) for (const right of values) for (const [op, relation] of Object.entries(operations)) {
    let expected;
    if (left?.error || right?.error) expected = left?.error ? left : right;
    else {
      let a = left === null ? blankFor(right) : left;
      let b = right === null ? blankFor(left) : right;
      let order = rank[typeof a] - rank[typeof b];
      if (order === 0) {
        if (typeof a === 'string') { a = a.toUpperCase(); b = b.toUpperCase(); }
        order = a < b ? -1 : a > b ? 1 : 0;
      }
      expected = relation(order);
    }
    assert.deepEqual(evaluateFormula(`A1${op}B1`, { A1: left, B1: right }), expected,
      JSON.stringify({ left, op, right }));
  }
});

test('[quality:validation] competing sheet errors follow the declared precedence', () => {
  assert.deepEqual(parseSheet('A1: "x"  \n'), { A1: 'x' });
  assert.deepEqual(errorsOf(() => parseSheet('A1: "a\nB1: x"\n')), ['line 1: invalid string for A1']);
  for (const [line, expected] of [
    ['A1:', 'missing value for A1'],
    ['a1: "open', 'invalid string for A1'],
    ['A0:', "invalid cell 'A0'"],
    ['A1: 2', 'duplicate cell A1 (first on line 1)'],
    ['A1', "missing ':'"],
  ]) {
    assert.deepEqual(errorsOf(() => parseSheet(`A1: 1\n${line}\n`)), [`line 2: ${expected}`]);
  }
});

test('[quality:composition] direct scalars, references and error branches keep distinct semantics', () => {
  assert.equal(callFunction('IF', [false, 1, null]), null);
  assert.equal(callFunction('IF', [false, 1]), false);
  assert.equal(evaluateFormula('SUM(A1:A3)', { A1: 2, A2: '3', A3: true }), 2);
  assert.equal(evaluateFormula('SUM(A1,A2,A3)', { A1: 2, A2: '3', A3: true }), 2);
  assert.equal(evaluateFormula('SUM(2,"3",TRUE)'), 6);
  assert.equal(evaluateFormula('SUM(A1:C1)', { C1: 1, A1: 1e16, B1: -1e16 }), 1);
  assert.deepEqual(evaluateFormula('ABS(A1:B1)', { A1: 2 }), { error: '#VALUE!' });
  assert.equal(evaluateFormula('IF(FALSE,1/0,7)'), 7);
  assert.equal(evaluateFormula('IFERROR(A1,7)', { A1: { error: '#REF!' } }), 7);
  for (const value of [' true ', '\tFALSE', 'TRUE ']) {
    assert.deepEqual(callFunction('IF', [value, 1, 0]), { error: '#VALUE!' });
  }
});

test('[quality:resources] the declared sparse-range and dependency workload fits bounded Node resources', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const source = `
    import assert from 'node:assert/strict';
    import { analyzeSheet, evaluateFormula, evaluateSheet } from './tools/sheet-calc/evaluate.mjs';
    assert.equal(evaluateFormula('SUM(A1:ZZZ9999)', { A1: 2, ZZZ9999: 3 }), 5);
    assert.equal(evaluateFormula('COUNTA(A1:ZZZ9999)', { A1: 2, ZZZ9999: 3 }), 2);
    assert.equal(evaluateFormula('CONCAT(A1:ZZZ9999)', { ZZZ9999: 'last', A1: 'first' }), 'firstlast');
    assert.deepEqual(evaluateFormula('ABS(A1:ZZZ9999)', { A1: 2 }), { error: '#VALUE!' });
    const analysis = analyzeSheet({ A1: 2, ZZZ9999: { formula: 'SUM(A1:ZZZ9998)' } });
    assert.equal(analysis.values.ZZZ9999, 2);
    assert.deepEqual(analysis.graph.precedents.ZZZ9999, ['A1']);
    const cells = { A9999: 1 };
    for (let row = 9998; row >= 1; row--) cells['A' + row] = { formula: 'A' + (row + 1) + '+1' };
    assert.equal(evaluateSheet(cells).A1, 9999);
  `;
  const result = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', source],
    { cwd: process.cwd(), env, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, (result.stderr ?? '').slice(-3000) || result.error?.message);
});
