import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, mergeConfig, resolveModels } from '../skills/swarm/scripts/config.mjs';
import { bindTask, briefTask, claimTask, dispatchReady, fanoutTasks, initLedger, integrateTask, prepareTask, reconcileIntegration,
  releaseReservation, returnTask, revisePlan, routePlan, settleTasks, statusOf, updateLedger, validatePlan } from '../skills/swarm/scripts/swarm.mjs';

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
  assert.deepEqual(models.review.request, { model: 'gpt-6.2-sol', reasoning_effort: 'high' });
  assert.equal(resolveModels(mergeConfig({ roles: { review: { model: 'luna' } } }), catalog)
    .review.request.model, 'gpt-6.1-luna');
  assert.equal(models.implementation.execution, 'requested_not_yet_reported');
  const numeric = resolveModels({}, [...catalog, { id: 'gpt-6.10-sol', efforts: ['high'] }]);
  assert.equal(numeric.coordinator.request.model, 'gpt-6.10-sol');
  assert.equal(resolveModels({}, { version: 1, source: 'native-sdk', models: catalog })
    .implementation.request.model, 'gpt-6.1-luna');
  assert.throws(() => resolveModels({}, { version: 1, source: 'offline', models: catalog }), /live host/);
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
  assert.throws(() => initLedger(join(value.directory, 'disabled.json'), value.plan, { enabled: 'off' }, []), /disabled/);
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

test('routing stays direct for serial or capacity-limited work and splits only parallel width', () => {
  const plan = { root: 'fixture', tasks: [task('a'), task('b'), task('c', { dependsOn: ['a', 'b'] })] };
  assert.equal(routePlan(plan).mode, 'split');
  assert.equal(routePlan(plan).maxParallelTasks, 2);
  assert.equal(routePlan(plan).coordinator, 'current-session');
  const serial = routePlan({ ...plan, tasks: [task('a'), task('b', { dependsOn: ['a'] })] });
  assert.equal(serial.mode, 'direct');
  assert.equal(serial.maxParallelTasks, 0);
  assert.equal(routePlan(plan, { enabled: 'off' }).mode, 'direct');
  assert.equal(routePlan(plan, { maxConcurrency: 1 }).mode, 'direct');
  assert.equal(routePlan(plan, { maxTotalAgents: 2 }).mode, 'direct');
  assert.equal(routePlan({ ...plan, tasks: [task('a', { role: 'research', writePaths: [] }),
    task('b', { role: 'research', writePaths: [] })] }).mode, 'split');
});

test('one-owner brief resolves the live worker model and a compact in-place contract without a ledger', (t) => {
  const value = fixture(t);
  const brief = { id: 'whole-change', checkout: value.root, outcome: 'Implement REQUEST.md completely.',
    acceptance: ['Existing CLI defaults stay unchanged'], constraints: ['Preserve stored data'],
    checks: ['node --test tests/focused.test.mjs'], protected: ['.benchmark/'] };
  const result = briefTask(brief, mergeConfig(), catalog);
  assert.equal(result.route, 'delegate');
  assert.deepEqual(result.request, { model: 'gpt-6.1-luna', reasoning_effort: 'high' });
  assert.equal(result.costArbitrage, true);
  assert.match(result.prompt, /^Scoped native worker: whole-change \(implementation\)\./);
  assert.match(result.prompt, /Work there in place/);
  assert.match(result.prompt, /Do not commit, push/);
  assert.match(result.prompt, /never the full suite/);
  assert.match(result.prompt, /every requirement of the authoritative request with the test or command/);
  assert.match(result.prompt, /ones enforced by other components \(validators, catalogs/);
  assert.match(result.prompt, /Run every acceptance test or contract named[\s\S]*do not replace them\. Make them pass before returning/);
  assert.match(result.prompt, /acceptance tests run with exit codes/);
  assert.match(result.prompt, /review your complete diff against every requirement as a strict reviewer/);
  assert.match(result.prompt, /parallel tool calls[\s\S]*browser checks after edits settle/);
  assert.match(result.prompt, /nothing changed under protected paths[\s\S]*binding: never work around them/);
  assert.match(result.prompt, /git-ignored paths such as node_modules\/: never run package-manager installs/);
  assert.doesNotMatch(result.prompt, /Repair pass/);
  assert.match(result.controller, /do not poll[\s\S]*--verify only for a named unresolved[\s\S]*--repair/);
  assert.doesNotMatch(result.controller, /For a medium or large change, then rerun/);
  assert.match(result.prompt, /Add focused tests for the behavior you introduce or fix/);
  assert.ok(result.prompt.length < 3400);
  const verify = briefTask(brief, mergeConfig(), catalog, { verify: true });
  assert.equal(verify.role, 'review');
  assert.equal(verify.taskId, 'whole-change-verify');
  assert.match(verify.prompt, /^Scoped native worker: whole-change-verify \(review\)\./);
  assert.match(verify.prompt, /Read-only verification[\s\S]*Do not modify files[\s\S]*every requirement/);
  assert.match(verify.prompt, /exactly "No findings"/);
  assert.equal(verify.request.model, 'gpt-6.2-sol');
  assert.match(verify.prompt, /Passing acceptance is not quality approval[\s\S]*untracked files and changed tests/);
  assert.match(verify.prompt, /highest-risk error path[\s\S]*cross-module boundary/);
  assert.match(verify.prompt, /smallest reproducing input or missing assertion/);
  assert.doesNotMatch(verify.prompt, /You own this whole change/);
  assert.match(verify.controller, /--repair/);
  assert.throws(() => briefTask(brief, mergeConfig(), catalog, { verify: true, repair: 'x' }), /--verify/);
  assert.throws(() => briefTask({ ...brief, role: 'research' }, mergeConfig(), catalog, { verify: true }), /--verify/);
  const repair = briefTask(brief, mergeConfig(), catalog,
    { repair: Array.from({ length: 50 }, (_, index) => `finding ${index + 1}`).join('\r\n') });
  assert.equal(repair.repair, true);
  assert.match(repair.prompt, /Repair pass[\s\S]*finding 40\n/);
  assert.doesNotMatch(repair.prompt, /finding 41/);
  assert.throws(() => briefTask(brief, mergeConfig(), catalog, { repair: '  ' }), /repair findings/);
  const review = briefTask({ ...brief, role: 'review' }, mergeConfig(), catalog);
  assert.match(review.prompt, /Do not modify files/);
  assert.equal(briefTask(brief, mergeConfig({ roles: { implementation: { model: 'inherit' } } }), catalog)
    .costArbitrage, false);
  for (const invalid of [{ ...brief, role: 'coordinator' }, { ...brief, checkout: 'relative' },
    { ...brief, protected: ['../escape'] }, { ...brief, id: 'Bad Id' }]) {
    assert.throws(() => briefTask(invalid, mergeConfig(), catalog), /Invalid|brief/);
  }
  assert.throws(() => briefTask({ ...brief, readPaths: [] }, mergeConfig(), catalog), /unknown key\(s\) readPaths; allowed/);
  for (const args of [[], ['--help']]) {
    const help = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(JSON.parse(help.stdout).commands.brief, /--catalog/);
  }
  assert.throws(() => briefTask(brief, mergeConfig({ enabled: 'off' }), catalog), /disabled/);
  assert.equal(statusOf(value.state).active, 0);
  const run = spawnSync(process.execPath, [script, 'brief', join(value.directory, 'brief.json'),
    '--catalog', join(value.directory, 'catalog.json')], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  writeFileSync(join(value.directory, 'brief.json'), JSON.stringify(brief));
  writeFileSync(join(value.directory, 'catalog.json'), JSON.stringify(catalog.map((entry) => entry.id)));
  const cli = spawnSync(process.execPath, [script, 'brief', join(value.directory, 'brief.json'),
    '--catalog', join(value.directory, 'catalog.json')], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout);
  assert.equal(JSON.parse(cli.stdout).request.model, 'gpt-6.1-luna');
  writeFileSync(join(value.directory, 'findings.txt'), 'gate: hard-linked target accepted\n');
  const repairCli = spawnSync(process.execPath, [script, 'brief', join(value.directory, 'brief.json'),
    '--catalog', join(value.directory, 'catalog.json'), '--repair', join(value.directory, 'findings.txt')],
  { encoding: 'utf8' });
  assert.equal(repairCli.status, 0, repairCli.stdout);
  assert.match(JSON.parse(repairCli.stdout).prompt, /Findings:\ngate: hard-linked target accepted/);
  const verifyCli = spawnSync(process.execPath, [script, 'brief', join(value.directory, 'brief.json'),
    '--catalog', join(value.directory, 'catalog.json'), '--verify'], { encoding: 'utf8' });
  assert.equal(verifyCli.status, 0, verifyCli.stdout);
  assert.equal(JSON.parse(verifyCli.stdout).role, 'review');
});

test('fan-out builds disjoint owners and explicit verification never replays their writes', (t) => {
  const value = fixture(t);
  const plan = { checkout: value.root, outcome: 'Build the game CLI from REQUEST.md.',
    contract: 'engine.mjs exports step(state, move) -> {state, events}.',
    checks: ['node --test .benchmark/acceptance/tests'], protected: ['.benchmark/'],
    units: [{ id: 'engine', outcome: 'Rules engine', writePaths: ['tools/game/engine.mjs'],
      checks: ['node --test tests/engine.test.mjs'] },
    { id: 'cli', outcome: 'CLI and docs', writePaths: ['tools/game/cli.mjs', 'README.md', 'package.json'] }] };
  const result = fanoutTasks(plan, mergeConfig(), catalog);
  assert.equal(result.route, 'fanout');
  assert.deepEqual(result.units.map((unit) => unit.taskId), ['engine', 'cli']);
  assert.deepEqual(result.units[0].request, { model: 'gpt-6.1-luna', reasoning_effort: 'high' });
  assert.match(result.units[0].prompt, /^Scoped native worker: engine \(implementation\)\./);
  assert.match(result.units[0].prompt,
    /Write only these paths[\s\S]*- tools\/game\/engine\.mjs[\s\S]*Other units own:\n- cli: tools\/game\/cli\.mjs, README\.md, package\.json/);
  assert.match(result.units[0].prompt, /Shared contract every unit relies on:\nengine\.mjs exports step/);
  assert.match(result.units[1].prompt, /Never edit paths outside your list/);
  assert.match(result.units[1].prompt, /never run package-manager installs, updates or lockfile refreshes/);
  assert.match(result.units[1].prompt, /never build copies, adapters or harnesses for acceptance tests/);
  assert.equal(result.verify, null);
  assert.match(result.units[0].prompt, /Add focused tests[\s\S]*new tests only in your writePaths/);
  assert.match(result.controller,
    /prompt verbatim, task named by its taskId\) in ONE response as parallel[\s\S]*Self-review[\s\S]*--verify only for[\s\S]*--repair[\s\S]*final gate once/);
  const review = fanoutTasks(plan, mergeConfig(), catalog, { verify: true });
  assert.deepEqual(review.units, []);
  assert.match(review.verify.prompt, /^Scoped native worker: fanout-verify \(review\)\./);
  assert.equal(review.verify.request.model, 'gpt-6.2-sol');
  assert.match(review.verify.when, /^Only for the named unresolved concern/);
  assert.match(review.controller, /do not relaunch implementation units/);
  assert.throws(() => fanoutTasks(plan, mergeConfig(), catalog,
    { verify: true, repairs: { cli: 'fix failure' } }), /cannot be combined/);
  const repairs = fanoutTasks(plan, mergeConfig(), catalog, { repairs: { cli: 'exit code 2 expected for invalid maps' } });
  assert.deepEqual(repairs.units.map((unit) => unit.taskId), ['cli']);
  assert.match(repairs.units[0].prompt, /Repair pass[\s\S]*exit code 2 expected/);
  assert.equal(repairs.verify, null);
  for (const [invalid, pattern] of [
    [{ ...plan, units: [plan.units[0]] }, /2-4 independent owners/],
    [{ ...plan, units: [plan.units[0], { ...plan.units[1], writePaths: ['tools/game/'] }] }, /overlap; give each path one owner/],
    [{ ...plan, units: [plan.units[0], { ...plan.units[1], writePaths: ['.benchmark/x'] }] }, /writes a protected path/],
    [{ ...plan, workers: 2 }, /unknown key\(s\) workers/],
  ]) assert.throws(() => fanoutTasks(invalid, mergeConfig(), catalog), pattern);
  assert.throws(() => fanoutTasks(plan, mergeConfig({ enabled: 'off' }), catalog), /disabled/);
  assert.throws(() => fanoutTasks(plan, mergeConfig(), catalog, { repairs: { other: 'x' } }), /repairs must map unit ids/);
  assert.throws(() => mergeConfig({ priority: 'speed' }), /Invalid swarm configuration/);
  assert.equal(mergeConfig({ priority: 'time' }).priority, 'time');
  writeFileSync(join(value.directory, 'fanout.json'), JSON.stringify(plan));
  writeFileSync(join(value.directory, 'catalog.json'), JSON.stringify(catalog.map((entry) => entry.id)));
  const cli = spawnSync(process.execPath, [script, 'fanout', join(value.directory, 'fanout.json'),
    '--catalog', join(value.directory, 'catalog.json')], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).units.length, 2);
  assert.equal(JSON.parse(cli.stdout).verify, null);
  const reviewCli = spawnSync(process.execPath, [script, 'fanout', join(value.directory, 'fanout.json'),
    '--catalog', join(value.directory, 'catalog.json'), '--verify'], { encoding: 'utf8' });
  assert.equal(reviewCli.status, 0, reviewCli.stderr);
  assert.deepEqual(JSON.parse(reviewCli.stdout).units, []);
  assert.equal(JSON.parse(reviewCli.stdout).verify.request.model, 'gpt-6.2-sol');
  writeFileSync(join(value.directory, 'time.json'), JSON.stringify({ priority: 'time' }));
  const config = spawnSync(process.execPath, [script, 'config', value.root, '--catalog', join(value.directory, 'catalog.json'),
    '--config', join(value.directory, 'time.json')], { encoding: 'utf8' });
  assert.equal(config.status, 0, config.stderr);
  const effective = JSON.parse(config.stdout);
  assert.equal(effective.priority, 'time');
  assert.equal(effective.worker.model, 'gpt-6.1-luna');
  assert.match(effective.routes, /large separable modules\/files -> fanout/);
});

test('one batched settle binds, returns and serially integrates parallel writers, then closes', (t) => {
  const value = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const dispatched = run('dispatch', value.file, '--revision', '0');
  assert.equal(dispatched.status, 0, dispatched.stdout);
  const state = JSON.parse(readFileSync(value.file, 'utf8'));
  const receipts = state.tasks.map((job) => {
    writeFileSync(join(job.worktree.path, `${job.id}.txt`), `${job.id} implemented\n`);
    return { taskId: job.id, agentId: `native-${job.id}`, source: 'Synthetic sync task result',
      status: 'completed', commit: value.commit(job.worktree.path), summary: `${job.id} done`,
      model: 'gpt-6.1-luna' };
  });
  const file = join(value.directory, 'receipts.json');
  writeFileSync(file, JSON.stringify(receipts));
  const settled = run('settle', value.file, '--revision', String(state.revision), '--receipts', file, '--close');
  assert.equal(settled.status, 0, settled.stdout);
  const result = JSON.parse(settled.stdout);
  assert.equal(result.status, 'settled');
  assert.equal(result.closed, true);
  assert.deepEqual(result.settled.map((entry) => entry.status), ['integrated', 'integrated']);
  assert.equal(readFileSync(join(value.root, 'a.txt'), 'utf8').trim(), 'a implemented');
  assert.equal(readFileSync(join(value.root, 'b.txt'), 'utf8').trim(), 'b implemented');
  assert.ok(run('status', value.file).stdout.length < 800);
});

test('settle stops at the first unowned change without integrating later receipts', (t) => {
  const value = fixture(t);
  const dispatched = updateLedger(value.file, 0, (state, checkpoint) => dispatchReady(state, checkpoint));
  const state = JSON.parse(readFileSync(value.file, 'utf8'));
  const [a, b] = state.tasks;
  writeFileSync(join(a.worktree.path, 'b.txt'), 'Unowned change\n');
  writeFileSync(join(b.worktree.path, 'b.txt'), 'Owned change\n');
  const receipts = [a, b].map((job) => ({ taskId: job.id, agentId: `native-${job.id}`,
    source: 'Synthetic', status: 'completed', commit: value.commit(job.worktree.path), summary: 'done' }));
  assert.throws(() => updateLedger(value.file, dispatched.revision,
    (current, checkpoint) => settleTasks(current, receipts, checkpoint)), /exceeds/);
  assert.equal(readFileSync(join(value.root, 'b.txt'), 'utf8'), 'b baseline\n');
  assert.equal(JSON.parse(readFileSync(value.file, 'utf8')).revision, dispatched.revision);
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
  assert.equal(statusOf(value.state).tasks[1].settingsSource, 'Synthetic host completion');
});

test('parallel isolated writers integrate serially and preserve both scoped outputs', (t) => {
  const value = fixture(t);
  const run = spawnSync(process.execPath, [script, 'dispatch', value.file, '--revision', '0'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout);
  const dispatched = JSON.parse(run.stdout);
  Object.assign(value.state, JSON.parse(readFileSync(value.file, 'utf8')));
  assert.equal(dispatched.revision, 2);
  assert.equal(dispatched.active, 2);
  assert.equal(dispatched.requests.length, 2);
  const [a, b] = value.state.tasks.map((job) => {
    bindTask(value.state, job.id, { agentId: `native-${job.id}`, source: 'Synthetic native receipt' });
    return { cwd: job.worktree.path };
  });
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

test('failed wave preparation retains durable reservations, slots and lifetime starts without replay', (t) => {
  const value = fixture(t, [task('a'), task('b'), task('c')], { maxConcurrency: 2, maxTotalAgents: 2 });
  value.git(value.root, 'branch', `swarm/${value.state.runId}/a`);
  const dispatched = updateLedger(value.file, 0, (state, checkpoint) => dispatchReady(state, checkpoint));
  assert.equal(dispatched.status, 'blocked');
  assert.deepEqual(dispatched.requests.map((job) => job.taskId), ['b']);
  const saved = JSON.parse(readFileSync(value.file, 'utf8'));
  assert.equal(saved.revision, 2);
  assert.deepEqual(saved.tasks.map((job) => job.status), ['reserved', 'prepared', 'pending']);
  assert.equal(saved.launches, 2);
  assert.equal(statusOf(saved).active, 2);
  const again = updateLedger(value.file, 2, (state, checkpoint) => dispatchReady(state, checkpoint));
  assert.equal(again.status, 'idle');
  assert.deepEqual(again.requests, []);
  assert.equal(JSON.parse(readFileSync(value.file, 'utf8')).launches, 2);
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

test('canonical changes during verification are rechecked before the integration write', (t) => {
  const value = fixture(t);
  const a = value.prepare('a');
  writeFileSync(join(a.cwd, 'a.txt'), 'Worker edit\n');
  const commit = value.commit(a.cwd);
  returnTask(value.state, 'a', { agentId: 'native-a', status: 'completed', commit, summary: 'Owned edit' });
  const result = integrateTask(value.state, 'a', () => {
    writeFileSync(join(value.root, 'b.txt'), 'Outside edit during verification\n');
  });
  assert.equal(result.status, 'blocked');
  assert.equal(value.git(value.root, 'rev-parse', 'HEAD'), value.base);
  assert.equal(readFileSync(join(value.root, 'b.txt'), 'utf8'), 'Outside edit during verification\n');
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

test('lead tasks can revise pending work without changing accepted contracts or resetting the budget', (t) => {
  const lead = task('lead', { role: 'coordinator', writePaths: [] });
  const value = fixture(t, [lead], { maxTotalAgents: 2 });
  value.prepare('lead');
  assert.throws(() => revisePlan(value.state, { root: value.root, tasks: [lead, task('a')] }), /in-flight/);
  returnTask(value.state, 'lead', { agentId: 'native-lead', status: 'completed', summary: 'Graph planned' });
  integrateTask(value.state, 'lead');
  const next = { root: value.root, tasks: [lead, task('a', { dependsOn: ['lead'] }), task('b', { dependsOn: ['lead'] })] };
  assert.equal(revisePlan(value.state, next).launches, 1);
  assert.equal(value.state.tasks[0].status, 'integrated');
  assert.throws(() => revisePlan(value.state, { root: value.root, tasks: [
    { ...lead, outcome: 'Changed accepted decision' }, task('a'),
  ] }), /unchanged/);
  claimTask(value.state, 'a');
  releaseReservation(value.state, 'a', { status: 'not_started', source: 'Synthetic rejection' });
  assert.throws(() => claimTask(value.state, 'b'), /total-agent/);
});

test('simultaneous CLI claims cannot bypass the ledger revision or concurrency bound', async (t) => {
  const value = fixture(t, [task('a'), task('b')], { maxConcurrency: 1 });
  const claim = (key) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, 'claim', value.file, key, '--revision', '0'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (bytes) => { output += bytes; });
    child.stderr.on('data', () => {});
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
  const results = await Promise.all([claim('a'), claim('b')]);
  assert.deepEqual(results.map((result) => result.code).sort(), [0, 1]);
  const state = JSON.parse(readFileSync(value.file, 'utf8'));
  assert.equal(state.tasks.filter((item) => item.status === 'reserved').length, 1);
  assert.equal(state.launches, 1);
});

test('CLI uses the same guards and closing a settled run permits a fresh controller', (t) => {
  const value = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const initialPlan = join(value.directory, 'initial-plan.json');
  writeFileSync(initialPlan, JSON.stringify(value.plan));
  const routing = run('route', initialPlan);
  assert.equal(routing.status, 0, routing.stdout);
  assert.equal(JSON.parse(routing.stdout).taskCount, 2);
  assert.equal(JSON.parse(readFileSync(value.file, 'utf8')).launches, 0);
  assert.equal(JSON.parse(run('status', value.file).stdout).active, 0);
  assert.equal(run('claim', value.file, 'a', '--revision', '0').status, 0);
  assert.equal(run('close', value.file, '--revision', '1').status, 1);
  const receipt = join(value.directory, 'not-started.json');
  writeFileSync(receipt, JSON.stringify({ status: 'not_started', source: 'Synthetic host rejection' }));
  assert.equal(run('release', value.file, 'a', '--revision', '1', '--receipt', receipt).status, 0);
  assert.equal(run('close', value.file, '--revision', '2').status, 0);
  assert.equal(existsSync(`${value.file}.lock`), false);
  const nextFile = join(value.directory, 'new.json');
  assert.doesNotThrow(() => initLedger(nextFile, value.plan, {}, catalog));
  const planFile = join(value.directory, 'revised-plan.json');
  writeFileSync(planFile, JSON.stringify({ root: value.root, tasks: [task('a'), task('b'), task('c')] }));
  const revised = run('revise', nextFile, '--revision', '0', '--plan', planFile);
  assert.equal(revised.status, 0, revised.stdout);
  assert.equal(JSON.parse(revised.stdout).taskCount, 3);
});
