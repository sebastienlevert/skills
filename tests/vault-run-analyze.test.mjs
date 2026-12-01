import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { analyze } from '../tools/vault-run/analyze.mjs';

test('analysis follows doors and teleporters to report reachability and the shortest exit', () => {
  const map = parseMap('!limit 50\n#########\n#@.K#.$E#\n#.#.D.#.#\n#^#.#$#1#\n#1..#...#\n#########\n');
  assert.deepEqual(analyze(map), { reachable: 21, unreachableCoins: [], unreachableKeys: [], unreachableExits: [],
    keyDeficit: 0, idleGuards: [], shortestExit: 5 });
});

test('analysis reports unreachable items, key deficits and idle guards', () => {
  const map = parseMap('#######\n#@.D.$#\n###.###\n#K#>#E#\n#######\n');
  assert.deepEqual(analyze(map), { reachable: 7, unreachableCoins: [], unreachableKeys: [[3, 1]],
    unreachableExits: [[3, 5]], keyDeficit: 1, idleGuards: [1], shortestExit: null });
});
