import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { parseMap } from '../tools/vault-run/map.mjs';
import { digest, record, verify } from '../tools/vault-run/replay.mjs';

const canonical = '!limit 20\n#######\n#@KD$E#\n#######\n';
const map = parseMap(canonical);

test('replays bind normalized moves and results to the canonical map digest', () => {
  const sha = createHash('sha256').update(canonical).digest('hex');
  assert.equal(digest(map), sha);
  assert.equal(digest(parseMap('; same map\r\n!limit 20\r\n#######\r\n#@KD$E#\r\n#######\r\n')), sha);
  const replay = record(map, 'weeee');
  assert.deepEqual(replay, { version: 1, map: sha, moves: 'WEEEE', result: { status: 'won', reason: null, turns: 5,
    score: 25, keys: 0, coins: 1, position: [1, 5] } });
  assert.deepEqual(verify(map, replay), { ok: true, problems: [] });
});

test('verification reports each mismatch exactly', () => {
  const replay = record(map, 'WEEEE');
  assert.deepEqual(verify(map, { ...replay, result: { ...replay.result, score: 99 } }),
    { ok: false, problems: ['result.score expected 25 but replay says 99'] });
  assert.deepEqual(verify(parseMap('!limit 30\n#######\n#@KD$E#\n#######\n'), replay),
    { ok: false, problems: ['map digest mismatch', 'result.score expected 35 but replay says 25'] });
  assert.deepEqual(verify(map, { ...replay, version: 2 }), { ok: false, problems: ['unsupported replay version'] });
  assert.deepEqual(verify(map, { ...replay, moves: 'WXE' }), { ok: false, problems: ['invalid moves'] });
});
