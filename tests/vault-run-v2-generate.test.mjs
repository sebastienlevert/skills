import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMap, parseMap } from '../tools/vault-run/map.mjs';
import { generate } from '../tools/vault-run/generate.mjs';
import { solve } from '../tools/vault-run/solver.mjs';

const options = { seed: 7, width: 11, height: 9, guards: 1, coins: 2, keys: 1 };
const stealthy = { ...options, rules: 2, shadows: 3 };
const count = (map, tile) => map.tiles.join('').split(tile).length - 1;

test('rules 2 generation writes canonical stealth maps that a ghost can clear with every coin', () => {
  const original = Math.random;
  Math.random = () => {
    throw new Error('generation must use its seeded generator');
  };
  let text;
  try {
    text = generate(stealthy);
  } finally {
    Math.random = original;
  }
  assert.match(text, /^!limit 198\n!rules 2\n!alarm 3\n###########\n/);
  const map = parseMap(text);
  assert.equal(formatMap(map), text);
  assert.equal(map.rules, 2);
  assert.equal(map.alarmLimit, 3);
  assert.equal(count(map, '~'), 3);
  assert.equal(count(map, '$'), 2);
  assert.equal(count(map, 'K'), 1);
  assert.equal(count(map, 'D'), 1);
  assert.equal(count(map, 'E'), 1);
  assert.equal(map.guards.length, 1);
  assert.ok(map.tiles.every((row) => row[0] === '#' && row.at(-1) === '#'));
  assert.notEqual(solve(map, { allCoins: true, ghost: true }), null);
  assert.equal(generate(stealthy), text);
});

test('every generated rules 2 map is ghost-solvable and seeds still vary', () => {
  const maps = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const text = generate({ ...stealthy, seed, width: 9, height: 7, guards: 2, shadows: 2 });
    const map = parseMap(text);
    assert.equal(count(map, '~'), 2, `seed ${seed}`);
    assert.equal(map.guards.length, 2, `seed ${seed}`);
    assert.notEqual(solve(map, { allCoins: true, ghost: true }), null, `seed ${seed}`);
    maps.add(text);
  }
  assert.ok(maps.size >= 4, `${maps.size} distinct maps`);
});

test('rules 1 generation is unchanged and refuses shadows', () => {
  const expected = '!limit 198\n###########\n#E..#$....#\n###.#.###.#\n#...#KD^#@#\n#..##.#.#.#\n#.....#.$.#\n' +
    '#####.###.#\n#.........#\n###########\n';
  assert.equal(generate(options), expected);
  assert.equal(generate({ ...options, rules: 1, shadows: 0 }), expected);
  for (const invalid of [{ ...options, shadows: 1 }, { ...options, rules: 1, shadows: 2 }, { ...stealthy, rules: 3 },
    { ...stealthy, rules: 0 }, { ...stealthy, rules: '2' }, { ...stealthy, shadows: 10 }, { ...stealthy, shadows: -1 },
    { ...stealthy, shadows: 1.5 }]) {
    assert.throws(() => generate(invalid), (error) => error instanceof RangeError &&
      error.message === 'invalid generate options', JSON.stringify(invalid));
  }
});
