// Static analysis that ignores guards, keys and the turn limit.
import { SHADOW, isTeleporter } from './map.mjs';

const DIRECTIONS = { N: [-1, 0], E: [0, 1], S: [1, 0], W: [0, -1] };
const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };

export function analyze(map) {
  const { tiles, width, height, player, guards, teleporters } = map;
  const key = (row, col) => `${row},${col}`;
  const open = (row, col) => row >= 0 && col >= 0 && row < height && col < width && tiles[row][col] !== '#';
  const reachable = new Set([key(...player)]);
  const distance = new Map([[key(...player), 0]]);
  const queue = [player];
  while (queue.length) {
    const [row, col] = queue.shift();
    const steps = distance.get(key(row, col));
    for (const [dr, dc] of Object.values(DIRECTIONS)) {
      const target = [row + dr, col + dc];
      if (!open(...target)) continue;
      let arrival = target;
      const tile = tiles[target[0]][target[1]];
      if (isTeleporter(tile)) {
        reachable.add(key(...target));
        const [first, second] = teleporters[tile];
        arrival = first[0] === target[0] && first[1] === target[1] ? second : first;
      }
      if (distance.has(key(...arrival))) continue;
      distance.set(key(...arrival), steps + 1);
      reachable.add(key(...arrival));
      queue.push(arrival);
    }
  }
  const positions = (tile) => tiles.flatMap((row, r) => [...row].flatMap((value, c) => value === tile ? [[r, c]] : []));
  const unreachable = (tile) => positions(tile).filter((position) => !reachable.has(key(...position)));
  const reachableCount = (tile) => positions(tile).length - unreachable(tile).length;
  const blocked = (row, col) => !(row >= 0 && col >= 0 && row < height && col < width) ||
    ['#', 'D'].includes(tiles[row][col]);
  const exits = positions('E').filter((position) => distance.has(key(...position)))
    .map((position) => distance.get(key(...position)));
  const report = {
    reachable: reachable.size,
    unreachableCoins: unreachable('$'),
    unreachableKeys: unreachable('K'),
    unreachableExits: unreachable('E'),
    keyDeficit: Math.max(0, reachableCount('D') - reachableCount('K')),
    idleGuards: guards.flatMap((guard, index) => {
      const [fr, fc] = DIRECTIONS[guard.dir];
      const [br, bc] = DIRECTIONS[OPPOSITE[guard.dir]];
      return blocked(guard.row + fr, guard.col + fc) && blocked(guard.row + br, guard.col + bc) ? [index + 1] : [];
    }),
    shortestExit: exits.length ? Math.min(...exits) : null,
  };
  if (map.rules !== 2) return report;
  const sight = new Set();
  for (const guard of guards) {
    const [dr, dc] = DIRECTIONS[guard.dir];
    for (let row = guard.row + dr, col = guard.col + dc; !blocked(row, col); row += dr, col += dc) {
      sight.add(key(row, col));
    }
  }
  const watched = tiles.flatMap((row, r) => [...row].flatMap((tile, c) =>
    tile !== SHADOW && sight.has(key(r, c)) && reachable.has(key(r, c)) ? [[r, c]] : []));
  return { ...report, watched, shadows: reachableCount(SHADOW) };
}
