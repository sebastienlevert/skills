import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { play } from '../tools/vault-run/engine.mjs';
import { solve } from '../tools/vault-run/solver.mjs';

test('solve returns the shortest winning sequence with N, E, S, W, wait tie-breaking', () => {
  assert.equal(solve(parseMap('!limit 20\n#######\n#@KD$E#\n#######\n')), 'EEEE');
  assert.equal(solve(parseMap('####\n#@.#\n#.E#\n####\n')), 'ES');
  assert.equal(solve(parseMap('!limit 20\n#########\n#@1.#.1E#\n#########\n')), 'EE');
  assert.equal(solve(parseMap('#####\n#@#E#\n#####\n')), null);
});

test('solve waits out patrols, using a blocked move as the earliest wait', () => {
  const crossing = parseMap('!limit 30\n#######\n###^###\n#@...E#\n###.###\n#######\n');
  assert.deepEqual(play(crossing, 'EEEE'), { status: 'lost', reason: 'caught', turns: 2, score: 0, keys: 0, coins: 0,
    position: [2, 3] });
  assert.equal(solve(crossing), 'NNEEEE');
  assert.equal(play(crossing, 'NNEEEE').status, 'won');
});

test('allCoins wins only after collecting every coin', () => {
  const detour = parseMap('#######\n#$.@.E#\n#######\n');
  assert.equal(solve(detour), 'EE');
  assert.equal(solve(detour, { allCoins: true }), 'WWEEEE');
  assert.equal(play(detour, 'WWEEEE').coins, 1);
  const sealed = parseMap('######\n#$#@E#\n######\n');
  assert.equal(solve(sealed), 'E');
  assert.equal(solve(sealed, { allCoins: true }), null);
});
