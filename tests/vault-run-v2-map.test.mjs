import assert from 'node:assert/strict';
import test from 'node:test';
import { MapError, formatMap, parseMap } from '../tools/vault-run/map.mjs';

const errorsOf = (text) => {
  let errors;
  assert.throws(() => parseMap(text), (error) => {
    errors = error.errors;
    return error instanceof MapError;
  });
  return errors;
};

test('rules 2 maps parse the rules and alarm directives and shadow tiles', () => {
  const map = parseMap('; stealth\r\n!rules 2\r\n!limit 30\r\n!alarm 2\r\n#######\r\n#@~>.E#\r\n#######\r\n');
  assert.deepEqual(map, { width: 7, height: 3, limit: 30, rules: 2, alarmLimit: 2,
    tiles: ['#######', '#.~..E#', '#######'], player: [1, 1], guards: [{ row: 1, col: 3, dir: 'E' }],
    teleporters: {} });
  const late = parseMap('#####\n#@~E#\n#####\n!rules 2\n');
  assert.equal(late.rules, 2);
  assert.equal(late.alarmLimit, 3);
  assert.deepEqual(late.tiles, ['#####', '#.~E#', '#####']);
});

test('rules 1 stays the default and keeps v1 tiles only', () => {
  const map = parseMap('!limit 12\n########\n#@>1#1E#\n########\n');
  assert.equal(map.rules, 1);
  assert.equal(map.alarmLimit, null);
  assert.equal(parseMap('!rules 1\n###\n#@E\n').rules, 1);
  assert.deepEqual(errorsOf('#####\n#@~E#\n#####\n'), ["line 2 col 3: unknown tile '~'"]);
});

test('invalid rules and alarm directives report every problem', () => {
  assert.deepEqual(errorsOf('!rules 3\n!alarm 0\n#####\n#@~E#\n#####\n').sort(), [
    "line 4 col 3: unknown tile '~'", 'line 1: rules must be 1 or 2', 'line 2: alarm must be a positive integer',
  ].sort());
  assert.deepEqual(errorsOf('!alarm 4\n!rules 1\n!alarm 2\n#####\n#@.E#\n#####\n').sort(),
    ['line 1: alarm requires rules 2', 'line 3: alarm requires rules 2']);
  assert.deepEqual(errorsOf('!rules\n!rules 2 2\n!alarm\n!alarm -1\n###\n#@E\n').sort(), [
    'line 1: rules must be 1 or 2', 'line 2: rules must be 1 or 2', 'line 3: alarm must be a positive integer',
    'line 4: alarm must be a positive integer',
  ]);
});

test('formatMap writes canonical rules 2 headers and round-trips', () => {
  const map = parseMap('; stealth\r\n!rules 2\r\n!limit 30\r\n!alarm 2\r\n#######\r\n#@~>.E#\r\n#######\r\n');
  assert.equal(formatMap(map), '!limit 30\n!rules 2\n!alarm 2\n#######\n#@~>.E#\n#######\n');
  assert.deepEqual(parseMap(formatMap(map)), map);
  assert.equal(formatMap(parseMap('#####\n#@~E#\n#####\n!rules 2\n')),
    '!limit 200\n!rules 2\n!alarm 3\n#####\n#@~E#\n#####\n');
  assert.equal(formatMap(parseMap('!rules 1\n!limit 9\n###\n#@E\n')), '!limit 9\n###\n#@E\n');
});
