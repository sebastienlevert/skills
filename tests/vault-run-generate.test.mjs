import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMap, parseMap } from '../tools/vault-run/map.mjs';
import { generate } from '../tools/vault-run/generate.mjs';
import { solve } from '../tools/vault-run/solver.mjs';

const options = { seed: 7, width: 11, height: 9, guards: 1, coins: 2, keys: 1 };
const count = (map, tile) => map.tiles.join('').split(tile).length - 1;

test('generated maps are canonical, bordered, counted and solvable with every coin', () => {
  const original = Math.random;
  Math.random = () => {
    throw new Error('generation must use its seeded generator');
  };
  let text;
  try {
    text = generate(options);
  } finally {
    Math.random = original;
  }
  const map = parseMap(text);
  assert.equal(formatMap(map), text);
  assert.equal(map.width, 11);
  assert.equal(map.height, 9);
  assert.equal(map.limit, 198);
  assert.ok(map.tiles[0].split('').every((tile) => tile === '#'));
  assert.ok(map.tiles.at(-1).split('').every((tile) => tile === '#'));
  assert.ok(map.tiles.every((row) => row[0] === '#' && row.at(-1) === '#'));
  assert.equal(count(map, '$'), 2);
  assert.equal(count(map, 'K'), 1);
  assert.equal(count(map, 'D'), 1);
  assert.equal(count(map, 'E'), 1);
  assert.equal(map.guards.length, 1);
  assert.notEqual(solve(map, { allCoins: true }), null);
});

test('generation is deterministic per seed and varies across seeds', () => {
  assert.equal(generate(options), generate(options));
  const maps = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => generate({ ...options, seed })));
  assert.ok(maps.size >= 4, `${maps.size} distinct maps`);
});

test('generation rejects out-of-range options', () => {
  for (const invalid of [{ ...options, width: 4 }, { ...options, height: 41 }, { ...options, guards: 5 },
    { ...options, coins: 10 }, { ...options, keys: 6 }, { ...options, seed: -1 }, { ...options, seed: 1.5 },
    { width: 11, height: 9 }]) {
    assert.throws(() => generate(invalid), (error) => error instanceof RangeError &&
      error.message === 'invalid generate options', JSON.stringify(invalid));
  }
});
