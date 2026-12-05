import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initializeToolkit } from '../skills/init/scripts/init.mjs';

const template = readFileSync(new URL('../skills/init/assets/AGENTS.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const repoTemplate = readFileSync(new URL('../skills/init/assets/AGENTS.repo.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const script = fileURLToPath(new URL('../skills/init/scripts/init.mjs', import.meta.url));

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-init-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function git(directory, args) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  const result = spawnSync('git', ['-C', directory, '-c', `core.hooksPath=${join(directory, '.git', 'hooks')}`, ...args], {
    env, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
}

function repository(t) {
  const directory = fixture(t);
  git(directory, ['init', '--quiet', '--template=']);
  return directory;
}

test('repo initialization creates engineering guidance at the verified root and repeats unchanged', (t) => {
  const directory = repository(t);
  const path = join(directory, 'AGENTS.md');
  assert.equal(initializeToolkit(directory, { repo: true }).created, true);
  const actual = readFileSync(path, 'utf8');
  assert.equal(actual, repoTemplate);
  assert.match(actual, /plan-issue[\s\S]*focused[\s\S]*functional[\s\S]*Closes #ID/i);
  assert.match(actual, /complete plan comment on the original issue/);
  assert.doesNotMatch(actual, /execution-plan issue|full-body receipt/);
  assert.match(actual, /`glossary`[\s\S]*read-only/);
  assert.match(actual, /`clarify`[\s\S]*confirm the brief/);
  assert.doesNotMatch(actual, /`paper`|`research-brief`|`video`|`pensieve`|`workiq`/);
  assert.equal(initializeToolkit(directory, { repo: true }).changed, false);
  assert.deepEqual(readdirSync(directory).sort(), ['.git', 'AGENTS.md']);
});

test('repo initialization appends while preserving exact existing bytes, BOM, newlines and older blocks', (t) => {
  const directory = repository(t);
  const path = join(directory, 'AGENTS.md');
  for (const original of [
    '# Owner instructions without a trailing newline',
    '\uFEFF# Owner instructions\r\n\r\nKeep this policy.\r\n',
    '# Mixed newlines\nKeep this line.\r\n',
    '<!-- workloom:start -->\nOwner-managed workspace block.\n<!-- workloom:end -->\n',
    '<!-- personal-toolkit:start -->\nLegacy rules.\n<!-- personal-toolkit:end -->\n',
  ]) {
    const bytes = Buffer.from(original);
    writeFileSync(path, bytes);
    assert.equal(initializeToolkit(directory, { repo: true }).changed, true);
    const actual = readFileSync(path);
    assert.deepEqual(actual.subarray(0, bytes.length), bytes);
    assert.equal(actual.toString('utf8').split('<!-- workloom:repo:start -->').length, 2);
    if (original.includes('\r\n')) {
      assert(actual.toString('utf8').endsWith(repoTemplate.replace(/\n/g, '\r\n')));
    }
    assert.equal(initializeToolkit(directory, { repo: true }).changed, false);
    assert.deepEqual(readFileSync(path), actual);
  }
});

test('repo initialization never refreshes an existing repository block or owner edits', (t) => {
  const directory = repository(t);
  const path = join(directory, 'AGENTS.md');
  const original = '\uFEFF# Owner prefix\r\n<!-- workloom:repo:start -->\r\nApproved older instructions.\r\n<!-- workloom:repo:end -->\r\n# Owner suffix\r\n';
  writeFileSync(path, original);
  assert.equal(initializeToolkit(directory, { repo: true, dryRun: true }).changed, false);
  assert.equal(initializeToolkit(directory, { repo: true }).changed, false);
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('repo initialization rejects malformed repository markers without modifying the file', (t) => {
  const directory = repository(t);
  const path = join(directory, 'AGENTS.md');
  for (const original of [
    '<!-- workloom:repo:start -->\nMissing end.\n',
    '<!-- workloom:repo:end -->\n<!-- workloom:repo:start -->\n',
    '<!-- workloom:repo:start -->\n<!-- workloom:repo:start -->\n<!-- workloom:repo:end -->\n',
    'Inline <!-- workloom:repo:start -->\n<!-- workloom:repo:end -->\n',
  ]) {
    writeFileSync(path, original);
    assert.throws(() => initializeToolkit(directory, { repo: true }), /malformed or duplicate repository markers/);
    assert.equal(readFileSync(path, 'utf8'), original);
  }
});

test('repo initialization rejects non-Git, nested and bare targets before writing', (t) => {
  const plain = fixture(t);
  assert.throws(() => initializeToolkit(plain, { repo: true }), /Git checkout root/);
  assert.deepEqual(readdirSync(plain), []);
  const directory = repository(t);
  const child = join(directory, 'child');
  mkdirSync(child);
  assert.throws(() => initializeToolkit(child, { repo: true }), /Git checkout root/);
  assert.deepEqual(readdirSync(child), []);
  const bare = fixture(t);
  git(bare, ['init', '--bare', '--quiet', '--template=']);
  assert.throws(() => initializeToolkit(bare, { repo: true }), /Git checkout root/);
  assert(!readdirSync(bare).includes('AGENTS.md'));
});

test('repo initialization accepts a linked task-worktree root with a git file', (t) => {
  const parent = fixture(t);
  const main = join(parent, 'main');
  const task = join(parent, 'task');
  mkdirSync(main);
  git(main, ['init', '--quiet', '--template=']);
  git(main, ['-c', 'user.name=Workloom Test', '-c', 'user.email=workloom-test@example.test',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '--quiet', '-m', 'Fixture']);
  git(main, ['worktree', 'add', '--quiet', '-b', 'task', task]);
  assert.match(readFileSync(join(task, '.git'), 'utf8'), /^gitdir:/);
  assert.equal(initializeToolkit(task, { repo: true }).created, true);
  assert.equal(readFileSync(join(task, 'AGENTS.md'), 'utf8'), repoTemplate);
  assert(!readdirSync(main).includes('AGENTS.md'));
});

test('repo CLI dry-run, apply, repeat and invalid options preserve the selected target', (t) => {
  const directory = repository(t);
  const path = join(directory, 'AGENTS.md');
  const original = Buffer.from('# Keep all existing rules\r\n');
  writeFileSync(path, original);
  const run = (args) => spawnSync(process.execPath, [script, ...args], { cwd: directory, encoding: 'utf8' });
  const preview = run(['--repo', directory, '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Would append/);
  assert.deepEqual(readFileSync(path), original);
  const apply = run([directory, '--repo']);
  assert.equal(apply.status, 0, apply.stderr);
  assert.match(apply.stdout, /Completed: append/);
  const actual = readFileSync(path);
  assert.deepEqual(actual.subarray(0, original.length), original);
  assert.match(actual.toString('utf8'), /This repository uses Workloom/);
  const repeat = run([directory, '--repo']);
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.match(repeat.stdout, /leave unchanged/);
  for (const args of [['--repo'], [directory, '--repo', '--repo'], [directory, '--unknown']]) {
    const invalid = run(args);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Usage:/);
    assert.deepEqual(readFileSync(path), actual);
  }
});

test('creates the workspace entry point and repeats without changing it', (t) => {
  const directory = fixture(t);
  assert.equal(initializeToolkit(directory).created, true);
  const path = join(directory, 'AGENTS.md');
  assert.equal(readFileSync(path, 'utf8'), template);
  assert.equal(initializeToolkit(directory).changed, false);
  assert.deepEqual(readdirSync(directory), ['AGENTS.md']);
});

test('preserves unmarked instructions, BOM, CRLF and local registry data', (t) => {
  const directory = fixture(t);
  const path = join(directory, 'AGENTS.md');
  const original = '# Local instructions\r\n\r\n## Registry\r\n| private-repo | local-path |\r\n';
  writeFileSync(path, '\uFEFF' + original);
  initializeToolkit(directory);
  const actual = readFileSync(path, 'utf8');
  assert(actual.startsWith('\uFEFF<!-- workloom:start -->\r\n'));
  assert(actual.endsWith(original));
  assert.equal(initializeToolkit(directory).changed, false);
});

test('refreshes only the managed block and leaves child repositories untouched', (t) => {
  const directory = fixture(t);
  const path = join(directory, 'AGENTS.md');
  const before = '# Local prefix\n\n';
  const after = '\n\n## Local registry\nKeep every row.\n';
  writeFileSync(path, before + '<!-- workloom:start -->\nOld routing\n<!-- workloom:end -->' + after);
  const child = join(directory, 'child-repo');
  mkdirSync(child);
  writeFileSync(join(child, 'AGENTS.md'), 'Child-specific rules.\n');
  initializeToolkit(directory);
  assert.equal(readFileSync(path, 'utf8'), before + template.trimEnd() + after);
  assert.equal(readFileSync(join(child, 'AGENTS.md'), 'utf8'), 'Child-specific rules.\n');
  assert.equal(initializeToolkit(directory).changed, false);
});

test('dry run previews creation and refresh without filesystem changes', (t) => {
  const directory = fixture(t);
  assert.deepEqual(initializeToolkit(directory, { dryRun: true }), {
    path: join(directory, 'AGENTS.md'), changed: true, created: true,
  });
  assert.deepEqual(readdirSync(directory), []);
  const path = join(directory, 'AGENTS.md');
  writeFileSync(path, 'Keep these instructions.\n');
  assert.equal(initializeToolkit(directory, { dryRun: true }).changed, true);
  assert.equal(readFileSync(path, 'utf8'), 'Keep these instructions.\n');
});

test('upgrades a legacy workspace block in place, preserving local content and line endings', (t) => {
  const directory = fixture(t);
  const path = join(directory, 'AGENTS.md');
  const before = '\uFEFF# Local prefix\r\n\r\n';
  const after = '\r\n\r\n## Registry\r\nKeep every row.\r\n';
  const original = before + '<!-- personal-toolkit:start -->\r\nOld routing\r\n<!-- personal-toolkit:end -->' + after;
  writeFileSync(path, original);
  assert.equal(initializeToolkit(directory, { dryRun: true }).changed, true);
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(initializeToolkit(directory).changed, true);
  const expected = before + template.trimEnd().replace(/\n/g, '\r\n') + after;
  assert.equal(readFileSync(path, 'utf8'), expected);
  assert.equal(initializeToolkit(directory).changed, false);
  assert.deepEqual(readdirSync(directory), ['AGENTS.md']);
});

test('rejects malformed, reversed and duplicate markers without replacing content', (t) => {
  const directory = fixture(t);
  const path = join(directory, 'AGENTS.md');
  for (const original of [
    '<!-- personal-toolkit:start -->\nMissing end.\n',
    '<!-- personal-toolkit:end -->\n<!-- personal-toolkit:start -->\n',
    '<!-- personal-toolkit:start -->\n<!-- personal-toolkit:start -->\n<!-- personal-toolkit:end -->\n',
    'Inline <!-- personal-toolkit:start -->\n<!-- personal-toolkit:end -->\n',
    '<!-- workloom:start -->\nMissing end.\n',
    '<!-- workloom:end -->\n<!-- workloom:start -->\n',
    '<!-- workloom:start -->\n<!-- workloom:start -->\n<!-- workloom:end -->\n',
    '<!-- personal-toolkit:start -->\n<!-- workloom:end -->\n',
    '<!-- workloom:start -->\n<!-- personal-toolkit:end -->\n',
    '<!-- personal-toolkit:start -->\n<!-- personal-toolkit:end -->\n<!-- workloom:start -->\n<!-- workloom:end -->\n',
  ]) {
    writeFileSync(path, original);
    assert.throws(() => initializeToolkit(directory), /malformed or duplicate/);
    assert.equal(readFileSync(path, 'utf8'), original);
  }
  assert.deepEqual(readdirSync(directory), ['AGENTS.md']);
});

test('rejects implicit targets, non-files and non-UTF-8 content', (t) => {
  const directory = fixture(t);
  assert.throws(() => initializeToolkit(), /absolute existing/);
  assert.throws(() => initializeToolkit('relative-folder'), /absolute existing/);
  assert.throws(() => initializeToolkit(join(directory, 'missing')), /ENOENT/);
  const path = join(directory, 'AGENTS.md');
  mkdirSync(path);
  assert.throws(() => initializeToolkit(directory), /regular file/);
  rmdirSync(path);
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0])]) {
    writeFileSync(path, bytes);
    assert.throws(() => initializeToolkit(directory), /UTF-8 text/);
    assert.deepEqual(readFileSync(path), bytes);
  }
});

test('CLI requires an explicit target instead of modifying its current directory', (t) => {
  const directory = fixture(t);
  const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
  assert.deepEqual(readdirSync(directory), []);
});

test('refuses a linked AGENTS.md without changing the linked destination', (t) => {
  const directory = fixture(t);
  const destination = join(directory, 'original');
  mkdirSync(destination);
  writeFileSync(join(destination, 'keep.txt'), 'Preserve this destination.\n');
  symlinkSync(destination, join(directory, 'AGENTS.md'), 'junction');
  assert.throws(() => initializeToolkit(directory), /regular file/);
  assert.equal(readFileSync(join(destination, 'keep.txt'), 'utf8'), 'Preserve this destination.\n');
  assert.deepEqual(readdirSync(destination), ['keep.txt']);
});
