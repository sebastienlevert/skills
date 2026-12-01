// Breadth-first solver over full game states.
import { countTiles } from './map.mjs';
import { MOVE_ORDER, createGame, step } from './engine.mjs';

const stateKey = (state) => JSON.stringify([state.player, state.keys, state.alarm,
  state.tiles.map((row) => row.join('')), state.guards.map((guard) => [guard.row, guard.col, guard.dir])]);

export function solve(map, { allCoins = false, ghost = false } = {}) {
  const total = countTiles(map, '$');
  const start = createGame(map);
  const seen = new Set([stateKey(start)]);
  let frontier = [{ state: start, path: '' }];
  while (frontier.length) {
    const next = [];
    for (const { state, path } of frontier) {
      for (const move of MOVE_ORDER) {
        const after = step(state, move).state;
        if (after.status === 'won') {
          if (!allCoins || after.coins === total) return path + move;
          continue;
        }
        if (after.status !== 'playing' || (ghost && after.alarm > 0)) continue;
        const key = stateKey(after);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ state: after, path: path + move });
      }
    }
    frontier = next;
  }
  return null;
}
