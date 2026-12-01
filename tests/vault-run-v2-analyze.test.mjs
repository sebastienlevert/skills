import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { analyze } from '../tools/vault-run/analyze.mjs';

const watchpost = '#############\n#@..~..<#>.~#\n#.###D#######\n#^..~^.$E####\n#############\n';

test('rules 2 analysis reports reachable watched cells and shadows', () => {
  assert.deepEqual(analyze(parseMap(`!rules 2\n${watchpost}`)), { reachable: 17, unreachableCoins: [],
    unreachableKeys: [], unreachableExits: [], keyDeficit: 1, idleGuards: [4], shortestExit: 9,
    watched: [[1, 1], [1, 2], [1, 3], [1, 5], [1, 6], [2, 1]], shadows: 2 });
});

test('watched cells follow each starting facing past guards, items and teleporters', () => {
  const map = parseMap('!rules 2\n!alarm 4\n#########\n#@.1$>.<#\n#.###.###\n#1.~.^.E#\n#########\n');
  assert.deepEqual(analyze(map), { reachable: 16, unreachableCoins: [], unreachableKeys: [], unreachableExits: [],
    keyDeficit: 0, idleGuards: [], shortestExit: 8,
    watched: [[1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [2, 5]], shadows: 1 });
});

test('rules 1 analysis keeps the v1 report', () => {
  assert.deepEqual(analyze(parseMap(watchpost.replaceAll('~', '.'))), { reachable: 17, unreachableCoins: [],
    unreachableKeys: [], unreachableExits: [], keyDeficit: 1, idleGuards: [4], shortestExit: 9 });
});
