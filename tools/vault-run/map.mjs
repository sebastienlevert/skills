// Map format: parsing, validation and canonical formatting.
export const GUARD_DIRECTIONS = { '>': 'E', '<': 'W', '^': 'N', v: 'S' };
export const GUARD_GLYPHS = { E: '>', W: '<', N: '^', S: 'v' };
export const DEFAULT_LIMIT = 200;
const TELEPORTERS = '123456789';
const TILES = new Set(['#', '.', '@', 'E', 'K', 'D', '$', ...Object.keys(GUARD_DIRECTIONS), ...TELEPORTERS]);

export class MapError extends Error {
  constructor(errors) {
    super(errors.join('\n'));
    this.name = 'MapError';
    this.errors = errors;
  }
}

export const isTeleporter = (tile) => TELEPORTERS.includes(tile);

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
  if (rows.length) {
    if (count('@') !== 1) errors.push(`map needs exactly one @ (found ${count('@')})`);
    if (!count('E')) errors.push('map needs at least one E');
    for (const digit of TELEPORTERS) {
      const found = count(digit);
      if (found && found !== 2) errors.push(`teleporter ${digit} must appear exactly twice (found ${found})`);
    }
  }
  if (errors.length) throw new MapError(errors);
  const tiles = rows.map((row) => [...row]);
  let player;
  const guards = [];
  const teleporters = {};
  tiles.forEach((row, r) => row.forEach((tile, c) => {
    if (tile === '@') {
      player = [r, c];
      row[c] = '.';
    } else if (GUARD_DIRECTIONS[tile]) {
      guards.push({ row: r, col: c, dir: GUARD_DIRECTIONS[tile] });
      row[c] = '.';
    } else if (isTeleporter(tile)) (teleporters[tile] ??= []).push([r, c]);
  }));
  return { width, height: rows.length, limit, tiles: tiles.map((row) => row.join('')), player, guards, teleporters };
}

export function formatMap(map) {
  const grid = map.tiles.map((row) => [...row]);
  for (const guard of map.guards) grid[guard.row][guard.col] = GUARD_GLYPHS[guard.dir];
  grid[map.player[0]][map.player[1]] = '@';
  return `!limit ${map.limit}\n${grid.map((row) => row.join('')).join('\n')}\n`;
}

export const countTiles = (map, tile) =>
  map.tiles.reduce((total, row) => total + [...row].filter((value) => value === tile).length, 0);

export function describe(map) {
  return `ok ${map.width}x${map.height} guards=${map.guards.length} coins=${countTiles(map, '$')} ` +
    `keys=${countTiles(map, 'K')} doors=${countTiles(map, 'D')} teleporters=${Object.keys(map.teleporters).length}`;
}
