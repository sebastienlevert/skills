// Replay files bind a move sequence and its result to a canonical map digest.
import { createHash } from 'node:crypto';
import { formatMap } from './map.mjs';
import { parseMoves, play } from './engine.mjs';

const FIELDS = ['status', 'reason', 'turns', 'score', 'keys', 'coins', 'position'];
const RULES_FIELDS = { 1: FIELDS, 2: [...FIELDS, 'alarm'] };

export const digest = (map) => createHash('sha256').update(formatMap(map)).digest('hex');

export function record(map, moves = '') {
  const normalized = parseMoves(moves).join('');
  const body = { map: digest(map), moves: normalized, result: play(map, normalized) };
  return map.rules === 2 ? { version: 2, rules: 2, ...body } : { version: 1, ...body };
}

// Version 1 replays predate rules, so they always describe rules 1 maps.
export function migrate(replay) {
  const rules = replay?.version === 1 ? 1 : replay?.version === 2 ? replay.rules : null;
  if (rules !== 1 && rules !== 2) return null;
  return { version: 2, rules, map: replay.map, moves: replay.moves, result: replay.result };
}

export function verify(map, original) {
  const replay = migrate(original);
  if (!replay) return { ok: false, problems: ['unsupported replay version'] };
  const rules = map.rules === 2 ? 2 : 1;
  const problems = [];
  if (replay.map !== digest(map)) problems.push('map digest mismatch');
  if (replay.rules !== rules) {
    problems.push(`rules mismatch: replay uses rules ${replay.rules} but map uses rules ${rules}`);
  }
  let result;
  try {
    if (typeof replay.moves !== 'string') throw new TypeError('moves');
    result = play(map, replay.moves);
  } catch {
    problems.push('invalid moves');
    return { ok: false, problems };
  }
  for (const field of RULES_FIELDS[rules]) {
    const expected = JSON.stringify(result[field]);
    const actual = JSON.stringify(replay.result?.[field]);
    if (expected !== actual) problems.push(`result.${field} expected ${expected} but replay says ${actual}`);
  }
  return { ok: problems.length === 0, problems };
}
