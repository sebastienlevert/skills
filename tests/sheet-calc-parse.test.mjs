import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FormulaError, columnName, columnNumber, compareAddresses, formatAddress, parseAddress, parseFormula, parseRange,
  rangeCells,
} from '../tools/sheet-calc/parse.mjs';

const num = (value) => ({ type: 'number', value });
const str = (value) => ({ type: 'string', value });
const ref = (address) => ({ type: 'ref', ref: address });
const bin = (op, left, right) => ({ type: 'binary', op, left, right });
const neg = (operand) => ({ type: 'unary', op: '-', operand });
const pct = (operand) => ({ type: 'percent', operand });
const call = (name, ...args) => ({ type: 'call', name, args });
const REF = { type: 'error', error: '#REF!' };

function assertParseError(source, column, message) {
  assert.throws(() => parseFormula(source), (error) => {
    assert.ok(error instanceof FormulaError, source);
    assert.equal(error.name, 'FormulaError', source);
    assert.equal(error.column, column, source);
    assert.equal(error.message, message, source);
    return true;
  });
}

test('literals: number forms, escaped strings, booleans and references', () => {
  assert.deepEqual(parseFormula('12.5e-1'), num(1.25));
  assert.deepEqual(parseFormula('.5'), num(0.5));
  assert.deepEqual(parseFormula('7.'), num(7));
  assert.deepEqual(parseFormula('3E2'), num(300));
  assert.deepEqual(parseFormula('"say ""hi"""'), str('say "hi"'));
  assert.deepEqual(parseFormula('""'), str(''));
  assert.deepEqual(parseFormula('true'), { type: 'boolean', value: true });
  assert.deepEqual(parseFormula(' FaLsE\t'), { type: 'boolean', value: false });
  assert.deepEqual(parseFormula('$b$12'), ref('B12'));
  assert.deepEqual(parseFormula('zz9999'), ref('ZZ9999'));
  assert.deepEqual(parseFormula('A$3'), ref('A3'));
});

test('binary precedence runs comparison < & < +- < */ < ^', () => {
  // 1+(2*(3^2))
  assert.deepEqual(parseFormula('1+2*3^2'), bin('+', num(1), bin('*', num(2), bin('^', num(3), num(2)))));
  // (1 & (2+3)) = 6: comparison is loosest, & is looser than +.
  assert.deepEqual(parseFormula('1&2+3=6'), bin('=', bin('&', num(1), bin('+', num(2), num(3))), num(6)));
  assert.deepEqual(parseFormula('A1<>B1&"x"'), bin('<>', ref('A1'), bin('&', ref('B1'), str('x'))));
  assert.deepEqual(parseFormula('(1+2)*3'), bin('*', bin('+', num(1), num(2)), num(3)));
  assert.deepEqual(parseFormula('1 <= 2'), bin('<=', num(1), num(2)));
});

test('every binary operator is left-associative, including ^', () => {
  assert.deepEqual(parseFormula('2^3^2'), bin('^', bin('^', num(2), num(3)), num(2)));
  assert.deepEqual(parseFormula('8-4-2'), bin('-', bin('-', num(8), num(4)), num(2)));
  assert.deepEqual(parseFormula('8/4*2'), bin('*', bin('/', num(8), num(4)), num(2)));
  assert.deepEqual(parseFormula('1<2<3'), bin('<', bin('<', num(1), num(2)), num(3)));
  assert.deepEqual(parseFormula('"a"&"b"&"c"'), bin('&', bin('&', str('a'), str('b')), str('c')));
});

test('unary minus binds tighter than ^ and postfix % tighter than unary minus', () => {
  assert.deepEqual(parseFormula('-2^2'), bin('^', neg(num(2)), num(2)));
  assert.deepEqual(parseFormula('2^-1'), bin('^', num(2), neg(num(1))));
  assert.deepEqual(parseFormula('1+-2^2'), bin('+', num(1), bin('^', neg(num(2)), num(2))));
  assert.deepEqual(parseFormula('-50%'), neg(pct(num(50))));
  assert.deepEqual(parseFormula('5%%'), pct(pct(num(5))));
  assert.deepEqual(parseFormula('2^50%'), bin('^', num(2), pct(num(50))));
  assert.deepEqual(parseFormula('--A1'), neg(neg(ref('A1'))));
  assert.deepEqual(parseFormula('+1'), { type: 'unary', op: '+', operand: num(1) });
  assert.deepEqual(parseFormula('1--1'), bin('-', num(1), neg(num(1))));
});

test('calls, ranges, names and out-of-bounds references', () => {
  // Ranges normalize to top-left:bottom-right whatever corners are written.
  assert.deepEqual(parseFormula('sum(B3:a1, $C$2:C2)'),
    call('SUM', { type: 'range', from: 'A1', to: 'B3' }, { type: 'range', from: 'C2', to: 'C2' }));
  assert.deepEqual(parseFormula('B1:A3'), { type: 'range', from: 'A1', to: 'B3' });
  assert.deepEqual(parseFormula('If(a1>0, "pos")'), call('IF', bin('>', ref('A1'), num(0)), str('pos')));
  assert.deepEqual(parseFormula('NOW()'), call('NOW'));
  assert.deepEqual(parseFormula('ABS(-(1))'), call('ABS', neg(num(1))));
  assert.deepEqual(parseFormula('foo'), { type: 'name', name: 'FOO' });
  assert.deepEqual(parseFormula('A1B'), { type: 'name', name: 'A1B' });
  // A word followed directly by '(' is always a function name, even if it looks like a cell.
  assert.deepEqual(parseFormula('B2(1)'), call('B2', num(1)));
  for (const source of ['A10000', 'ZZZZ1', 'A0', 'a01', '$A$10000', 'A1:A10000', 'AAAA1:B2']) {
    assert.deepEqual(parseFormula(source), REF, source);
  }
});

test('parse errors carry the exact message and 1-based column of the first problem', () => {
  assertParseError('1+*2', 3, "unexpected '*'");
  assertParseError('1+*2 @', 3, "unexpected '*'");
  assertParseError('"abc', 1, 'unterminated string');
  assertParseError('1 + "a', 5, 'unterminated string');
  assertParseError('(1+2', 5, 'unexpected end of formula');
  assertParseError('', 1, 'unexpected end of formula');
  assertParseError('1+ ', 4, 'unexpected end of formula');
  assertParseError('SUM(1,)', 7, "unexpected ')'");
  assertParseError('SUM(1,,2)', 7, "unexpected ','");
  assertParseError('1 @ 2', 3, "unexpected character '@'");
  assertParseError('A1:5', 4, "unexpected '5'");
  assertParseError('A1:B2:C3', 6, "unexpected ':'");
  assertParseError('1 2', 3, "unexpected '2'");
  assertParseError('SUM (1)', 5, "unexpected '('");
  assertParseError('=1', 1, "unexpected '='");
  assertParseError('1 "x"', 3, "unexpected '\"x\"'");
  // '1e' is the number 1 followed by the word e.
  assertParseError('2+1e', 4, "unexpected 'e'");
  assertParseError('2*1e999', 3, "invalid number '1e999'");
  assertParseError('1.5.2', 4, "unexpected '.2'");
});

test('addresses parse, format and sort row-major', () => {
  assert.deepEqual(parseAddress('A1'), { col: 1, row: 1 });
  assert.deepEqual(parseAddress('zz10'), { col: 702, row: 10 }); // 26*26 + 26
  assert.deepEqual(parseAddress('AAA1'), { col: 703, row: 1 });
  assert.deepEqual(parseAddress('ZZZ9999'), { col: 18278, row: 9999 }); // 26^3 + 26^2 + 26
  for (const text of ['A0', 'A01', 'A10000', 'AAAA1', '$A1', '1A', '', 'A1:B2', ' A1']) {
    assert.equal(parseAddress(text), null, JSON.stringify(text));
  }
  assert.equal(formatAddress(28, 5), 'AB5');
  assert.equal(formatAddress(52, 1), 'AZ1');
  assert.equal(formatAddress(703, 1), 'AAA1');
  assert.equal(formatAddress(18278, 9999), 'ZZZ9999');
  assert.equal(columnNumber('ab'), 28);
  assert.equal(columnName(26), 'Z');
  assert.deepEqual(['C10', 'B1', 'A2', 'AA1', 'C9', 'A1'].sort(compareAddresses), ['A1', 'B1', 'AA1', 'A2', 'C9', 'C10']);
});

test('ranges normalize corners and expand row-major', () => {
  assert.deepEqual(parseRange('c3:a1'), { from: 'A1', to: 'C3' });
  assert.deepEqual(parseRange('B1:A2'), { from: 'A1', to: 'B2' });
  assert.deepEqual(parseRange('b2'), { from: 'B2', to: 'B2' });
  for (const text of ['A1:', ':B2', 'A1:B2:C3', 'A0:B1', '$A$1:B2']) assert.equal(parseRange(text), null, text);
  assert.deepEqual(rangeCells('A1', 'B2'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(rangeCells('C2', 'B1'), ['B1', 'C1', 'B2', 'C2']);
});
