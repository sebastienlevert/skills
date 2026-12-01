import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { play } from '../tools/vault-run/engine.mjs';
import { solve } from '../tools/vault-run/solver.mjs';

const ledge = '#########\n#<E..#..#\n#.#.@~..#\n##~.#..##\n####....#\n#########\n';
const watchtower = '#########\n###^E##.#\n#..@#...#\n##.~.#..#\n#..~....#\n#########\n';

test('rules 2 searches treat the alarm level as part of the state', () => {
  const map = parseMap(`!limit 30\n!rules 2\n!alarm 2\n${ledge}`);
  assert.equal(solve(map), 'ENWWNW');
  assert.deepEqual(play(map, 'ENWWNW'), { status: 'won', reason: null, turns: 6, score: 14, keys: 0, coins: 0,
    position: [1, 2], alarm: 1 });
  assert.equal(play(map, 'NNSWNW').reason, 'spotted');
  const tower = parseMap(`!limit 30\n!rules 2\n!alarm 2\n${watchtower}`);
  assert.equal(solve(tower), 'SWNENE');
  assert.equal(play(tower, 'SWNENE').alarm, 1);
  assert.equal(solve(tower, { allCoins: true }), 'SWNENE');
});

test('ghost searches only accept wins that are never spotted', () => {
  const map = parseMap(`!limit 30\n!rules 2\n!alarm 2\n${ledge}`);
  assert.equal(solve(map, { ghost: true }), 'ENNNNWNWW');
  assert.deepEqual(play(map, 'ENNNNWNWW'), { status: 'won', reason: null, turns: 9, score: 21, keys: 0, coins: 0,
    position: [1, 2], alarm: 0 });
  assert.equal(solve(parseMap(`!limit 30\n!rules 2\n!alarm 2\n${watchtower}`), { ghost: true }), null);
  const stealth = parseMap('!limit 60\n!rules 2\n!alarm 2\n###########\n#@..~~~..$#\n#.#######.#\n#.#>....#.#\n' +
    '#.~.....~.#\n###.###.###\n#E..~...<.#\n###########\n');
  assert.equal(solve(stealth, { allCoins: true, ghost: true }), 'NNNNNNNNNNNEEEEEEEESSSWWWWWWSSWW');
  assert.equal(solve(stealth, { ghost: true }), 'NNNNNSSSEESSWW');
});

test('rules 1 maps are solved exactly as before and ghost is a no-op there', () => {
  const map = parseMap(`!limit 30\n${ledge.replaceAll('~', '.')}`);
  assert.equal(solve(map), 'NNSWNW');
  assert.equal(solve(map, { ghost: true }), 'NNSWNW');
  assert.deepEqual(play(map, 'NNSWNW'), { status: 'won', reason: null, turns: 6, score: 24, keys: 0, coins: 0,
    position: [1, 2] });
});
