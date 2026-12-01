import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSheet, evaluateFormula, evaluateSheet } from '../tools/sheet-calc/evaluate.mjs';

const E = (code) => ({ error: code });
const f = (formula) => ({ formula });
const check = (cases, values) => {
  for (const [source, expected] of cases) assert.deepEqual(evaluateFormula(source, values), expected, source);
};

test('operators follow the documented precedence and associativity', () => {
  check([
    ['1+2*3', 7],
    ['2^3^2', 64], // (2^3)^2
    ['-2^2', 4], // (-2)^2
    ['0-2^2', -4],
    ['-(2^2)', -4],
    ['1+-2^2', 5], // 1 + (-2)^2
    ['2^-1', 0.5],
    ['10-4-3', 3],
    ['12/2/3', 2],
    ['50%*4', 2],
    ['-50%', -0.5],
    ['200%%', 0.02],
    ['(1+2)*3', 9],
    ['0^0', 1],
  ]);
  assert.ok(Object.is(evaluateFormula('-0'), 0));
  assert.ok(Object.is(evaluateFormula('0*-1'), 0));
});

test('concatenation and comparison rules', () => {
  check([
    ['1&2+3', '15'], // & is looser than +
    ['"a"&TRUE&-1.50', 'aTRUE-1.5'],
    ['0.1+0.2&""', '0.3'], // 0.30000000000000004 shown with 15 significant digits
    ['1+1=2', true],
    ['"abc"="ABC"', true],
    ['"1"=1', false], // number vs text: different types are never equal
    ['"b">"A"', true],
    ['"_"<"a"', false], // upper-cased: '_' (0x5F) sorts after 'A' (0x41)
    ['TRUE>99', true], // booleans sort above numbers
    ['"z"<1', false], // text sorts above numbers
    ['1<2<3', false], // (1<2) is TRUE, and TRUE<3 is FALSE
    ['FALSE<TRUE', true],
    ['2<>2.0', false],
    ['"a"&1=1&"a"', false], // "a1" = "1a"
  ]);
});

test('operators coerce operands; blanks act as 0, "" or FALSE', () => {
  check([
    ['"3"+4', 7],
    ['" 2 "*TRUE', 2],
    ['"1e2"/4', 25],
    ['+"5"', 5],
    ['"50"%', 0.5],
    ['-"x"', E('#VALUE!')],
    ['"abc"+1', E('#VALUE!')],
    ['""+1', E('#VALUE!')],
    ['B9+1', 1],
    ['B9&"x"', 'x'],
    ['B9=0', true],
    ['B9=""', true],
    ['B9=FALSE', true],
    ['B9=B8', true],
    ['B9', 0], // a blank result is 0
  ]);
});

test('error values and leftmost-first propagation', () => {
  check([
    ['1/0', E('#DIV/0!')],
    ['0^-1', E('#DIV/0!')],
    ['(-8)^(1/3)', E('#VALUE!')], // NaN
    ['10^400', E('#VALUE!')], // overflow
    ['NOPE(1)', E('#NAME?')],
    ['nope', E('#NAME?')],
    ['A10000+1', E('#REF!')],
    ['SUM(A1:A10000)', E('#REF!')],
    ['1+*2', E('#PARSE!')],
    ['1/0+"abc"', E('#DIV/0!')],
    ['"abc"+1/0', E('#VALUE!')],
    ['NOPE()&1/0', E('#NAME?')],
    ['1/0>NOPE()', E('#DIV/0!')],
    ['IFERROR(1/0, "caught")', 'caught'],
    ['IFERROR(NOPE(), A10000)', E('#REF!')],
    ['IF(TRUE, 1, 1/0)', 1],
  ]);
});

test('references as function arguments follow reference rules; ranges elsewhere are #VALUE!', () => {
  const values = { A1: '3', A2: 4, A3: true, B1: 'x', B2: E('#DIV/0!') };
  check([
    ['SUM(A1:A3)', 4], // '3' and TRUE in references are ignored
    ['SUM(A1)', 0], // a single reference argument follows the same rule
    ['SUM(A1+0)', 3], // an expression is a direct argument
    ['SUM(A1, A2, 5)', 9],
    ['COUNT(A1:B2)', 1], // only A2 is a number
    ['COUNTA(A1:B3)', 5], // B3 is blank
    ['LEN(A1:A1)', 1], // a one-cell range fills a scalar parameter
    ['LEN(A1:A2)', E('#VALUE!')],
    ['A1:A2', E('#VALUE!')],
    ['A1:A2+1', E('#VALUE!')],
    ['CONCAT(A1:B1, C1)', '3x'],
    ['SUM(A2:B2)', E('#DIV/0!')],
    ['IFERROR(SUM(A2:B2), -1)', -1],
    ['AND(A3, A2)', true],
    ['ABS(A1)', 3], // a scalar parameter coerces referenced text
    ['A1*2', 6],
  ], values);
});

test('evaluateSheet computes every defined cell; blank formula results become 0', () => {
  const cells = {
    A1: 10, A2: 2.5, A3: f('SUM(A1:A2)*2'),
    B1: 'Total', B2: true, B3: f('B1&": "&A3'),
    C1: f('C9'), C2: f('IF(B2, C9, 1)'), C3: f('LEN(C9)'),
    // 25/3 = 8.333...; *100 = 833.333... -> 833 -> 8.33
    D1: f('ROUND(A3/3, 2)'),
  };
  assert.deepEqual(evaluateSheet(cells), {
    A1: 10, A2: 2.5, A3: 25, B1: 'Total', B2: true, B3: 'Total: 25', C1: 0, C2: 0, C3: 0, D1: 8.33,
  });
});

test('unparsable formulas are #PARSE!, propagate, and are reported by analyzeSheet', () => {
  const cells = { A1: f('1+*2'), A2: f('A1*2'), A3: f('IFERROR(A1, "fixed")'), B1: f('') };
  const analysis = analyzeSheet(cells);
  assert.deepEqual(analysis.values, { A1: E('#PARSE!'), A2: E('#PARSE!'), A3: 'fixed', B1: E('#PARSE!') });
  assert.deepEqual(analysis.parseErrors, {
    A1: { column: 3, message: "unexpected '*'" },
    B1: { column: 1, message: 'unexpected end of formula' },
  });
  assert.deepEqual(analysis.cycles, []);
  assert.deepEqual(analysis.graph.precedents, { A1: [], A2: ['A1'], A3: ['A1'], B1: [] });
});

test('cycle members are #CYCLE!; dependents propagate it and IFERROR outside the cycle catches it', () => {
  const cells = {
    A1: f('B1+1'), B1: f('A1+1'), // two-cell cycle
    C1: f('IFERROR(C1, 0)'), // a member: IFERROR inside the cycle does not help
    A2: f('A1*2'), // dependent: the error propagates
    B2: f('IFERROR(A2, "safe")'), // dependent: caught
    C2: f('IF(FALSE, C2, 7)'), // static self reference, even though the branch is never taken
    A3: f('5'),
    B3: f('COUNTA(A1:C2)'), // counts the six non-blank values, errors included
  };
  const analysis = analyzeSheet(cells);
  assert.deepEqual(analysis.values, {
    A1: E('#CYCLE!'), B1: E('#CYCLE!'), C1: E('#CYCLE!'), A2: E('#CYCLE!'), B2: 'safe', C2: E('#CYCLE!'),
    A3: 5, B3: 6,
  });
  assert.deepEqual(analysis.cycles, [['A1', 'B1'], ['C1'], ['C2']]);
});

test('the leftmost error wins across operators and functions in a sheet', () => {
  const cells = {
    A1: f('NOPE()'), A2: f('1/0'),
    A3: f('SUM(A1:A2)'), // A1 comes first in row-major order
    B1: f('A2+A1'), B2: f('A1&A2'), B3: f('IF(A2, 1, 2)'), C1: f('MAX(A2, A1)'), C2: f('COUNT(A1:A2, 1)'),
  };
  assert.deepEqual(evaluateSheet(cells), {
    A1: E('#NAME?'), A2: E('#DIV/0!'), A3: E('#NAME?'), B1: E('#DIV/0!'), B2: E('#NAME?'), B3: E('#DIV/0!'),
    C1: E('#DIV/0!'), C2: 1,
  });
});

test('results do not depend on the order cells are listed', () => {
  // A200 = 1 and A(i) = A(i+1) + 1, listed bottom-up, so A(i) = 201 - i; B1 sums 1..200.
  const cells = { A200: 1 };
  for (let row = 199; row >= 1; row -= 1) cells[`A${row}`] = f(`A${row + 1}+1`);
  cells.B1 = f('SUM(A1:A200)');
  const values = evaluateSheet(cells);
  assert.equal(values.A1, 200);
  assert.equal(values.A100, 101);
  assert.equal(values.B1, 20100);
});
