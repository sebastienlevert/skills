import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { MoveError, createGame, play, render, run, step, trace } from '../tools/vault-run/engine.mjs';

const corridor = parseMap('!limit 20\n#######\n#@KD$E#\n#######\n');

test('walls and locked doors block but consume turns; keys open doors; coins and the win bonus score', () => {
  assert.deepEqual(play(corridor, 'WEEEE'), { status: 'won', reason: null, turns: 5, score: 25, keys: 0, coins: 1,
    position: [1, 5] });
  assert.deepEqual(play(corridor, 'weeee'), play(corridor, 'WEEEE'));
  assert.deepEqual(play(corridor, 'WEEEEWWW'), play(corridor, 'WEEEE'));
  assert.deepEqual(play(parseMap('######\n#@D.E#\n######\n'), 'EEE'),
    { status: 'playing', reason: null, turns: 3, score: 0, keys: 0, coins: 0, position: [1, 1] });
  assert.throws(() => play(corridor, 'EXE'), (error) => error instanceof MoveError && /invalid move 'X' at 2/.test(error.message));
  const first = step(createGame(corridor), 'E');
  assert.deepEqual(first.events, ['player moved to 1,2', 'key collected at 1,2']);
  assert.equal(first.state.keys, 1);
});

test('turn limits end the game unless the exit is reached on the final turn', () => {
  assert.deepEqual(play(parseMap('!limit 3\n#######\n#@...E#\n#######\n'), 'WWW'),
    { status: 'lost', reason: 'limit', turns: 3, score: 0, keys: 0, coins: 0, position: [1, 1] });
  assert.deepEqual(play(parseMap('!limit 4\n#######\n#@...E#\n#######\n'), 'EEEE'),
    { status: 'won', reason: null, turns: 4, score: 0, keys: 0, coins: 0, position: [1, 5] });
});

test('guards move in reading order of current positions, reverse when blocked and walk over items', () => {
  const meeting = parseMap('!limit 50\n#######\n#>...<#\n#.###.#\n#@###E#\n#######\n');
  assert.equal(render(run(meeting, '....')),
    '#######\n#.<..<#\n#.###.#\n#@###E#\n#######\nstatus=playing turns=4 score=0 keys=0 coins=0');
  const items = parseMap('#######\n#>K$D.#\n#@...E#\n#######\n');
  assert.equal(render(run(items, '.....')),
    '#######\n#<K$D.#\n#@...E#\n#######\nstatus=playing turns=5 score=0 keys=0 coins=0');
  const crossing = parseMap('######\n#..v.#\n#>...#\n#@..E#\n######\n');
  assert.deepEqual(trace(crossing, '..'), [
    'turn 1: player waited; guard 1 moved to 2,3; guard 2 moved to 2,2',
    'turn 2: player waited; guard 2 reversed to W; guard 1 moved to 3,3',
  ]);
  assert.equal(render(run(crossing, '..')),
    '######\n#....#\n#.<..#\n#@.vE#\n######\nstatus=playing turns=2 score=0 keys=0 coins=0');
});

test('players are caught by walking into a guard or by a guard moving onto them', () => {
  assert.deepEqual(play(parseMap('######\n#@>.E#\n######\n'), 'E'),
    { status: 'lost', reason: 'caught', turns: 1, score: 0, keys: 0, coins: 0, position: [1, 2] });
  assert.deepEqual(trace(parseMap('######\n#@>.E#\n######\n'), 'E'), ['turn 1: player moved to 1,2; caught at 1,2']);
  const chased = parseMap('######\n#@.<E#\n######\n');
  assert.equal(render(run(chased, '..')), '######\n#X..E#\n######\nstatus=lost turns=2 score=0 keys=0 coins=0 reason=caught');
  assert.deepEqual(trace(chased, '..'), ['turn 1: player waited; guard 1 moved to 1,2',
    'turn 2: player waited; guard 1 moved to 1,1; caught at 1,1']);
});

test('teleporters move the player to their partner unless a guard stands there', () => {
  const portal = parseMap('!limit 20\n#########\n#@1.#.1E#\n#########\n');
  assert.equal(render(run(portal, '')), '#########\n#@1.#.1E#\n#########\nstatus=playing turns=0 score=0 keys=0 coins=0');
  assert.deepEqual(play(portal, 'EE'), { status: 'won', reason: null, turns: 2, score: 18, keys: 0, coins: 0,
    position: [1, 7] });
  assert.deepEqual(trace(portal, 'EE'), ['turn 1: player moved to 1,2; teleported to 1,6',
    'turn 2: player moved to 1,7; won']);
  const guarded = parseMap('!limit 20\n##########\n#@1.#.1<E#\n##########\n');
  assert.deepEqual(trace(guarded, '.E.'), [
    'turn 1: player waited; guard 1 moved to 1,6',
    'turn 2: player moved to 1,2; teleport blocked at 1,6; guard 1 moved to 1,5',
    'turn 3: player waited; guard 1 reversed to E',
  ]);
  assert.deepEqual(play(guarded, '.E.').position, [1, 2]);
});

test('traces report door, key, coin, limit and end-of-game events exactly', () => {
  assert.deepEqual(trace(corridor, 'WEEEEW'), [
    'turn 1: player blocked',
    'turn 2: player moved to 1,2; key collected at 1,2',
    'turn 3: door opened at 1,3; player moved to 1,3',
    'turn 4: player moved to 1,4; coin collected at 1,4',
    'turn 5: player moved to 1,5; won',
  ]);
  assert.deepEqual(trace(parseMap('!limit 2\n#####\n#@.E#\n#####\n'), 'WWW'),
    ['turn 1: player blocked', 'turn 2: player blocked; limit reached']);
  assert.deepEqual(trace(parseMap('!limit 50\n#######\n#>...<#\n#.###.#\n#@###E#\n#######\n'), '..'), [
    'turn 1: player waited; guard 1 moved to 1,2; guard 2 moved to 1,4',
    'turn 2: player waited; guard 1 moved to 1,3; guard 2 reversed to E',
  ]);
});
