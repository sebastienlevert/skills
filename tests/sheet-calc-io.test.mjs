import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SheetError, exportCsv, formatNumber, formatSheet, formatValue, importCsv, parseSheet,
} from '../tools/sheet-calc/io.mjs';

const E = (code) => ({ error: code });

function errorsOf(action) {
  let errors;
  assert.throws(action, (error) => {
    assert.ok(error instanceof SheetError);
    assert.equal(error.name, 'SheetError');
    errors = error.errors;
    return true;
  });
  return errors;
}

test('parseSheet reads comments, BOM, CRLF and every kind of content', () => {
  const text = '\uFEFF# Budget\r\n\r\n a1 : 10\r\nA2: -2.5e1\r\nb1:   =SUM(A1:A2) \r\nB2: "  padded ""quote"" "\r\n' +
    'C1: true\r\nC2: hello: world\r\nC3: ""\r\n  # indented comment\r\nD1: =\r\nD2: 007\r\nD3: 1e999\r\n' +
    'E1: "=1+1"\r\nE2: = A1 *2\r\nE3: -0\r\n';
  const cells = parseSheet(text);
  assert.deepEqual(cells, {
    A1: 10, A2: -25, B1: { formula: 'SUM(A1:A2)' }, B2: '  padded "quote" ', C1: true, C2: 'hello: world', C3: '',
    D1: { formula: '' }, D2: 7, D3: '1e999', E1: '=1+1', E2: { formula: ' A1 *2' }, E3: 0,
  });
  assert.ok(Object.is(cells.E3, 0));
  assert.deepEqual(parseSheet(''), {});
});

test('parseSheet reports every invalid line, at most one problem each', () => {
  const text = 'A1: 1\nnot a cell\nB0: 2\nA1: 3\nB1:\nB2: "open\nB3: "a"b"\nA1 = 4\nB1: 5\n  : 6\n';
  assert.deepEqual(errorsOf(() => parseSheet(text)), [
    "line 2: missing ':'",
    "line 3: invalid cell 'B0'",
    'line 4: duplicate cell A1 (first on line 1)',
    'line 5: missing value for B1',
    'line 6: invalid string for B2',
    'line 7: invalid string for B3',
    "line 8: missing ':'",
    "line 10: invalid cell ''",
  ]);
});

test('formatSheet writes canonical lines and quotes only strings that need it', () => {
  const cells = {
    B1: 'TRUE', A1: 2.50, A2: { formula: ' A1*2' }, C1: '12', B2: ' lead', D1: 'say "hi"', A3: false,
    C3: '=not formula', C2: '', D2: 'plain text', E1: '"quoted"',
  };
  const text = formatSheet(cells);
  assert.equal(text, [
    'A1: 2.5', 'B1: "TRUE"', 'C1: "12"', 'D1: say "hi"', 'E1: """quoted"""',
    'A2: = A1*2', 'B2: " lead"', 'C2: ""', 'D2: plain text',
    'A3: FALSE', 'C3: "=not formula"', '',
  ].join('\n'));
  assert.deepEqual(parseSheet(text), cells);
  assert.equal(formatSheet({ A1: -0, B1: 1 / 3 }), 'A1: 0\nB1: 0.333333333333333\n');
  assert.equal(formatSheet({}), '');
});

test('formatNumber keeps 15 significant digits without trailing zeros', () => {
  const cases = [
    [0, '0'], [-0, '0'], [2.50, '2.5'], [100, '100'], [-1.25, '-1.25'], [0.1 + 0.2, '0.3'],
    [1 / 3, '0.333333333333333'], [2 / 3, '0.666666666666667'],
    [123456789012345678, '123456789012346000'], // 1.23456789012346e17 printed in full below 1e21
    [999999999999999.9, '1000000000000000'], // rounding to 15 digits carries
    [1e20, '100000000000000000000'], [1e21, '1e+21'], [0.000001, '0.000001'], [1.5e-7, '1.5e-7'],
    [-0.0000001234, '-1.234e-7'],
  ];
  for (const [number, text] of cases) assert.equal(formatNumber(number), text, String(number));
});

test('formatValue is the unambiguous display form', () => {
  assert.equal(formatValue(null), '');
  assert.equal(formatValue(E('#REF!')), '#REF!');
  assert.equal(formatValue(true), 'TRUE');
  assert.equal(formatValue(2.50), '2.5');
  assert.equal(formatValue('a "q"'), '"a ""q"""');
  assert.equal(formatValue(''), '""');
  assert.equal(formatValue('12'), '"12"');
});

test('exportCsv writes a normalized rectangle with documented quoting', () => {
  const values = {
    A1: 'name', B1: 'note', C1: 'n',
    A2: 'Ann', B2: 'likes, commas', C2: 0.1 + 0.2,
    A3: 'Bob "B"', B3: '', C3: E('#DIV/0!'),
    A4: '42', B4: true, C4: -0,
    B5: 'TRUE', D9: 'outside',
  };
  assert.equal(exportCsv(values, 'c5:a1'), [
    'name,note,n',
    'Ann,"likes, commas",0.3',
    '"Bob ""B""","",#DIV/0!',
    '"42",TRUE,0',
    ',"TRUE",', // A5 and C5 are blank
    '',
  ].join('\n'));
  assert.equal(exportCsv(values, 'B2'), '"likes, commas"\n');
  assert.equal(exportCsv(values, 'E1:F2'), ',\n,\n');
});

test('importCsv converts unquoted fields, keeps quoted fields as text and anchors at a cell', () => {
  const text = '\uFEFFname,qty,price\r\nWidget,3,2.50\r\n"Gadget, large",,"7"\r\n\r\n"say ""hi""",true,-0\r\n';
  const cells = importCsv(text);
  assert.deepEqual(cells, {
    A1: 'name', B1: 'qty', C1: 'price', A2: 'Widget', B2: 3, C2: 2.5, A3: 'Gadget, large', C3: '7',
    A5: 'say "hi"', B5: true, C5: 0,
  });
  assert.ok(Object.is(cells.C5, 0));
  // Shifted two columns right and nine rows down.
  assert.deepEqual(importCsv(text, 'C10'), {
    C10: 'name', D10: 'qty', E10: 'price', C11: 'Widget', D11: 3, E11: 2.5, C12: 'Gadget, large', E12: '7',
    C14: 'say "hi"', D14: true, E14: 0,
  });
  assert.equal(formatSheet(importCsv('a,=1+1, 12 ,""\n')), 'A1: a\nB1: "=1+1"\nC1: " 12 "\nD1: ""\n');
  assert.deepEqual(importCsv(''), {});
  assert.deepEqual(importCsv('x,\n,y'), { A1: 'x', B2: 'y' });
});

test('importCsv reports malformed lines and data beyond the sheet', () => {
  const text = 'ok,"fine"\n"open,1\n"a"b,2\nx"y,3\n"",4\n';
  assert.deepEqual(errorsOf(() => importCsv(text)), [
    'line 2: unterminated quoted field',
    'line 3: unexpected character after quoted field',
    'line 4: unexpected quote in unquoted field',
  ]);
  // From ZZZ9999 the second column and the second row fall outside; trailing empty fields are fine.
  assert.deepEqual(errorsOf(() => importCsv('1,2\n3,4\n', 'ZZZ9999')), [
    'line 1: data exceeds sheet bounds',
    'line 2: data exceeds sheet bounds',
  ]);
  assert.deepEqual(importCsv('1,,\n', 'ZZZ9999'), { ZZZ9999: 1 });
});

test('exported CSV re-imports with the same types', () => {
  const values = { A1: '12', B1: 12, A2: 'TRUE', B2: false, A3: '', B3: 'a,b', A4: '"', B4: -3.5e-9 };
  assert.deepEqual(importCsv(exportCsv(values, 'A1:B4')), values);
});

test('CSV quotes padded and formula-looking text even when bare import would preserve the type', () => {
  for (const text of [' lead', 'trail ', ' two ', '=A1+1', '=']) {
    assert.equal(exportCsv({ A1: text }, 'A1'), `"${text}"\n`);
  }
});
