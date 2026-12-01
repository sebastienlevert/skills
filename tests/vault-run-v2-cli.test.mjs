import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'tools', 'vault-run', 'cli.mjs');
const stealth = '!limit 30\n!rules 2\n!alarm 5\n#########\n#>..@$~E#\n#########\n';
const vault = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'vault-run-v2-cli-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (name, text) => {
    const file = join(directory, name);
    writeFileSync(file, text);
    return file;
  };
}

test('validate, play, render and trace report rules 2 state', (t) => {
  const file = workspace(t)('stealth.txt', stealth);
  assert.equal(vault('validate', file).stdout.trim(),
    'ok 9x3 guards=1 coins=1 keys=0 doors=0 teleporters=0 rules=2 alarm=5 shadows=1');
  assert.equal(vault('play', file, '--moves', 'EEE').stdout.trim(),
    '{"status":"won","reason":null,"turns":3,"score":27,"keys":0,"coins":1,"position":[1,7],"alarm":1}');
  assert.equal(vault('render', file, '--moves', 'EE').stdout.trim(),
    '#########\n#..>..@E#\n#########\nstatus=playing turns=2 score=10 keys=0 coins=1 alarm=1/5');
  assert.equal(vault('trace', file, '--moves', 'EE').stdout.trim(), 'turn 1: player moved to 1,5; ' +
    'coin collected at 1,5; guard 1 moved to 1,2; guard 1 spotted player\nturn 2: player moved to 1,6; ' +
    'guard 1 moved to 1,3');
  const invalid = vault('validate', workspace(t)('bad.txt', '!rules 9\n!alarm x\n#####\n#@~E#\n#####\n'));
  assert.equal(invalid.status, 2);
  assert.deepEqual(invalid.stderr.trim().split('\n').sort(), ['error: line 1: rules must be 1 or 2',
    'error: line 2: alarm must be a positive integer', "error: line 4 col 3: unknown tile '~'"]);
});

test('solve --ghost, analyze and generate --rules/--shadows expose rules 2', (t) => {
  const write = workspace(t);
  const file = write('stealth.txt', stealth);
  assert.equal(vault('solve', file).stdout.trim(), 'EEE');
  const ghost = vault('solve', file, '--ghost');
  assert.equal(ghost.status, 3);
  assert.equal(ghost.stdout.trim(), 'unsolvable');
  const ledge = write('ledge.txt', '!limit 30\n!rules 2\n!alarm 2\n#########\n#<E..#..#\n#.#.@~..#\n##~.#..##\n' +
    '####....#\n#########\n');
  assert.equal(vault('solve', ledge, '--ghost', '--all-coins').stdout.trim(), 'ENNNNWNWW');
  assert.deepEqual(JSON.parse(vault('analyze', file).stdout), { reachable: 7, unreachableCoins: [], unreachableKeys: [],
    unreachableExits: [], keyDeficit: 0, idleGuards: [], shortestExit: 3,
    watched: [[1, 2], [1, 3], [1, 4], [1, 5], [1, 7]], shadows: 1 });
  const generated = vault('generate', '--seed', '3', '--size', '9x7', '--rules', '2', '--shadows', '2', '--guards', '1');
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /^!limit 126\n!rules 2\n!alarm 3\n#########\n/);
  assert.equal(generated.stdout.split('~').length - 1, 2);
  assert.equal(vault('solve', write('generated.txt', generated.stdout), '--all-coins', '--ghost').status, 0);
  for (const args of [['--shadows', '2'], ['--rules', '3'], ['--rules', 'two']]) {
    const invalid = vault('generate', '--seed', '3', '--size', '9x7', ...args);
    assert.equal(invalid.status, 1, args.join(' '));
    assert.equal(invalid.stderr.trim(), 'error: invalid generate options');
  }
});

test('record writes version 2 replays for rules 2 and migrate upgrades version 1 replays', (t) => {
  const write = workspace(t);
  const file = write('stealth.txt', stealth);
  const recorded = vault('record', file, '--moves', 'eee');
  assert.equal(recorded.status, 0);
  const replay = JSON.parse(recorded.stdout);
  assert.deepEqual(Object.keys(replay), ['version', 'rules', 'map', 'moves', 'result']);
  assert.equal(replay.result.alarm, 1);
  assert.equal(vault('verify', file, write('ok.json', recorded.stdout)).stdout.trim(), 'verified');
  const tampered = vault('verify', file, write('bad.json', JSON.stringify({ ...replay, rules: 1 })));
  assert.equal(tampered.status, 4);
  assert.equal(tampered.stderr.trim(), 'error: rules mismatch: replay uses rules 1 but map uses rules 2');
  const classic = write('classic.txt', '!limit 20\n#######\n#@KD$E#\n#######\n');
  const legacy = write('legacy.json', vault('record', classic, '--moves', 'WEEEE').stdout);
  const original = JSON.parse(readFileSync(legacy, 'utf8'));
  assert.equal(original.version, 1);
  const migrated = vault('migrate', legacy);
  assert.equal(migrated.status, 0);
  assert.equal(migrated.stdout, `${JSON.stringify({ version: 2, rules: 1, map: original.map, moves: 'WEEEE',
    result: original.result })}\n`);
  assert.equal(JSON.parse(migrated.stdout).result.score, 25);
  assert.equal(vault('verify', classic, write('upgraded.json', migrated.stdout)).stdout.trim(), 'verified');
  const unsupported = vault('migrate', write('future.json', '{"version":3}'));
  assert.equal(unsupported.status, 4);
  assert.equal(unsupported.stderr.trim(), 'error: unsupported replay version');
  const unreadable = vault('migrate', write('broken.json', '{'));
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /^error: cannot read replay /);
  for (const args of [['migrate'], ['migrate', legacy, legacy], ['migrate', legacy, '--moves', 'E'],
    ['solve', file, '--ghost=yes']]) {
    const usage = vault(...args);
    assert.equal(usage.status, 1, args.join(' '));
    assert.equal(usage.stderr.trim(), 'usage: vault-run <command> [options]; commands: validate, play, render, trace, ' +
      'solve, analyze, generate, record, verify, migrate');
  }
});

test('a bundled rules 2 sample can be cleared unseen with every coin, and the README covers rules 2', () => {
  const directory = join(root, 'tools', 'vault-run', 'maps');
  const stealthy = readdirSync(directory).filter((name) => name.endsWith('.txt')).filter((name) => {
    const validated = vault('validate', join(directory, name)).stdout;
    return /rules=2 alarm=\d+ shadows=[1-9]/.test(validated) && /guards=[1-9]/.test(validated);
  });
  assert.ok(stealthy.length >= 1);
  for (const name of stealthy) {
    const file = join(directory, name);
    const solved = vault('solve', file, '--all-coins', '--ghost');
    assert.equal(solved.status, 0, name);
    const result = JSON.parse(vault('play', file, '--moves', solved.stdout.trim()).stdout);
    assert.equal(result.status, 'won', name);
    assert.equal(result.alarm, 0, name);
    assert.equal(result.coins, Number(vault('validate', file).stdout.match(/coins=(\d+)/)[1]), name);
  }
  const readme = readFileSync(join(root, 'tools', 'vault-run', 'README.md'), 'utf8');
  for (const term of ['!rules', '!alarm', '~', 'shadow', 'spotted', 'alarm tripped', '--ghost', '--rules',
    '--shadows', 'migrate', 'version 2']) {
    assert.ok(readme.includes(term), term);
  }
});
