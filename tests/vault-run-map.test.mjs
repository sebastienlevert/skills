import assert from 'node:assert/strict';
import test from 'node:test';
import { MapError, formatMap, parseMap } from '../tools/vault-run/map.mjs';

test('maps parse comments, directives, BOM, CRLF, guards and teleporter pairs', () => {
  const map = parseMap('\uFEFF; title\r\n!limit 12\r\n\r\n########\r\n#@>1#1E#\r\n########\r\n');
  assert.equal(map.width, 8);
  assert.equal(map.height, 3);
  assert.equal(map.limit, 12);
  assert.deepEqual(map.player, [1, 1]);
  assert.deepEqual(map.guards, [{ row: 1, col: 2, dir: 'E' }]);
  assert.deepEqual(map.teleporters, { 1: [[1, 3], [1, 5]] });
  assert.deepEqual(map.tiles, ['########', '#..1#1E#', '########']);
  assert.equal(parseMap('###\n#@E\n').limit, 200);
});

test('invalid maps report every problem with line and column', () => {
  const text = '!limit zero\n!speed 3\n######\n#@x@3#\n####\n';
  let errors;
  assert.throws(() => parseMap(text), (error) => {
    errors = error.errors;
    return error instanceof MapError;
  });
  assert.deepEqual([...errors].sort(), [
    "line 2: unknown directive 'speed'", 'line 1: limit must be a positive integer',
    "line 4 col 3: unknown tile 'x'", 'line 5: row width 4 differs from 6',
    'map needs at least one E', 'map needs exactly one @ (found 2)',
    'teleporter 3 must appear exactly twice (found 1)',
  ].sort());
  assert.throws(() => parseMap('; only a comment\n'), /map has no grid rows/);
});

test('formatMap writes a canonical map that round-trips', () => {
  const map = parseMap('\uFEFF; title\r\n!limit 12\r\n\r\n########\r\n#@>1#1E#\r\n########\r\n');
  assert.equal(formatMap(map), '!limit 12\n########\n#@>1#1E#\n########\n');
  assert.deepEqual(parseMap(formatMap(map)), map);
  assert.equal(formatMap(parseMap('###\n#@E\n')), '!limit 200\n###\n#@E\n');
});
