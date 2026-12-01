import assert from 'node:assert/strict';
import test from 'node:test';
import { callFunction, isError, toBoolean, toNumber, toText } from '../tools/sheet-calc/functions.mjs';

const E = (code) => ({ error: code });
const call = (name, ...args) => callFunction(name, args);

test('coercion helpers follow the documented table', () => {
  assert.equal(toNumber(' 3.5e1 '), 35);
  assert.equal(toNumber('+.5'), 0.5);
  assert.ok(Object.is(toNumber('-0'), 0));
  assert.equal(toNumber(null), 0);
  assert.equal(toNumber(true), 1);
  for (const text of ['', '1,000', '0x10', 'Infinity', '1e999', '2 3']) assert.deepEqual(toNumber(text), E('#VALUE!'), text);
  assert.deepEqual(toNumber(E('#REF!')), E('#REF!'));
  assert.equal(toText(0.1 + 0.2), '0.3');
  assert.equal(toText(-0), '0');
  assert.equal(toText(1 / 3), '0.333333333333333');
  assert.equal(toText(1e21), '1e+21');
  assert.equal(toText(false), 'FALSE');
  assert.equal(toText(null), '');
  assert.deepEqual(toText(E('#NAME?')), E('#NAME?'));
  assert.equal(toBoolean('fAlSe'), false);
  assert.equal(toBoolean(-0.5), true);
  assert.equal(toBoolean(0), false);
  assert.equal(toBoolean(null), false);
  assert.deepEqual(toBoolean('yes'), E('#VALUE!'));
  assert.deepEqual(toBoolean('1'), E('#VALUE!'));
  assert.equal(isError(E('#NAME?')), true);
  assert.equal(isError('#NAME?'), false);
  assert.equal(isError(null), false);
  assert.equal(isError([E('#NAME?')]), false);
});

test('numeric aggregates coerce direct arguments but read only numbers from references', () => {
  // Direct 1, '2' -> 2, TRUE -> 1; from the reference only 3 and -1 count ('4', TRUE and blank are ignored).
  const args = [1, '2', true, [3, '4', true, null, -1]];
  assert.equal(callFunction('SUM', args), 6);
  assert.equal(callFunction('AVERAGE', args), 1.2); // 6 / 5 values
  assert.equal(callFunction('MIN', args), -1);
  assert.equal(callFunction('MAX', args), 3);
  assert.equal(call('SUM', ['3']), 0);
  assert.equal(call('SUM', '3'), 3);
  assert.equal(call('SUM', null), 0);
  assert.equal(call('SUM', []), 0);
  assert.deepEqual(call('AVERAGE', [null, 'x', true]), E('#DIV/0!'));
  assert.equal(call('MIN', ['a']), 0);
  assert.equal(call('MAX', [true]), 0);
  assert.equal(call('MIN', true, 5), 1);
});

test('numeric aggregates return the first error in argument order', () => {
  assert.deepEqual(call('SUM', [1, E('#NAME?'), E('#DIV/0!')]), E('#NAME?'));
  assert.deepEqual(call('SUM', E('#REF!'), [E('#NAME?')]), E('#REF!'));
  // 'abc' fails direct coercion before the later error is reached.
  assert.deepEqual(call('SUM', 'abc', E('#DIV/0!')), E('#VALUE!'));
  assert.deepEqual(call('MAX', [2, 'x'], 'y'), E('#VALUE!'));
  assert.deepEqual(call('AVERAGE', [1, E('#CYCLE!')]), E('#CYCLE!'));
  assert.deepEqual(call('SUM', 1e308, 1e308), E('#VALUE!')); // overflow is not finite
});

test('COUNT and COUNTA never return errors', () => {
  // Direct: 1, '2' and TRUE count; 'x', the error and blank do not. Reference: only 1 and 3.5.
  assert.equal(call('COUNT', 1, '2', 'x', true, E('#DIV/0!'), null, [1, '2', true, null, E('#VALUE!'), 3.5]), 5);
  // Direct: 1, '' and the error count; blank does not. Reference: '', FALSE and the error.
  assert.equal(call('COUNTA', 1, '', null, E('#DIV/0!'), [null, '', false, E('#REF!'), null]), 6);
  assert.equal(call('COUNT', [null]), 0);
});

test('IF, IFERROR and NOT use scalar parameters', () => {
  assert.equal(call('IF', true, 'y', 'n'), 'y');
  assert.equal(call('IF', 0, 'y', 'n'), 'n');
  assert.equal(call('IF', false, 'y'), false);
  assert.equal(call('IF', 'TRUE', 1, 2), 1);
  assert.deepEqual(call('IF', 'yes', 1, 2), E('#VALUE!'));
  assert.deepEqual(call('IF', E('#REF!'), 1, 2), E('#REF!'));
  assert.equal(call('IF', true, 1, E('#DIV/0!')), 1);
  assert.equal(call('IF', false, [5], ['x']), 'x');
  assert.equal(call('IF', true, [null], 0), null);
  assert.deepEqual(call('IF', [1, 2], 1, 2), E('#VALUE!'));
  assert.deepEqual(call('IF', true, [1, 2]), E('#VALUE!'));
  assert.equal(call('IFERROR', E('#DIV/0!'), 'fallback'), 'fallback');
  assert.equal(call('IFERROR', 5, E('#REF!')), 5);
  assert.equal(call('IFERROR', [1, 2], 'multi'), 'multi');
  assert.deepEqual(call('IFERROR', E('#CYCLE!'), E('#NAME?')), E('#NAME?'));
  assert.equal(call('NOT', 0), true);
  assert.equal(call('NOT', ['false']), true);
  assert.deepEqual(call('NOT', 'no'), E('#VALUE!'));
});

test('AND and OR coerce direct arguments and skip text in references', () => {
  assert.equal(call('AND', true, 1, ['x', null, true, 2]), true);
  assert.equal(call('AND', true, [0]), false);
  // Reference text (even 'TRUE') is skipped, leaving only the direct FALSE.
  assert.equal(call('OR', false, [null, 'TRUE']), false);
  assert.deepEqual(call('OR', ['x', null]), E('#VALUE!'));
  assert.equal(call('AND', 'TRUE', 'false'), false);
  assert.equal(call('OR', 'TRUE', 'false'), true);
  assert.deepEqual(call('OR', 1, E('#NAME?')), E('#NAME?'));
  assert.deepEqual(call('AND', 'maybe', E('#REF!')), E('#VALUE!'));
});

test('ROUND rounds half away from zero after absorbing binary error; ABS coerces', () => {
  // 2.675*100 is 267.49999999999997 in binary; 15 significant digits give 267.5, which rounds to 268.
  assert.equal(call('ROUND', 2.675, 2), 2.68);
  assert.equal(call('ROUND', -2.5, 0), -3);
  assert.equal(call('ROUND', -1.25, 1), -1.3); // 12.5 -> 13
  assert.equal(call('ROUND', 1234.5, -2), 1200); // 12.345 -> 12 -> 1200
  assert.equal(call('ROUND', 1.2345, 2.9), 1.23); // digits truncate to 2
  assert.equal(call('ROUND', '3.14159', '3'), 3.142);
  assert.ok(Object.is(call('ROUND', -0.4, 0), 0));
  assert.deepEqual(call('ROUND', 1, 'x'), E('#VALUE!'));
  assert.deepEqual(call('ROUND', E('#DIV/0!'), 'x'), E('#DIV/0!'));
  assert.equal(call('ABS', -3), 3);
  assert.equal(call('ABS', ['-2.5']), 2.5); // a single referenced cell is a scalar, so its text coerces
  assert.equal(call('ABS', true), 1);
});

test('text functions convert with toText and validate counts', () => {
  assert.equal(call('LEN', 1 / 3), 17); // '0.333333333333333'
  assert.equal(call('LEN', null), 0);
  assert.equal(call('LEN', true), 4);
  assert.equal(call('UPPER', 'MiXed 1'), 'MIXED 1');
  assert.equal(call('LOWER', false), 'false');
  assert.equal(call('UPPER', 2.50), '2.5');
  // 'a' + 'b' + '' + '1.5' + 'TRUE' + '0'
  assert.equal(call('CONCAT', 'a', ['b', null, 1.5, true], -0), 'ab1.5TRUE0');
  assert.deepEqual(call('CONCAT', ['x', E('#NAME?')], E('#REF!')), E('#NAME?'));
  assert.equal(call('LEFT', 'hello'), 'h');
  assert.equal(call('LEFT', 'hello', 3.9), 'hel');
  assert.equal(call('LEFT', 'hi', 10), 'hi');
  assert.equal(call('LEFT', 'hi', 0), '');
  assert.deepEqual(call('LEFT', 'hi', -1), E('#VALUE!'));
  assert.equal(call('RIGHT', 'hello', 2), 'lo');
  assert.equal(call('RIGHT', 12345, '2'), '45');
  assert.equal(call('RIGHT', 'abc', 0), '');
  assert.equal(call('RIGHT', 'hi', 5), 'hi');
  assert.deepEqual(call('RIGHT', E('#REF!'), 'x'), E('#REF!'));
});

test('names are case-insensitive; unknown names and wrong arity are decided first', () => {
  assert.equal(call('sum', 1, 2), 3);
  assert.equal(call('Len', ['abc']), 3);
  assert.deepEqual(call('NOPE', 1), E('#NAME?'));
  assert.deepEqual(call('NOPE'), E('#NAME?'));
  for (const [name, args] of [['ABS', []], ['ABS', [1, 2]], ['IF', [true]], ['IF', [true, 1, 2, 3]], ['SUM', []],
    ['IFERROR', [1]], ['ROUND', [1]], ['LEFT', ['a', 1, 2]], ['CONCAT', []], ['NOT', [true, true]]]) {
    assert.deepEqual(callFunction(name, args), E('#VALUE!'), `${name}/${args.length}`);
  }
  assert.deepEqual(call('ABS', E('#DIV/0!'), 1), E('#VALUE!'));
  assert.deepEqual(call('LEN', ['abc', null]), E('#VALUE!'));
});
