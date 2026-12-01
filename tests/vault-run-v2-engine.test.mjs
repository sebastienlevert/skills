import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMap } from '../tools/vault-run/map.mjs';
import { createGame, play, render, run, step, trace } from '../tools/vault-run/engine.mjs';

const doorway = '!limit 20\n#########\n#@KD...<#\n#E#######\n';
const crossing = '!limit 20\n#########\n#..v....#\n#.~....<#\n#@.....E#\n#########\n';

test('guards facing the player raise the alarm until it trips; locked doors block sight', () => {
  const map = parseMap(`!rules 2\n${doorway}`);
  assert.deepEqual(trace(map, 'EEWW'), [
    'turn 1: player moved to 1,2; key collected at 1,2; guard 1 moved to 1,6',
    'turn 2: door opened at 1,3; player moved to 1,3; guard 1 moved to 1,5; guard 1 spotted player',
    'turn 3: player moved to 1,2; guard 1 moved to 1,4; guard 1 spotted player',
    'turn 4: player moved to 1,1; guard 1 moved to 1,3; guard 1 spotted player; alarm tripped',
  ]);
  assert.deepEqual(play(map, 'EEWWE'), { status: 'lost', reason: 'spotted', turns: 4, score: 0, keys: 0, coins: 0,
    position: [1, 1], alarm: 3 });
  assert.equal(render(run(map, 'EEWW')),
    '#########\n#@.<....#\n#E#######\nstatus=lost turns=4 score=0 keys=0 coins=0 alarm=3/3 reason=spotted');
  assert.equal(render(run(map, '')),
    '#########\n#@KD...<#\n#E#######\nstatus=playing turns=0 score=0 keys=0 coins=0 alarm=0/3');
  const first = step(createGame(map), 'E');
  assert.equal(first.state.alarm, 0);
  assert.equal(step(first.state, 'E').state.alarm, 1);
});

test('rules 1 maps keep v1 turns, summaries and status lines', () => {
  const map = parseMap(doorway);
  assert.deepEqual(trace(map, 'EEWW'), [
    'turn 1: player moved to 1,2; key collected at 1,2; guard 1 moved to 1,6',
    'turn 2: door opened at 1,3; player moved to 1,3; guard 1 moved to 1,5',
    'turn 3: player moved to 1,2; guard 1 moved to 1,4',
    'turn 4: player moved to 1,1; guard 1 moved to 1,3',
  ]);
  assert.deepEqual(play(map, 'EEWW'), { status: 'playing', reason: null, turns: 4, score: 0, keys: 0, coins: 0,
    position: [1, 1] });
  assert.equal(render(run(map, 'EEWW')),
    '#########\n#@.<....#\n#E#######\nstatus=playing turns=4 score=0 keys=0 coins=0');
});

test('sightings follow guard numbers after every guard has moved, and capture beats sighting', () => {
  const map = parseMap(`!rules 2\n${crossing}`);
  assert.deepEqual(trace(map, 'ENE.'), [
    'turn 1: player moved to 3,2; guard 1 moved to 2,3; guard 2 moved to 2,6',
    'turn 2: player moved to 2,2; guard 1 moved to 3,3; guard 2 moved to 2,5',
    'turn 3: player moved to 2,3; guard 2 moved to 2,4; guard 1 reversed to N; guard 1 spotted player; ' +
      'guard 2 spotted player',
    'turn 4: player waited; guard 2 moved to 2,3; guard 1 reversed to S; caught at 2,3',
  ]);
  assert.deepEqual(play(map, 'ENE.'), { status: 'lost', reason: 'caught', turns: 4, score: 0, keys: 0, coins: 0,
    position: [2, 3], alarm: 2 });
  const tight = parseMap(`!rules 2\n!alarm 2\n${crossing}`);
  assert.equal(render(run(tight, 'ENE.')),
    '#########\n#.......#\n#.~@<...#\n#..^...E#\n#########\nstatus=lost turns=3 score=0 keys=0 coins=0 alarm=2/2 reason=spotted');
  const stacked = parseMap('!rules 2\n!alarm 9\n########\n#@..<.<#\n#E######\n');
  assert.deepEqual(trace(stacked, '.'),
    ['turn 1: player waited; guard 1 moved to 1,3; guard 2 moved to 1,5; guard 1 spotted player; guard 2 spotted player']);
});

test('shadows hide the player, sighting beats the limit and every sighting costs 10 bonus points', () => {
  const open = parseMap('!rules 2\n!alarm 5\n!limit 30\n#########\n#>..@$.E#\n#########\n');
  assert.deepEqual(trace(open, 'EEE'), [
    'turn 1: player moved to 1,5; coin collected at 1,5; guard 1 moved to 1,2; guard 1 spotted player',
    'turn 2: player moved to 1,6; guard 1 moved to 1,3; guard 1 spotted player',
    'turn 3: player moved to 1,7; won',
  ]);
  assert.deepEqual(play(open, 'EEE'), { status: 'won', reason: null, turns: 3, score: 17, keys: 0, coins: 1,
    position: [1, 7], alarm: 2 });
  assert.equal(play(parseMap('!rules 2\n!alarm 5\n!limit 20\n#########\n#>..@$.E#\n#########\n'), 'EEE').score, 10);
  const shaded = parseMap('!rules 2\n!alarm 5\n!limit 30\n#########\n#>..@$~E#\n#########\n');
  assert.deepEqual(trace(shaded, 'EE'), [
    'turn 1: player moved to 1,5; coin collected at 1,5; guard 1 moved to 1,2; guard 1 spotted player',
    'turn 2: player moved to 1,6; guard 1 moved to 1,3',
  ]);
  assert.deepEqual(play(shaded, 'EEE'), { status: 'won', reason: null, turns: 3, score: 27, keys: 0, coins: 1,
    position: [1, 7], alarm: 1 });
  assert.equal(render(run(shaded, 'EE')),
    '#########\n#..>..@E#\n#########\nstatus=playing turns=2 score=10 keys=0 coins=1 alarm=1/5');
  const lastTurn = parseMap('!rules 2\n!alarm 1\n!limit 1\n######\n#@..<#\n#E####\n######\n');
  assert.deepEqual(trace(lastTurn, '.'), ['turn 1: player waited; guard 1 moved to 1,3; guard 1 spotted player; alarm tripped']);
  assert.equal(play(lastTurn, '.').reason, 'spotted');
});
