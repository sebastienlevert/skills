// Seeded generator for solvable vault-run maps.
import { formatMap, parseMap } from './map.mjs';
import { solve } from './solver.mjs';

const BOUNDS = { width: [5, 40], height: [5, 40], guards: [0, 4], coins: [0, 9], keys: [0, 5] };
const GUARDS = ['>', '<', '^', 'v'];

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function carve(grid, random, pick) {
  const height = grid.length;
  const width = grid[0].length;
  const cells = [];
  for (let row = 1; row < height - 1; row += 2) for (let col = 1; col < width - 1; col += 2) cells.push([row, col]);
  const start = pick(cells);
  grid[start[0]][start[1]] = '.';
  const stack = [start];
  while (stack.length) {
    const [row, col] = stack.at(-1);
    const options = [[-2, 0], [0, 2], [2, 0], [0, -2]]
      .map(([dr, dc]) => [row + dr, col + dc, row + dr / 2, col + dc / 2])
      .filter(([r, c]) => r >= 1 && c >= 1 && r <= height - 2 && c <= width - 2 && grid[r][c] === '#');
    if (!options.length) {
      stack.pop();
      continue;
    }
    const [r, c, wallRow, wallCol] = pick(options);
    grid[wallRow][wallCol] = '.';
    grid[r][c] = '.';
    stack.push([r, c]);
  }
  for (let row = 1; row < height - 1; row++) {
    for (let col = 1; col < width - 1; col++) {
      if (grid[row][col] !== '#') continue;
      const joins = (grid[row][col - 1] === '.' && grid[row][col + 1] === '.') ||
        (grid[row - 1][col] === '.' && grid[row + 1][col] === '.');
      if (joins && random() < 0.15) grid[row][col] = '.';
    }
  }
}

export function generate(options = {}) {
  const { seed, width, height, guards = 0, coins = 1, keys = 0 } = options;
  const valid = Number.isInteger(seed) && seed >= 0 && seed <= 0xFFFFFFFF &&
    Object.entries({ width, height, guards, coins, keys }).every(([name, value]) =>
      Number.isInteger(value) && value >= BOUNDS[name][0] && value <= BOUNDS[name][1]);
  if (!valid) throw new RangeError('invalid generate options');
  const random = mulberry32(seed);
  const pick = (items) => items[Math.floor(random() * items.length)];
  for (let attempt = 0; attempt < 200; attempt++) {
    const grid = Array.from({ length: height }, () => Array(width).fill('#'));
    carve(grid, random, pick);
    const floor = grid.flatMap((row, r) => row.flatMap((tile, c) => tile === '.' ? [[r, c]] : []));
    if (floor.length < 2 + coins + keys * 2 + guards) continue;
    for (let index = floor.length - 1; index > 0; index--) {
      const swap = Math.floor(random() * (index + 1));
      [floor[index], floor[swap]] = [floor[swap], floor[index]];
    }
    const place = (tile) => {
      const [row, col] = floor.pop();
      grid[row][col] = tile;
    };
    place('@');
    place('E');
    for (let index = 0; index < coins; index++) place('$');
    for (let index = 0; index < keys; index++) {
      place('K');
      place('D');
    }
    for (let index = 0; index < guards; index++) place(pick(GUARDS));
    const map = parseMap(`!limit ${width * height * 2}\n${grid.map((row) => row.join('')).join('\n')}\n`);
    if (solve(map, { allCoins: true })) return formatMap(map);
  }
  throw new Error('could not generate a solvable map');
}
