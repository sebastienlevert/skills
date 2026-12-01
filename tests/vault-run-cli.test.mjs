import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'tools', 'vault-run', 'cli.mjs');
const corridor = '!limit 20\n#######\n#@KD$E#\n#######\n';
const vault = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'vault-run-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (name, text) => {
    const file = join(directory, name);
    writeFileSync(file, text);
    return file;
  };
}

test('validate, play, render and trace print exact results', (t) => {
  const file = workspace(t)('corridor.txt', corridor);
  assert.equal(vault('validate', file).stdout.trim(), 'ok 7x3 guards=0 coins=1 keys=1 doors=1 teleporters=0');
  const played = vault('play', file, '--moves', 'WEEEE');
  assert.equal(played.status, 0);
  assert.equal(played.stdout.trim(),
    '{"status":"won","reason":null,"turns":5,"score":25,"keys":0,"coins":1,"position":[1,5]}');
  assert.equal(vault('render', file, '--moves', 'WEEEE').stdout.trim(),
    '#######\n#....@#\n#######\nstatus=won turns=5 score=25 keys=0 coins=1');
  assert.equal(vault('render', file).stdout.trim(),
    '#######\n#@KD$E#\n#######\nstatus=playing turns=0 score=0 keys=0 coins=0');
  const traced = vault('trace', file, '--moves', 'WE');
  assert.equal(traced.status, 0);
  assert.equal(traced.stdout.trim(), 'turn 1: player blocked\nturn 2: player moved to 1,2; key collected at 1,2');
});

test('invalid maps exit 2 with every error', (t) => {
  const result = vault('validate', workspace(t)('bad.txt', '!limit zero\n#####\n#@x.#\n####\n'));
  assert.equal(result.status, 2);
  for (const message of ['error: line 1: limit must be a positive integer', "error: line 3 col 3: unknown tile 'x'",
    'error: line 4: row width 4 differs from 5', 'error: map needs at least one E']) {
    assert.ok(result.stderr.includes(message), `${message}\n${result.stderr}`);
  }
});

test('solve, analyze and generate expose their modules with stable exit codes', (t) => {
  const write = workspace(t);
  const detour = write('detour.txt', '#######\n#$.@.E#\n#######\n');
  assert.equal(vault('solve', detour).stdout.trim(), 'EE');
  assert.equal(vault('solve', detour, '--all-coins').stdout.trim(), 'WWEEEE');
  const sealed = vault('solve', write('sealed.txt', '#####\n#@#E#\n#####\n'));
  assert.equal(sealed.status, 3);
  assert.equal(sealed.stdout.trim(), 'unsolvable');
  const analysis = vault('analyze', write('idle.txt', '#######\n#@.D.$#\n###.###\n#K#>#E#\n#######\n'));
  assert.equal(analysis.status, 0);
  assert.deepEqual(JSON.parse(analysis.stdout), { reachable: 7, unreachableCoins: [], unreachableKeys: [[3, 1]],
    unreachableExits: [[3, 5]], keyDeficit: 1, idleGuards: [1], shortestExit: null });
  const generated = vault('generate', '--seed', '3', '--size', '9x7', '--coins', '1');
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /^!limit 126\n#########\n/);
  assert.equal(vault('generate', '--seed', '3', '--size', '9x7', '--coins', '1').stdout, generated.stdout);
  const solvedGenerated = vault('solve', write('generated.txt', generated.stdout), '--all-coins');
  assert.equal(solvedGenerated.status, 0);
  const invalid = vault('generate', '--seed', '3', '--size', '3x3');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr.trim(), 'error: invalid generate options');
});

test('record and verify replays, failing with exit 4 on tampering', (t) => {
  const write = workspace(t);
  const file = write('corridor.txt', corridor);
  const recorded = vault('record', file, '--moves', 'weeee');
  assert.equal(recorded.status, 0);
  const replay = JSON.parse(recorded.stdout);
  assert.equal(replay.moves, 'WEEEE');
  assert.equal(vault('verify', file, write('ok.json', recorded.stdout)).stdout.trim(), 'verified');
  const tampered = vault('verify', file, write('bad.json', JSON.stringify({ ...replay,
    result: { ...replay.result, score: 99 } })));
  assert.equal(tampered.status, 4);
  assert.equal(tampered.stderr.trim(), 'error: result.score expected 25 but replay says 99');
  const unreadable = vault('verify', file, write('broken.json', '{'));
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /^error: cannot read replay /);
});

test('usage, unreadable maps and invalid moves exit 1', (t) => {
  const file = workspace(t)('corridor.txt', corridor);
  for (const args of [[], ['fly', file], ['play'], ['trace', file], ['record', file], ['verify', file],
    ['solve', file, '--moves', 'E'], ['play', file, '--moves'], ['generate', '--size', '9x7']]) {
    const result = vault(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^usage: vault-run <command> \[options\]; commands: validate, play, render, trace, solve, analyze, generate, record, verify/);
  }
  const missing = vault('play', join(tmpdir(), 'vault-run-missing-map.txt'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^error: cannot read /);
  const invalid = vault('play', file, '--moves', 'NXS');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr.trim(), "error: invalid move 'X' at 2");
});

test('bundled sample maps validate, include guards and a teleporter, and win with every coin', () => {
  const directory = join(root, 'tools', 'vault-run', 'maps');
  const maps = readdirSync(directory).filter((name) => name.endsWith('.txt'));
  assert.ok(maps.length >= 3);
  const summaries = maps.map((name) => {
    const file = join(directory, name);
    const validated = vault('validate', file);
    assert.equal(validated.status, 0, name);
    const solved = vault('solve', file, '--all-coins');
    assert.equal(solved.status, 0, name);
    const result = JSON.parse(vault('play', file, '--moves', solved.stdout.trim()).stdout);
    assert.equal(result.status, 'won', name);
    assert.equal(result.coins, Number(validated.stdout.match(/coins=(\d+)/)[1]), name);
    return validated.stdout;
  });
  assert.ok(summaries.some((line) => /guards=[1-9]/.test(line)));
  assert.ok(summaries.some((line) => /teleporters=[1-9]/.test(line)));
});

test('the CLI is documented and exposed as an npm script', () => {
  const readme = join(root, 'tools', 'vault-run', 'README.md');
  assert.ok(existsSync(readme));
  const text = readFileSync(readme, 'utf8');
  for (const term of ['validate', 'play', 'render', 'trace', 'solve', 'analyze', 'generate', 'record', 'verify',
    '!limit', 'teleporter']) {
    assert.ok(text.includes(term), term);
  }
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['vault-run'], 'node tools/vault-run/cli.mjs');
});
