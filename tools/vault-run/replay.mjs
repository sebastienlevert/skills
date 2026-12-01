// Replay files bind a move sequence and its result to a canonical map digest.
import { createHash } from 'node:crypto';
import { formatMap } from './map.mjs';
import { parseMoves, play } from './engine.mjs';

const FIELDS = ['status', 'reason', 'turns', 'score', 'keys', 'coins', 'position'];

export const digest = (map) => createHash('sha256').update(formatMap(map)).digest('hex');

export function record(map, moves = '') {
  const normalized = parseMoves(moves).join('');
  return { version: 1, map: digest(map), moves: normalized, result: play(map, normalized) };
}

export function verify(map, replay) {
  if (replay?.version !== 1) return { ok: false, problems: ['unsupported replay version'] };
  const problems = [];
  if (replay.map !== digest(map)) problems.push('map digest mismatch');
  let result;
  try {
    if (typeof replay.moves !== 'string') throw new TypeError('moves');
    result = play(map, replay.moves);
  } catch {
    problems.push('invalid moves');
    return { ok: false, problems };
  }
  for (const field of FIELDS) {
    const expected = JSON.stringify(result[field]);
    const actual = JSON.stringify(replay.result?.[field]);
    if (expected !== actual) problems.push(`result.${field} expected ${expected} but replay says ${actual}`);
  }
  return { ok: problems.length === 0, problems };
}
