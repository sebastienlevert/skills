// Deterministic turn rules for vault-run.
import { GUARD_GLYPHS, isTeleporter } from './map.mjs';

export const MOVES = { N: [-1, 0], E: [0, 1], S: [1, 0], W: [0, -1], '.': [0, 0] };
export const MOVE_ORDER = ['N', 'E', 'S', 'W', '.'];
const REVERSE = { N: 'S', S: 'N', E: 'W', W: 'E' };

export class MoveError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MoveError';
  }
}

function normalizeMove(move) {
  const value = typeof move === 'string' ? move.toUpperCase() : '';
  return Object.hasOwn(MOVES, value) ? value : null;
}

export function parseMoves(moves = '') {
  return [...String(moves)].map((move, index) => {
    const value = normalizeMove(move);
    if (!value) throw new MoveError(`invalid move '${move}' at ${index + 1}`);
    return value;
  });
}

export function createGame(map) {
  return { tiles: map.tiles.map((row) => [...row]), player: [...map.player],
    guards: map.guards.map((guard) => ({ ...guard })), teleporters: map.teleporters, limit: map.limit,
    keys: 0, coins: 0, score: 0, turns: 0, status: 'playing', reason: null };
}

const clone = (state) => ({ ...state, tiles: state.tiles.map((row) => [...row]), player: [...state.player],
  guards: state.guards.map((guard) => ({ ...guard })) });
const inside = (state, row, col) => row >= 0 && col >= 0 && row < state.tiles.length && col < state.tiles[0].length;
const guardAt = (state, row, col) => state.guards.some((guard) => guard.row === row && guard.col === col);
const finish = (state, status, reason) => Object.assign(state, { status, reason });
const at = ([row, col]) => `${row},${col}`;

function movePlayer(next, value, events) {
  if (value === '.') {
    events.push('player waited');
    return;
  }
  const [dr, dc] = MOVES[value];
  const target = [next.player[0] + dr, next.player[1] + dc];
  const [row, col] = target;
  if (!inside(next, row, col) || next.tiles[row][col] === '#' ||
      (next.tiles[row][col] === 'D' && next.keys === 0)) {
    events.push('player blocked');
    return;
  }
  if (next.tiles[row][col] === 'D') {
    next.keys -= 1;
    next.tiles[row][col] = '.';
    events.push(`door opened at ${at(target)}`);
  }
  next.player = target;
  events.push(`player moved to ${at(target)}`);
  const tile = next.tiles[row][col];
  if (tile === 'K') {
    next.keys += 1;
    next.tiles[row][col] = '.';
    events.push(`key collected at ${at(target)}`);
  } else if (tile === '$') {
    next.coins += 1;
    next.score += 10;
    next.tiles[row][col] = '.';
    events.push(`coin collected at ${at(target)}`);
  } else if (isTeleporter(tile)) {
    const [first, second] = next.teleporters[tile];
    const partner = first[0] === row && first[1] === col ? second : first;
    if (guardAt(next, ...partner)) events.push(`teleport blocked at ${at(partner)}`);
    else {
      next.player = [...partner];
      events.push(`teleported to ${at(partner)}`);
    }
  }
}

function moveGuards(state, events) {
  const order = state.guards.map((guard, index) => ({ guard, index }))
    .sort((a, b) => a.guard.row - b.guard.row || a.guard.col - b.guard.col);
  for (const { guard, index } of order) {
    const [dr, dc] = MOVES[guard.dir];
    const row = guard.row + dr;
    const col = guard.col + dc;
    if (!inside(state, row, col) || ['#', 'D'].includes(state.tiles[row][col]) || guardAt(state, row, col)) {
      guard.dir = REVERSE[guard.dir];
      events.push(`guard ${index + 1} reversed to ${guard.dir}`);
    } else {
      guard.row = row;
      guard.col = col;
      events.push(`guard ${index + 1} moved to ${row},${col}`);
    }
  }
}

export function step(state, move) {
  const value = normalizeMove(move);
  if (!value) throw new MoveError(`invalid move '${move}' at 1`);
  if (state.status !== 'playing') return { state, events: [] };
  const next = clone(state);
  const events = [];
  next.turns += 1;
  movePlayer(next, value, events);
  if (guardAt(next, ...next.player)) {
    events.push(`caught at ${at(next.player)}`);
    return { state: finish(next, 'lost', 'caught'), events };
  }
  if (next.tiles[next.player[0]][next.player[1]] === 'E') {
    next.score += next.limit - next.turns;
    events.push('won');
    return { state: finish(next, 'won', null), events };
  }
  moveGuards(next, events);
  if (guardAt(next, ...next.player)) {
    events.push(`caught at ${at(next.player)}`);
    return { state: finish(next, 'lost', 'caught'), events };
  }
  if (next.turns >= next.limit) {
    events.push('limit reached');
    return { state: finish(next, 'lost', 'limit'), events };
  }
  return { state: next, events };
}

export function trace(map, moves = '') {
  let state = createGame(map);
  const lines = [];
  for (const move of parseMoves(moves)) {
    if (state.status !== 'playing') break;
    const result = step(state, move);
    state = result.state;
    lines.push(`turn ${state.turns}: ${result.events.join('; ')}`);
  }
  return lines;
}

export function run(map, moves = '') {
  let state = createGame(map);
  for (const move of parseMoves(moves)) state = step(state, move).state;
  return state;
}

export const summarize = (state) => ({ status: state.status, reason: state.reason, turns: state.turns,
  score: state.score, keys: state.keys, coins: state.coins, position: [...state.player] });

export const play = (map, moves = '') => summarize(run(map, moves));

export function render(state) {
  const grid = state.tiles.map((row) => [...row]);
  for (const guard of state.guards) grid[guard.row][guard.col] = GUARD_GLYPHS[guard.dir];
  grid[state.player[0]][state.player[1]] = state.reason === 'caught' ? 'X' : '@';
  const status = `status=${state.status} turns=${state.turns} score=${state.score} keys=${state.keys} ` +
    `coins=${state.coins}${state.reason ? ` reason=${state.reason}` : ''}`;
  return [...grid.map((row) => row.join('')), status].join('\n');
}
