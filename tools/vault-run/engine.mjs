// Deterministic rules engine for the vault-run grid game.
export const MOVES = { N: [-1, 0], E: [0, 1], S: [1, 0], W: [0, -1], '.': [0, 0] };
export const MOVE_ORDER = ['N', 'E', 'S', 'W', '.'];
const GUARD_DIRECTIONS = { '>': 'E', '<': 'W', '^': 'N', v: 'S' };
const GUARD_GLYPHS = { E: '>', W: '<', N: '^', S: 'v' };
const REVERSE = { N: 'S', S: 'N', E: 'W', W: 'E' };
const TILES = new Set(['#', '.', '@', 'E', 'K', 'D', '$', '>', '<', '^', 'v']);
const DEFAULT_LIMIT = 200;

export class MapError extends Error {
  constructor(errors) {
    super(errors.join('\n'));
    this.name = 'MapError';
    this.errors = errors;
  }
}

export class MoveError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MoveError';
  }
}

export function parseMap(text) {
  const errors = [];
  const rows = [];
  const rowLines = [];
  let limit = DEFAULT_LIMIT;
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/\s+$/, '');
    const number = index + 1;
    if (!line || line.startsWith(';')) return;
    if (line.startsWith('!')) {
      const [name, ...values] = line.slice(1).split(/\s+/);
      if (name !== 'limit') errors.push(`line ${number}: unknown directive '${name}'`);
      else if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0])) {
        errors.push(`line ${number}: limit must be a positive integer`);
      } else limit = Number(values[0]);
      return;
    }
    rows.push(line);
    rowLines.push(number);
  });
  if (!rows.length) errors.push('map has no grid rows');
  const width = rows[0]?.length ?? 0;
  rows.forEach((row, r) => {
    if (row.length !== width) errors.push(`line ${rowLines[r]}: row width ${row.length} differs from ${width}`);
    [...row].forEach((tile, c) => {
      if (!TILES.has(tile)) errors.push(`line ${rowLines[r]} col ${c + 1}: unknown tile '${tile}'`);
    });
  });
  const count = (tile) => rows.reduce((total, row) => total + [...row].filter((value) => value === tile).length, 0);
  if (rows.length && count('@') !== 1) errors.push(`map needs exactly one @ (found ${count('@')})`);
  if (rows.length && !count('E')) errors.push('map needs at least one E');
  if (errors.length) throw new MapError(errors);
  const tiles = rows.map((row) => [...row]);
  let player;
  const guards = [];
  tiles.forEach((row, r) => row.forEach((tile, c) => {
    if (tile === '@') {
      player = [r, c];
      row[c] = '.';
    } else if (GUARD_DIRECTIONS[tile]) {
      guards.push({ row: r, col: c, dir: GUARD_DIRECTIONS[tile] });
      row[c] = '.';
    }
  }));
  return { width, height: rows.length, limit, tiles: tiles.map((row) => row.join('')), player, guards };
}

export function describe(map) {
  const count = (tile) => map.tiles.reduce((total, row) => total + [...row].filter((value) => value === tile).length, 0);
  return `ok ${map.width}x${map.height} guards=${map.guards.length} coins=${count('$')} keys=${count('K')} doors=${count('D')}`;
}

export function createGame(map) {
  return { tiles: map.tiles.map((row) => [...row]), player: [...map.player],
    guards: map.guards.map((guard) => ({ ...guard })), limit: map.limit,
    keys: 0, coins: 0, score: 0, turns: 0, status: 'playing', reason: null };
}

const clone = (state) => ({ ...state, tiles: state.tiles.map((row) => [...row]), player: [...state.player],
  guards: state.guards.map((guard) => ({ ...guard })) });
const inside = (state, row, col) => row >= 0 && col >= 0 && row < state.tiles.length && col < state.tiles[0].length;
const guardAt = (state, row, col) => state.guards.some((guard) => guard.row === row && guard.col === col);
const finish = (state, status, reason) => Object.assign(state, { status, reason });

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

function moveGuards(state) {
  const order = [...state.guards].sort((a, b) => a.row - b.row || a.col - b.col);
  for (const guard of order) {
    const [dr, dc] = MOVES[guard.dir];
    const row = guard.row + dr;
    const col = guard.col + dc;
    if (!inside(state, row, col) || ['#', 'D'].includes(state.tiles[row][col]) || guardAt(state, row, col)) {
      guard.dir = REVERSE[guard.dir];
    } else {
      guard.row = row;
      guard.col = col;
    }
  }
}

export function step(state, move) {
  const value = normalizeMove(move);
  if (!value) throw new MoveError(`invalid move '${move}' at 1`);
  if (state.status !== 'playing') return state;
  const next = clone(state);
  next.turns += 1;
  const [dr, dc] = MOVES[value];
  const row = next.player[0] + dr;
  const col = next.player[1] + dc;
  if (inside(next, row, col) && next.tiles[row][col] !== '#') {
    let open = true;
    if (next.tiles[row][col] === 'D') {
      if (next.keys > 0) {
        next.keys -= 1;
        next.tiles[row][col] = '.';
      } else open = false;
    }
    if (open) {
      next.player = [row, col];
      if (next.tiles[row][col] === 'K') {
        next.keys += 1;
        next.tiles[row][col] = '.';
      } else if (next.tiles[row][col] === '$') {
        next.coins += 1;
        next.score += 10;
        next.tiles[row][col] = '.';
      }
    }
  }
  if (guardAt(next, ...next.player)) return finish(next, 'lost', 'caught');
  if (next.tiles[next.player[0]][next.player[1]] === 'E') {
    next.score += next.limit - next.turns;
    return finish(next, 'won', null);
  }
  moveGuards(next);
  if (guardAt(next, ...next.player)) return finish(next, 'lost', 'caught');
  if (next.turns >= next.limit) return finish(next, 'lost', 'limit');
  return next;
}

export function run(map, moves = '') {
  let state = createGame(map);
  for (const move of parseMoves(moves)) state = step(state, move);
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

export function solve(map) {
  const key = (state) => JSON.stringify([state.player, state.keys, state.tiles.map((row) => row.join('')),
    state.guards.map((guard) => [guard.row, guard.col, guard.dir])]);
  const start = createGame(map);
  const seen = new Set([key(start)]);
  let frontier = [{ state: start, path: '' }];
  while (frontier.length) {
    const next = [];
    for (const { state, path } of frontier) {
      for (const move of MOVE_ORDER) {
        const after = step(state, move);
        if (after.status === 'won') return path + move;
        if (after.status !== 'playing') continue;
        const id = key(after);
        if (seen.has(id)) continue;
        seen.add(id);
        next.push({ state: after, path: path + move });
      }
    }
    frontier = next;
  }
  return null;
}
