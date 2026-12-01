import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapError, parseMap, play, render, run, solve } from '../tools/vault-run/engine.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'tools', 'vault-run', 'cli.mjs');
const corridor = '!limit 20\n#######\n#@KD$E#\n#######\n';

function withMap(t, text) {
  const directory = mkdtempSync(join(tmpdir(), 'vault-run-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'map.txt');
  writeFileSync(file, text);
  return file;
}
const vault = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('maps parse comments, directives, BOM and CRLF into a grid with guards removed', () => {
  const map = parseMap('\uFEFF; title\r\n!limit 12\r\n\r\n#####\r\n#@>E#\r\n#####\r\n');
  assert.equal(map.width, 5);
  assert.equal(map.height, 3);
  assert.equal(map.limit, 12);
  assert.deepEqual(map.player, [1, 1]);
  assert.deepEqual(map.guards, [{ row: 1, col: 2, dir: 'E' }]);
  assert.deepEqual(map.tiles, ['#####', '#..E#', '#####']);
  assert.equal(parseMap('###\n#@E\n').limit, 200);
});

test('invalid maps report every problem with line and column', (t) => {
  const text = '!limit zero\n!speed 3\n#####\n#@x@#\n####\n';
  assert.throws(() => parseMap(text), (error) => error instanceof MapError && error.errors.length === 6);
  const result = vault('validate', withMap(t, text));
  assert.equal(result.status, 2);
  for (const message of ['error: line 1: limit must be a positive integer', "error: line 2: unknown directive 'speed'",
    "error: line 4 col 3: unknown tile 'x'", 'error: line 5: row width 4 differs from 5',
    'error: map needs exactly one @ (found 2)', 'error: map needs at least one E']) {
    assert.ok(result.stderr.includes(message), `${message}\n${result.stderr}`);
  }
  const ok = vault('validate', withMap(t, corridor));
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), 'ok 7x3 guards=0 coins=1 keys=1 doors=1');
});

test('walls and locked doors block but consume turns; keys open doors; coins and the win bonus score', () => {
  const map = parseMap(corridor);
  assert.deepEqual(play(map, 'WEEEE'), { status: 'won', reason: null, turns: 5, score: 25, keys: 0, coins: 1,
    position: [1, 5] });
  assert.deepEqual(play(map, 'weeee'), play(map, 'WEEEE'));
  assert.deepEqual(play(map, 'WEEEEWWW'), play(map, 'WEEEE'));
  const locked = parseMap('######\n#@D.E#\n######\n');
  assert.deepEqual(play(locked, 'EEE'), { status: 'playing', reason: null, turns: 3, score: 0, keys: 0, coins: 0,
    position: [1, 1] });
  assert.throws(() => play(map, 'EXE'), /invalid move 'X' at 2/);
});

test('turn limits end the game unless the exit is reached on the final turn', () => {
  assert.deepEqual(play(parseMap('!limit 3\n#######\n#@...E#\n#######\n'), 'WWW'),
    { status: 'lost', reason: 'limit', turns: 3, score: 0, keys: 0, coins: 0, position: [1, 1] });
  assert.deepEqual(play(parseMap('!limit 4\n#######\n#@...E#\n#######\n'), 'EEEE'),
    { status: 'won', reason: null, turns: 4, score: 0, keys: 0, coins: 0, position: [1, 5] });
});

test('guards patrol in reading order, reverse when blocked and walk over keys and coins', () => {
  const meeting = parseMap('!limit 50\n#######\n#>...<#\n#.###.#\n#@###E#\n#######\n');
  assert.equal(render(run(meeting, '....')),
    '#######\n#.<..<#\n#.###.#\n#@###E#\n#######\nstatus=playing turns=4 score=0 keys=0 coins=0');
  const items = parseMap('#######\n#>K$D.#\n#@...E#\n#######\n');
  assert.equal(render(run(items, '.....')),
    '#######\n#<K$D.#\n#@...E#\n#######\nstatus=playing turns=5 score=0 keys=0 coins=0');
});

test('players are caught by walking into a guard or by a guard moving onto them', () => {
  assert.deepEqual(play(parseMap('######\n#@>.E#\n######\n'), 'E'),
    { status: 'lost', reason: 'caught', turns: 1, score: 0, keys: 0, coins: 0, position: [1, 2] });
  assert.equal(render(run(parseMap('######\n#@.<E#\n######\n'), '..')),
    '######\n#X..E#\n######\nstatus=lost turns=2 score=0 keys=0 coins=0 reason=caught');
});

test('solve returns the shortest winning sequence with N, E, S, W, wait tie-breaking', (t) => {
  assert.equal(solve(parseMap(corridor)), 'EEEE');
  assert.equal(solve(parseMap('####\n#@.#\n#.E#\n####\n')), 'ES');
  const crossing = parseMap('!limit 30\n#######\n###^###\n#@...E#\n###.###\n#######\n');
  assert.deepEqual(play(crossing, 'EEEE'), { status: 'lost', reason: 'caught', turns: 2, score: 0, keys: 0, coins: 0,
    position: [2, 3] });
  assert.equal(solve(crossing), 'NNEEEE');
  assert.equal(play(crossing, 'NNEEEE').status, 'won');
  assert.equal(solve(parseMap('#####\n#@#E#\n#####\n')), null);
  const blocked = vault('solve', withMap(t, '#####\n#@#E#\n#####\n'));
  assert.equal(blocked.status, 3);
  assert.equal(blocked.stdout.trim(), 'unsolvable');
});

test('the CLI plays, renders and reports usage, read and move errors with stable exit codes', (t) => {
  const file = withMap(t, corridor);
  const played = vault('play', file, '--moves', 'WEEEE');
  assert.equal(played.status, 0);
  assert.equal(played.stdout.trim(),
    '{"status":"won","reason":null,"turns":5,"score":25,"keys":0,"coins":1,"position":[1,5]}');
  const rendered = vault('render', file, '--moves', 'WEEEE');
  assert.equal(rendered.status, 0);
  assert.equal(rendered.stdout.trim(), '#######\n#....@#\n#######\nstatus=won turns=5 score=25 keys=0 coins=1');
  assert.equal(vault('render', file).stdout.trim(),
    '#######\n#@KD$E#\n#######\nstatus=playing turns=0 score=0 keys=0 coins=0');
  const solved = vault('solve', file);
  assert.equal(solved.status, 0);
  assert.equal(solved.stdout.trim(), 'EEEE');
  for (const args of [[], ['fly', file], ['play'], ['solve', file, '--moves', 'E'], ['play', file, '--moves']]) {
    const result = vault(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^usage: vault-run <validate\|play\|render\|solve> <map> \[--moves <sequence>\]/);
  }
  const missing = vault('play', join(tmpdir(), 'vault-run-missing-map.txt'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^error: cannot read /);
  const invalid = vault('play', file, '--moves', 'NXS');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr.trim(), "error: invalid move 'X' at 2");
});

test('bundled sample maps validate and their solutions win', () => {
  const directory = join(root, 'tools', 'vault-run', 'maps');
  const maps = readdirSync(directory).filter((name) => name.endsWith('.txt'));
  assert.ok(maps.length >= 2);
  for (const name of maps) {
    const file = join(directory, name);
    assert.equal(vault('validate', file).status, 0, name);
    const solved = vault('solve', file);
    assert.equal(solved.status, 0, name);
    assert.equal(JSON.parse(vault('play', file, '--moves', solved.stdout.trim()).stdout).status, 'won', name);
  }
});

test('the CLI is documented and exposed as an npm script', () => {
  const readme = join(root, 'tools', 'vault-run', 'README.md');
  assert.ok(existsSync(readme));
  const text = readFileSync(readme, 'utf8');
  for (const term of ['validate', 'play', 'render', 'solve', '!limit']) assert.ok(text.includes(term), term);
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['vault-run'], 'node tools/vault-run/cli.mjs');
});
