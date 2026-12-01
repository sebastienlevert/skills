import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { parseMap } from '../tools/vault-run/map.mjs';
import { digest, migrate, record, verify } from '../tools/vault-run/replay.mjs';

const stealthText = '!limit 30\n!rules 2\n!alarm 5\n#########\n#>..@$~E#\n#########\n';
const stealth = parseMap(stealthText);
const classic = parseMap('!limit 30\n#########\n#>..@$.E#\n#########\n');
const sha = (text) => createHash('sha256').update(text).digest('hex');

test('rules 2 maps record version 2 replays that carry the rules and the alarm', () => {
  assert.equal(digest(parseMap('; same\r\n!alarm 5\r\n!rules 2\r\n!limit 30\r\n#########\r\n#>..@$~E#\r\n#########\r\n')),
    sha(stealthText));
  const replay = record(stealth, 'eee');
  assert.equal(JSON.stringify(replay), JSON.stringify({ version: 2, rules: 2, map: sha(stealthText), moves: 'EEE',
    result: { status: 'won', reason: null, turns: 3, score: 27, keys: 0, coins: 1, position: [1, 7], alarm: 1 } }));
  assert.deepEqual(verify(stealth, replay), { ok: true, problems: [] });
  assert.deepEqual(verify(stealth, { ...replay, result: { ...replay.result, alarm: 0 } }),
    { ok: false, problems: ['result.alarm expected 1 but replay says 0'] });
  assert.deepEqual(verify(stealth, { ...replay, rules: 1 }),
    { ok: false, problems: ['rules mismatch: replay uses rules 1 but map uses rules 2'] });
});

test('version 1 replays migrate to version 2 and keep verifying', () => {
  const legacy = record(classic, 'EEE');
  assert.deepEqual(legacy, { version: 1, map: sha('!limit 30\n#########\n#>..@$.E#\n#########\n'), moves: 'EEE',
    result: { status: 'won', reason: null, turns: 3, score: 37, keys: 0, coins: 1, position: [1, 7] } });
  const migrated = migrate(legacy);
  assert.equal(JSON.stringify(migrated), JSON.stringify({ version: 2, rules: 1, map: legacy.map, moves: 'EEE',
    result: legacy.result }));
  assert.deepEqual(migrate(migrated), migrated);
  assert.deepEqual(verify(classic, migrated), { ok: true, problems: [] });
  assert.deepEqual(verify(classic, legacy), { ok: true, problems: [] });
  assert.deepEqual(verify(stealth, legacy), { ok: false, problems: ['map digest mismatch',
    'rules mismatch: replay uses rules 1 but map uses rules 2', 'result.score expected 27 but replay says 37',
    'result.alarm expected 1 but replay says undefined'] });
});

test('unsupported replay versions are rejected', () => {
  const replay = record(stealth, 'EEE');
  for (const unsupported of [null, {}, { ...replay, version: 3 }, { ...replay, rules: 3 }, { ...replay, rules: '2' },
    { version: 2, map: replay.map, moves: 'EEE', result: replay.result }]) {
    assert.equal(migrate(unsupported), null, JSON.stringify(unsupported));
    assert.deepEqual(verify(stealth, unsupported), { ok: false, problems: ['unsupported replay version'] });
  }
});
