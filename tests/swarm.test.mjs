import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, mergeConfig, resolveModels } from '../skills/swarm/scripts/config.mjs';
import { bindTask, claimTask, initLedger, integrateTask, prepareTask, reconcileIntegration,
  releaseReservation, returnTask, statusOf, updateLedger, validatePlan } from '../skills/swarm/scripts/swarm.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../skills/swarm/scripts/swarm.mjs');
const catalog = [
  { id: 'gpt-6.1-sol', efforts: ['high', 'xhigh'] },
  { id: 'gpt-6.2-sol', efforts: ['high', 'xhigh'] },
  { id: 'gpt-6.2-sol-fast', efforts: ['high'] },
  { id: 'gpt-6.1-luna', efforts: ['high'] },
];
const task = (id, extra = {}) => ({ id, title: `Task ${id}`, outcome: `Complete ${id}`,
  role: 'implementation', dependsOn: [], readPaths: ['a.txt', 'b.txt'],
  writePaths: [`${id}.txt`], checks: [], ...extra });

function fixture(t, tasks = [task('a'), task('b')], config = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'workloom-swarm-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'checkout'); mkdirSync(root);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(root, 'init', '-b', 'feat/fixture');
  git(root, 'config', 'user.name', 'Swarm fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'a.txt'), 'a baseline\n'); writeFileSync(join(root, 'b.txt'), 'b baseline\n');
  const commit = (cwd, title = 'Fixture task') => {
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-m', title, '-m',
      'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\nCopilot-Session: acdd21bd-2b68-4676-905e-b94b51d08a52');
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const base = commit(root, 'Fixture baseline');
  const file = join(directory, 'state.json'), plan = { root, tasks };
  const state = initLedger(file, plan, mergeConfig(config), catalog);
  const prepare = (key) => {
    const claimed = claimTask(state, key);
    git(root, ...claimed.preparation.slice(1));
    const payload = prepareTask(state, key);
    bindTask(state, key, { agentId: `native-${key}`, source: 'Synthetic host receipt' });
    return { cwd: claimed.worktree.path, payload };
  };
  return { root, directory, file, state, git, commit, base, prepare, plan };
}

test('Sol/high lead and Luna/high workers resolve from catalog versions, not guessed names', () => {
  const models = resolveModels(mergeConfig(), catalog);
  assert.deepEqual(models.coordinator.request, { model: 'gpt-6.2-sol', reasoning_effort: 'high' });
  assert.deepEqual(models.implementation.request, { model: 'gpt-6.1-luna', reasoning_effort: 'high' });
  assert.equal(models.implementation.execution, 'requested_not_yet_reported');
  const numeric = resolveModels({}, [...catalog, { id: 'gpt-6.10-sol', efforts: ['high'] }]);
  assert.equal(numeric.coordinator.request.model, 'gpt-6.10-sol');
  assert.throws(() => resolveModels({ roles: { implementation: { model: 'gpt-6.2-luna' } } }, catalog), /unavailable/);
  assert.throws(() => resolveModels({ roles: { implementation: { effort: 'max' } } }, catalog), /unsupported/);
});

test('explicit/inherited role settings and personal/project/run precedence remain configurable', (t) => {
  const value = fixture(t);
  const user = join(value.directory, 'user.json'), repo = join(value.directory, 'repo.json');
  const run = join(value.directory, 'run.json');
  writeFileSync(user, JSON.stringify({ maxConcurrency: 8, roles: { review: { model: 'sol' } } }));
  writeFileSync(repo, JSON.stringify({ maxConcurrency: 3 }));
  writeFileSync(run, JSON.stringify({ maxConcurrency: 2, roles: { implementation: {
    model: 'inherit', effort: 'inherit', contextTier: 'inherit',
  } } }));
  const config = loadConfig(value.root, { userFile: user, repoFile: repo, configFile: run });
  assert.equal(config.maxConcurrency, 2);
  assert.deepEqual(resolveModels(config, catalog).implementation.request, {});
  assert.equal(resolveModels(config, catalog).review.request.model, 'gpt-6.2-sol');
  assert.throws(() => mergeConfig({ maxConcurrency: 0 }), /Invalid/);
  assert.throws(() => mergeConfig({ roles: { arbitrary: { model: 'sol' } } }), /Invalid/);
});

test('dependency cycles, unknown dependencies and overlapping edit regions fail before dispatch', () => {
  const plan = (tasks) => ({ root: 'fixture', tasks });
  assert.throws(() => validatePlan(plan([task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })])), /cycle/);
  assert.throws(() => validatePlan(plan([task('a', { dependsOn: ['missing'] })])), /Unknown/);
  assert.throws(() => validatePlan(plan([task('a', { writePaths: ['src/'] }),
    task('b', { writePaths: ['src/shared.ts'] })])), /overlapping/);
  assert.throws(() => validatePlan(plan([task('a', { writePaths: ['../outside'] })])), /Invalid/);
  assert.throws(() => validatePlan(plan([task('a', { role: 'review' })])), /Invalid/);
});

test('slots are reserved before launch and dependencies wait for accepted integration', (t) => {
  const value = fixture(t, [task('a'), task('b', { dependsOn: ['a'] })], { maxConcurrency: 1 });
  claimTask(value.state, 'a');
  assert.equal(statusOf(value.state).active, 1);
  assert.throws(() => claimTask(value.state, 'a'), /already/);
  assert.throws(() => claimTask(value.state, 'b'), /dependencies/);
  const a = value.state.tasks[0];
  value.git(value.root, 'worktree', 'add', '-b', a.worktree.branch, a.worktree.path, a.baseline);
  prepareTask(value.state, 'a'); bindTask(value.state, 'a', { agentId: 'native-a', source: 'Synthetic host' });
  writeFileSync(join(a.worktree.path, 'a.txt'), 'a changed\n');
  const commit = value.commit(a.worktree.path);
  returnTask(value.state, 'a', { agentId: 'native-a', status: 'completed', commit, summary: 'a implemented' });
  assert.throws(() => claimTask(value.state, 'b'), /dependencies/);
  integrateTask(value.state, 'a');
  claimTask(value.state, 'b');
  assert.equal(value.state.tasks[1].baseline, value.state.headSha);
});

test('unknown model/effort is transparent; reported mismatch keeps the slot until execution settles', (t) => {
  const value = fixture(t, [task('a'), task('b')], { maxConcurrency: 1 });
  const claim = claimTask(value.state, 'a');
  value.git(value.root, ...claim.preparation.slice(1));
  prepareTask(value.state, 'a');
  const bound = bindTask(value.state, 'a', { agentId: 'native-a', source: 'Synthetic host',
    model: 'wrong-model', effort: 'high' });
  assert.equal(bound.status, 'blocked');
  assert.equal(statusOf(value.state).active, 1);
  assert.throws(() => claimTask(value.state, 'b'), /concurrency/);
  returnTask(value.state, 'a', { agentId: 'native-a', status: 'cancelled', summary: 'Native execution ended' });
  assert.equal(statusOf(value.state).active, 0);
  const b = value.prepare('b');
  assert.deepEqual(value.state.tasks[1].reported, { model: null, effort: null });
  assert(b.payload.prompt.includes('No child agents'));
  returnTask(value.state, 'b', { agentId: 'native-b', status: 'completed', commit: value.state.tasks[1].baseline,
    summary: 'No source change needed', model: 'gpt-6.1-luna', source: 'Synthetic host completion' });
  assert.deepEqual(value.state.tasks[1].reported, { model: 'gpt-6.1-luna', effort: null });
});

test('parallel isolated writers integrate serially and preserve both scoped outputs', (t) => {
  const value = fixture(t);
  const a = value.prepare('a'), b = value.prepare('b');
  assert.notEqual(a.cwd, b.cwd);
  for (const [key, job] of [['a', a], ['b', b]]) {
    writeFileSync(join(job.cwd, `${key}.txt`), `${key} implemented\n`);
    const commit = value.commit(job.cwd);
    returnTask(value.state, key, { agentId: `native-${key}`, status: 'completed', commit, summary: `${key} done` });
  }
  integrateTask(value.state, 'a'); integrateTask(value.state, 'b');
  assert.equal(readFileSync(join(value.root, 'a.txt'), 'utf8').trim(), 'a implemented');
  assert.equal(readFileSync(join(value.root, 'b.txt'), 'utf8').trim(), 'b implemented');
  assert.equal(statusOf(value.state).readyForValidation, true);
});

test('unowned changes remain rejected even when a worker later reverts them', (t) => {
  const value = fixture(t);
  const a = value.prepare('a');
  writeFileSync(join(a.cwd, 'b.txt'), 'Unowned change\n'); value.commit(a.cwd);
  writeFileSync(join(a.cwd, 'b.txt'), 'b baseline\n');
  writeFileSync(join(a.cwd, 'a.txt'), 'Owned change\n');
  const commit = value.commit(a.cwd);
  assert.throws(() => returnTask(value.state, 'a',
    { agentId: 'native-a', status: 'completed', commit, summary: 'Returned work' }), /exceeds/);
  assert.equal(readFileSync(join(value.root, 'a.txt'), 'utf8'), 'a baseline\n');
});

test('read-only snapshots cannot return modified code or publish on the canonical branch', (t) => {
  const value = fixture(t, [task('research', { role: 'research', writePaths: [] })]);
  const job = value.prepare('research');
  assert.equal(value.git(job.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  writeFileSync(join(job.cwd, 'a.txt'), 'Unexpected edit\n');
  assert.throws(() => returnTask(value.state, 'research',
    { agentId: 'native-research', status: 'completed', summary: 'Research' }), /snapshot/);
  assert.equal(value.git(value.root, 'rev-parse', 'HEAD'), value.base);
});

test('an unexpected canonical edit/head movement prevents integration without discarding it', (t) => {
  const value = fixture(t);
  const a = value.prepare('a');
  writeFileSync(join(a.cwd, 'a.txt'), 'Worker edit\n');
  const commit = value.commit(a.cwd);
  returnTask(value.state, 'a', { agentId: 'native-a', status: 'completed', commit, summary: 'Owned edit' });
  writeFileSync(join(value.root, 'b.txt'), 'External edit\n');
  assert.throws(() => integrateTask(value.state, 'a'), /Canonical/);
  assert.equal(readFileSync(join(value.root, 'b.txt'), 'utf8'), 'External edit\n');
});

test('an owned conflict checkpoint can be reconciled after semantic correction and validation', (t) => {
  const value = fixture(t);
  const a = value.prepare('a');
  writeFileSync(join(a.cwd, 'a.txt'), 'Worker intent\n');
  const commit = value.commit(a.cwd);
  returnTask(value.state, 'a', { agentId: 'native-a', status: 'completed', commit, summary: 'Owned edit' });
  writeFileSync(join(value.root, 'a.txt'), 'Controller intent\n');
  value.state.headSha = value.commit(value.root);
  const result = integrateTask(value.state, 'a');
  assert.equal(result.status, 'blocked');
  assert.equal(statusOf(value.state).active, 1);
  writeFileSync(join(value.root, 'a.txt'), 'Controller intent and worker intent\n');
  value.git(value.root, 'add', 'a.txt');
  value.git(value.root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
  const current = value.git(value.root, 'rev-parse', 'HEAD');
  assert.equal(reconcileIntegration(value.state, 'a', { commit: current, summary: 'Both intended edits retained; targeted check passed.' }).status, 'integrated');
  assert.equal(statusOf(value.state).active, 0);
});

test('controller ownership, ledger revisions and uncertain reservations block duplicate execution', (t) => {
  const value = fixture(t);
  assert.throws(() => initLedger(join(value.directory, 'second.json'), value.plan, {}, catalog), /EEXIST/);
  assert.throws(() => updateLedger(value.file, 99, (state) => claimTask(state, 'a')), /Stale/);
  const reserved = updateLedger(value.file, 0, (state) => claimTask(state, 'a'));
  assert.equal(reserved.revision, 1);
  assert.throws(() => updateLedger(value.file, 0, (state) => claimTask(state, 'b')), /Stale/);
  const state = JSON.parse(readFileSync(value.file, 'utf8'));
  assert.throws(() => releaseReservation(state, 'a', { status: 'unknown', source: 'Timeout' }), /Uncertain/);
  assert.equal(releaseReservation(state, 'a', { status: 'not_started', source: 'Synthetic confirmed rejection' }).status, 'failed');
  assert.throws(() => claimTask(state, 'a'), /already/);
  writeFileSync(`${value.file}.lock`, 'Existing owner');
  assert.throws(() => updateLedger(value.file, 1, () => ({})), /EEXIST/);
});

test('paused runs and configured total-agent limits stop new dispatch rather than replay tasks', (t) => {
  const value = fixture(t, [task('a'), task('b')], { maxTotalAgents: 1 });
  value.state.status = 'paused';
  assert.throws(() => claimTask(value.state, 'a'), /not active/);
  value.state.status = 'active';
  claimTask(value.state, 'a');
  releaseReservation(value.state, 'a', { status: 'not_started', source: 'Synthetic rejection' });
  assert.throws(() => claimTask(value.state, 'b'), /total-agent/);
});

test('CLI uses the same guards and closing a settled run permits a fresh controller', (t) => {
  const value = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.equal(JSON.parse(run('status', value.file).stdout).active, 0);
  assert.equal(run('claim', value.file, 'a', '--revision', '0').status, 0);
  assert.equal(run('close', value.file, '--revision', '1').status, 1);
  const receipt = join(value.directory, 'not-started.json');
  writeFileSync(receipt, JSON.stringify({ status: 'not_started', source: 'Synthetic host rejection' }));
  assert.equal(run('release', value.file, 'a', '--revision', '1', '--receipt', receipt).status, 0);
  assert.equal(run('close', value.file, '--revision', '2').status, 0);
  assert.equal(existsSync(`${value.file}.lock`), false);
  assert.doesNotThrow(() => initLedger(join(value.directory, 'new.json'), value.plan, {}, catalog));
});
