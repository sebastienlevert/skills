import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { generated, repoRoot } from '../evals/workloom/prepare.mjs';
import { admitTrial, buildTrialOrder, completeTrial, initialBudgetState, resolveRootModels, validateSpec,
  writeJsonAtomic } from '../evals/workloom/campaign/campaign.mjs';
import { campaignStatus, prepareCampaign, reconcileCampaign, reportCampaign, runCampaign }
  from '../evals/workloom/campaign/commands.mjs';
import { InfrastructureStallError, createCampaignExecutor, watchSession } from '../evals/workloom/campaign/executor.mjs';
import { costBreakdown } from '../evals/workloom/campaign/costs.mjs';
import { currentIdentityOptions, liveModelCatalog } from '../evals/workloom/campaign/identity.mjs';
import { parseArguments } from '../evals/workloom/campaign/cli.mjs';

const HEAD = 'a'.repeat(40);
const cleanGit = (args) => args[0] === 'rev-parse' ? `${HEAD}\n` : '';
const catalog = [{ id: 'gpt-6-luna', efforts: ['high'] }, { id: 'gpt-6.2-sol', efforts: ['high'] }];
const experiment = { variants: { direct: {}, auto: { environment: {} },
  advisor: { overrides: { model: 'gpt-6-luna', reasoning_effort: 'high' } },
  luna: { overrides: { model: 'gpt-6-luna', reasoning_effort: 'high' } } } };
const evalDefaults = { model: 'gpt-6.2-sol', reasoning_effort: 'high' };
const spec = { cases: ['repo-paper-crlf', 'repo-workloom-rename'], arms: ['direct', 'advisor'], replicates: 1,
  timeout: '60m', sessionAiCredits: 2000, ceilingAiCredits: 20000, reservedAiCredits: 1000,
  authorization: 'Offline test fixture; no paid execution.' };
const usage = (amount, model = 'gpt-6.2-sol', agentId) => ({ type: 'token_usage',
  timestamp: new Date().toISOString(), ...(agentId && { agentId }),
  data: { inputTokens: 1000, outputTokens: 10, model, cost: { provider: 'github-copilot', unit: 'nano-aiu', amount } } });

async function scratch(t, prefix) {
  const parent = join(generated, 'test-fixtures');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, prefix));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

async function campaignFixture(t, { arms = spec.arms, replicates = 1, stallMs = 15 * 60000 } = {}) {
  const root = await scratch(t, 'campaign-');
  const dir = join(root, 'campaign');
  const workspaces = join(root, 'workspaces');
  const runIds = Array.from({ length: replicates }, (_, index) => `run-${index}`);
  const order = buildTrialOrder({ cases: spec.cases, arms, runIds, workspaces });
  const manifest = { version: 1, kind: 'workloom-campaign', runId: 'campaign-1', harness: repoRoot,
    sourceHead: HEAD, cases: spec.cases, arms, replicates, runIds,
    rootModels: { direct: 'gpt-6.2-sol', advisor: 'gpt-6-luna', luna: 'gpt-6-luna' },
    workspaces, results: join(dir, 'private-runs'), runnerTimeoutMs: 64 * 60000, watchdog: { stallMs },
    admission: { maxTrials: order.length, sessionAiCredits: 2000, ceilingAiCredits: 20000,
      reservedAiCredits: 1000, minimumRemainingAiCredits: 30 }, order };
  await mkdir(manifest.results, { recursive: true });
  await writeJsonAtomic(join(dir, 'run-manifest.json'), manifest);
  await writeJsonAtomic(join(dir, 'budget-state.json'), initialBudgetState(manifest.runId, 1000));
  return { root, dir, manifest };
}

// Simulates one Vally CLI process plus the campaign executor's budget-state writes for each trial.
function fakeVally(dir, manifest, outcomes) {
  const calls = [];
  const spawn = (command, args, options) => {
    const flag = (name) => args[args.indexOf(name) + 1];
    calls.push({ args, options, case: basename(args[3], '.experiment.yaml'), variant: flag('--variant') });
    const { kind = 'success', pause = false } = outcomes.shift() ?? {};
    const statePath = join(dir, 'budget-state.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    const sequence = state.admitted.length + 1;
    const entry = manifest.order[sequence - 1];
    const identity = { sequence, case: entry.case, variant: entry.variant, replicate: entry.replicate,
      runId: entry.runId };
    state.admitted.push(`${entry.variant}/${entry.case}#${entry.replicate}`);
    const writeResult = (status) => {
      const output = join(flag('--output-dir'), `out-${calls.length}`, entry.variant);
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, 'results.jsonl'), `${JSON.stringify({ type: 'trial-result', runId: entry.runId,
        stimulus: entry.case, variant: entry.variant, status, durationMs: 1000,
        gradeResult: { details: [{ graderType: 'workloom-acceptance', passed: status === 'success' }] } })}\n`);
    };
    let result = { status: 0 };
    if (kind === 'success') {
      state.completed++;
      state.knownTrialCredits += 10;
      state.trials.push({ ...identity, status: 'completed', aiCredits: 10 });
      writeResult('success');
    } else if (kind === 'timeout') {
      result = { status: null, error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    } else if (kind === 'stall') {
      state.knownTrialCredits += 36.5;
      state.trials.push({ ...identity, status: 'execution-error', errorType: 'infrastructure-stall',
        recordedAiCredits: 36.5 });
      Object.assign(state, { halted: true, haltReason: 'infrastructure-stall', haltSequence: sequence });
      writeResult('error');
      const slot = join(entry.workspace, entry.variant, entry.case);
      mkdirSync(slot, { recursive: true });
      writeFileSync(join(slot, 'partial.txt'), 'mutated by the stalled trial');
    }
    writeFileSync(statePath, JSON.stringify(state));
    if (pause) writeFileSync(join(dir, '.pause-campaign'), '');
    return result;
  };
  return { spawn, calls };
}
const quiet = () => {};
const readState = async (dir, name) => JSON.parse(await readFile(join(dir, name), 'utf8'));

test('catalog preflight reuses the current identity, lists models only and stops its client', async () => {
  const clients = [];
  class FakeClient {
    constructor(options) { this.options = options; this.calls = []; clients.push(this); }
    async start() { this.calls.push('start'); }
    async getAuthStatus() { this.calls.push('auth'); return { isAuthenticated: true, login: 'octo', host: 'github.com' }; }
    async listModels() {
      this.calls.push('models');
      return [{ id: 'gpt-6.2-sol', supportedReasoningEfforts: ['high', 'low'] }, { id: 'gpt-6-luna' }];
    }
    async createSession() { throw new Error('catalog preflight must not create a session'); }
    async stop() { this.calls.push('stop'); return []; }
  }
  const previous = process.env.COPILOT_CLI_PATH;
  process.env.COPILOT_CLI_PATH = 'elsewhere';
  try {
    const authentication = await currentIdentityOptions({ Client: FakeClient, token: (login) => `token-for-${login}` });
    assert.deepEqual(authentication, { gitHubToken: 'token-for-octo', useLoggedInUser: false });
    assert.deepEqual(await liveModelCatalog({ authentication, Client: FakeClient }),
      [{ id: 'gpt-6-luna' }, { id: 'gpt-6.2-sol', efforts: ['high', 'low'] }]);
  } finally {
    if (previous === undefined) delete process.env.COPILOT_CLI_PATH;
    else process.env.COPILOT_CLI_PATH = previous;
  }
  assert.deepEqual(clients.map((client) => client.calls), [['start', 'auth', 'stop'], ['start', 'models', 'stop']]);
  assert.ok(clients.every((client) => !('COPILOT_CLI_PATH' in client.options.env)));
  assert.equal(clients[1].options.gitHubToken, 'token-for-octo');
  await assert.rejects(currentIdentityOptions({ identity: { isAuthenticated: true, login: 'octo', host: 'ghe.example' } }),
    /authorized host/);
});

test('trial order is replicate-major and rotates arm order per replicate and case', () => {
  const arms = ['direct', 'advisor', 'luna'];
  const order = buildTrialOrder({ cases: ['a', 'b', 'c'], arms, runIds: ['r0', 'r1', 'r2'], workspaces: 'W' });
  assert.equal(order.length, 27);
  assert.deepEqual(order.map((entry) => entry.sequence), Array.from({ length: 27 }, (_, index) => index + 1));
  assert.deepEqual(order.map((entry) => entry.replicate), [0, 1, 2].flatMap((replicate) => Array(9).fill(replicate)));
  const block = (replicate, id) => order.filter((entry) => entry.replicate === replicate && entry.case === id)
    .map((entry) => entry.variant);
  assert.deepEqual(block(0, 'a'), ['direct', 'advisor', 'luna']);
  assert.deepEqual(block(0, 'b'), ['advisor', 'luna', 'direct']);
  assert.deepEqual(block(1, 'a'), ['advisor', 'luna', 'direct']);
  assert.deepEqual(block(2, 'a'), ['luna', 'direct', 'advisor']);
  const firsts = order.filter((entry, index) => index % 3 === 0).map((entry) => entry.variant);
  for (const arm of arms) assert.equal(firsts.filter((value) => value === arm).length, 3);
  for (const replicate of [0, 1, 2]) {
    const entries = order.filter((entry) => entry.replicate === replicate);
    assert.equal(new Set(entries.map((entry) => `${entry.case}/${entry.variant}`)).size, 9);
    assert.ok(entries.every((entry) => entry.runId === `r${replicate}` &&
      entry.workspace === join('W', `r${replicate}`)));
  }
  const pairs = buildTrialOrder({ cases: ['a', 'b'], arms: ['direct', 'auto'], runIds: ['r0', 'r1'], workspaces: 'W' });
  assert.deepEqual(pairs.map((entry) => entry.variant),
    ['direct', 'auto', 'auto', 'direct', 'auto', 'direct', 'direct', 'auto']);
});

test('each arm maps to its live root model and the executor halts on controller root drift', () => {
  const mai = resolveRootModels(['luna', 'mai'], { variants: { ...experiment.variants,
    mai: { overrides: { model: 'mai-code-2', reasoning_effort: 'high' } } } },
  { defaults: evalDefaults }, [...catalog, { id: 'mai-code-2', efforts: ['high'] }]);
  assert.deepEqual(mai.rootModels, { luna: 'gpt-6-luna', mai: 'mai-code-2' });
  const { rootModels, rootEfforts } = resolveRootModels(['direct', 'advisor', 'luna'], experiment,
    { defaults: evalDefaults }, catalog);
  assert.deepEqual(rootModels, { direct: 'gpt-6.2-sol', advisor: 'gpt-6-luna', luna: 'gpt-6-luna' });
  assert.deepEqual(rootEfforts, { direct: 'high', advisor: 'high', luna: 'high' });
  assert.throws(() => resolveRootModels(['direct'], experiment, { defaults: evalDefaults },
    [{ id: 'gpt-6-luna' }]), /unavailable in the live catalog/);
  assert.throws(() => resolveRootModels(['advisor'], experiment, { defaults: evalDefaults },
    [{ id: 'gpt-6-luna', efforts: ['low'] }]), /unavailable/);
  assert.throws(() => resolveRootModels(['swarm'], experiment, { defaults: evalDefaults }, catalog), /Unknown campaign arm/);

  const order = buildTrialOrder({ cases: ['a'], arms: ['advisor', 'direct'], runIds: ['r0'], workspaces: 'W' });
  const manifest = { order, rootModels, admission: { sessionAiCredits: 100, ceilingAiCredits: 1000,
    minimumRemainingAiCredits: 30 } };
  const binding = (arm) => ({ version: 2, arm });
  const finish = (state, model) => {
    const admitted = admitTrial(state, manifest, { stimulus: 'a', binding: binding(order[state.admitted.length].variant),
      expectedBinding: binding(order[state.admitted.length].variant) });
    return completeTrial(state, manifest, { admitted, trajectory: { metadata: {} }, integrity: { passed: true },
      metrics: { aiCredits: 5, telemetryComplete: true, agents: { controller: { models: [model] } } } });
  };
  const state = initialBudgetState('c', 0);
  assert.equal(finish(state, 'gpt-6-luna').expectedRootModel, 'gpt-6-luna');
  assert.equal(state.halted, false);
  finish(state, 'gpt-6-luna');
  assert.equal(state.halted, true);
  assert.equal(state.haltReason, 'controller-root-model-mismatch');
  assert.equal(state.haltSequence, 2);
});

test('budget admission charges ceiling minus reservations minus known spend with a per-session cap', () => {
  const order = buildTrialOrder({ cases: ['a', 'b', 'c', 'd'], arms: ['direct'], runIds: ['r0'], workspaces: 'W' });
  const manifest = { order, rootModels: { direct: 'sol' },
    admission: { sessionAiCredits: 400, ceilingAiCredits: 1000, minimumRemainingAiCredits: 30 } };
  const binding = { version: 2, arm: 'direct' };
  const admit = (state, stimulus, overrides = {}) => admitTrial(state, manifest,
    { stimulus, binding, expectedBinding: binding, ...overrides });
  const done = (state, admitted, aiCredits) => completeTrial(state, manifest, { admitted,
    trajectory: { metadata: {} }, integrity: { passed: true },
    metrics: { aiCredits, telemetryComplete: true, agents: { controller: { models: ['sol'] } } } });
  const state = initialBudgetState('c', 500);
  assert.throws(() => admit(state, 'b'), /order/);
  assert.throws(() => admit(state, 'a', { binding: { version: 2, arm: 'auto' } }), /binding mismatch/);
  assert.throws(() => admit(state, 'a', { expectedBinding: { version: 2, arm: 'direct', stale: true } }),
    /binding mismatch/);
  const first = admit(state, 'a');
  assert.deepEqual({ sequence: first.sequence, cap: first.cap, key: first.key }, { sequence: 1, cap: 400, key: 'direct/a#0' });
  assert.throws(() => admit(state, 'b'), /no replay or incomplete-cost continuation/);
  done(state, first, 450);
  const second = admit(state, 'b');
  assert.equal(second.cap, 50);
  done(state, second, 30);
  assert.equal(state.knownTrialCredits, 480);
  assert.throws(() => admit(state, 'c'), /Admission halted/);
  const halted = { ...initialBudgetState('c', 0), halted: true };
  assert.throws(() => admit(halted, 'a'), /Admission halted/);

  assert.equal(validateSpec(spec).stallMinutes, 15);
  assert.equal(validateSpec(spec).minimumRemainingAiCredits, 30);
  assert.throws(() => validateSpec({ ...spec, replicate: 3 }), /Unknown campaign spec field/);
  assert.throws(() => validateSpec({ ...spec, reservedAiCredits: 19990 }), /No admissible allowance/);
  assert.throws(() => validateSpec({ ...spec, timeout: '1 hour' }), /positive duration/);
  assert.throws(() => validateSpec({ ...spec, authorization: ' ' }), /authorization/);
});

test('prepare pins a clean checkout, preflights the catalog and writes a rotated manifest without model requests', async (t) => {
  const root = await scratch(t, 'prepare-');
  const specPath = join(root, 'spec.json');
  await writeFile(specPath, JSON.stringify({ ...spec, replicates: 2, stallMinutes: 5 }));
  const stimulus = (name) => ({ name, prompt: 'p', tags: { fixture_sha: name }, golden_patch: { path: 'x' },
    golden_trajectory: { path: 'y' }, golden_command: 'z' });
  let ids = 0;
  const workspaces = join(dirname(repoRoot), `campaign-test-${process.pid}-${Date.now()}`);
  const options = { specPath, out: join(root, 'campaign'), workspaces, git: cleanGit,
    catalog: async () => catalog, newId: () => `id-${ids++}`,
    prepare: async ({ modelCatalog }) => {
      assert.deepEqual(modelCatalog, catalog);
      return { spec: { defaults: { ...evalDefaults, executor: 'workloom-copilot-sdk', timeout: '45m' },
        stimuli: [stimulus('repo-paper-crlf'), stimulus('repo-workloom-rename'), stimulus('repo-vault-run-cli')] },
      experiment: { ...experiment, name: 'x', evals: ['eval.yaml'] } };
    } };
  await assert.rejects(prepareCampaign({ ...options, git: (args) => args[0] === 'rev-parse' ? HEAD : ' M x' }),
    /uncommitted changes/);
  await assert.rejects(prepareCampaign({ ...options, workspaces: join(root, 'campaign', 'ws') }), /harness checkout/);
  ids = 0;
  const summary = await prepareCampaign(options);
  assert.equal(summary.plannedTrials, 8);
  assert.equal(summary.modelRequestSent, false);
  assert.equal(existsSync(workspaces), false);
  const manifest = await readState(summary.dir, 'run-manifest.json');
  assert.equal(manifest.sourceHead, HEAD);
  assert.deepEqual(manifest.rootModels, { direct: 'gpt-6.2-sol', advisor: 'gpt-6-luna' });
  assert.deepEqual(manifest.runIds, ['id-1', 'id-2']);
  assert.equal(manifest.watchdog.stallMs, 5 * 60000);
  assert.equal(manifest.runnerTimeoutMs, 64 * 60000);
  assert.deepEqual(manifest.order.slice(0, 4).map((entry) => `${entry.case}:${entry.variant}`),
    ['repo-paper-crlf:direct', 'repo-paper-crlf:advisor', 'repo-workloom-rename:advisor', 'repo-workloom-rename:direct']);
  assert.equal(manifest.order[4].workspace, join(workspaces, 'r1'));
  assert.deepEqual(manifest.inputTags.map((item) => item.case), spec.cases);
  const evalYaml = await readFile(join(summary.dir, 'repo-paper-crlf.eval.yaml'), 'utf8');
  assert.match(evalYaml, /executor: workloom-campaign/);
  assert.match(evalYaml, /timeout: 60m/);
  assert.doesNotMatch(evalYaml, /golden|repo-workloom-rename/);
  assert.match(await readFile(join(summary.dir, 'repo-paper-crlf.experiment.yaml'), 'utf8'),
    /evals:\n {2}- repo-paper-crlf\.eval\.yaml/);
  assert.equal((await readState(summary.dir, 'budget-state.json')).reservedAiCredits, 1000);
  await assert.rejects(prepareCampaign(options), /not empty/);
});

test('run stops at the pause marker before the next trial and refuses a dirty pinned checkout', async (t) => {
  const { dir, manifest } = await campaignFixture(t);
  await writeFile(join(dir, '.pause-campaign'), '');
  const idle = fakeVally(dir, manifest, []);
  assert.deepEqual(await runCampaign(dir, { spawn: idle.spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet }),
    { status: 'paused', nextSequence: 1, marker: '.pause-campaign' });
  assert.equal(idle.calls.length, 0);
  await rm(join(dir, '.pause-campaign'));
  await assert.rejects(runCampaign(dir, { spawn: idle.spawn, git: (args) => args[0] === 'rev-parse' ? HEAD : '?? x',
    vallyCli: 'vally.js', log: quiet }), /uncommitted/);
  assert.equal(idle.calls.length, 0);

  const vally = fakeVally(dir, manifest, [{ kind: 'success', pause: true }]);
  const outcome = await runCampaign(dir, { spawn: vally.spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet });
  assert.deepEqual(outcome, { status: 'paused', nextSequence: 2, marker: '.pause-campaign' });
  assert.equal(vally.calls.length, 1);
  const [call] = vally.calls;
  assert.equal(call.case, manifest.order[0].case);
  assert.equal(call.variant, manifest.order[0].variant);
  assert.equal(call.args[call.args.indexOf('--run-id') + 1], manifest.order[0].runId);
  assert.equal(call.args[call.args.indexOf('--workers') + 1], '1');
  assert.match(call.args[call.args.indexOf('--executor-plugin') + 1], /campaign[\\/]executor\.mjs$/);
  assert.equal(call.options.env.WORKLOOM_CAMPAIGN_DIR, dir);
  assert.equal(call.options.timeout, manifest.runnerTimeoutMs);
  const progress = await readState(dir, 'run-progress.json');
  assert.equal(progress.trials.length, 1);
  assert.equal(progress.trials[0].status, 'success');
  assert.deepEqual(progress.trials[0].resultDirs, ['out-1']);
  assert.ok(existsSync(join(dir, 'trial-1.log')));
  assert.equal(existsSync(join(dir, 'runner.lock')), false);
  const status = await campaignStatus(dir);
  assert.equal(status.paused, true);
  assert.equal(status.nextSequence, 2);
  assert.equal(status.budget.remainingAiCredits, 20000 - 1000 - 10);
});

test('reconcile --as failed counts the trial for its arm and continues at the next sequence', async (t) => {
  const { dir, manifest } = await campaignFixture(t);
  const vally = fakeVally(dir, manifest, [{ kind: 'success' }, { kind: 'timeout' }]);
  const run = () => runCampaign(dir, { spawn: vally.spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet });
  assert.deepEqual(await run(), { status: 'halted', sequence: 2, reason: 'runtime-error:ETIMEDOUT',
    next: 'Execution/admission evidence needs reconciliation; no automatic retry' });
  await assert.rejects(run(), /halted at sequence 2[\s\S]*reconcile/);
  await assert.rejects(reconcileCampaign(dir, { sequence: 1, as: 'failed' }), /Only sequence 2/);
  const { reconciled, nextSequence } = await reconcileCampaign(dir, { sequence: 2, as: 'failed', reserve: 5,
    note: 'Vally runner timeout' });
  assert.equal(nextSequence, 3);
  assert.equal(reconciled.as, 'failed');
  assert.equal(reconciled.trial, `${manifest.order[1].variant}/${manifest.order[1].case}#0`);
  assert.equal(reconciled.haltReason, 'runtime-error:ETIMEDOUT');
  const state = await readState(dir, 'budget-state.json');
  assert.deepEqual([state.halted, state.admitted.length, state.completed, state.reservedAiCredits], [false, 2, 2, 1005]);
  assert.equal(state.trials.at(-1).countedAs, 'failed');
  assert.equal(state.trials.at(-1).errorType, 'ETIMEDOUT');
  assert.equal((await readState(dir, 'run-progress.json')).trials[1].reconciledAs, 'failed');
  assert.equal((await run()).status, 'complete');
  assert.deepEqual(vally.calls.slice(2).map((call) => `${call.case}:${call.variant}`),
    manifest.order.slice(2).map((entry) => `${entry.case}:${entry.variant}`));
});

test('reconcile --as excluded keeps credits charged, archives evidence and resets the slot for rerun', async (t) => {
  const { dir, manifest } = await campaignFixture(t);
  const vally = fakeVally(dir, manifest, [{ kind: 'stall' }, { kind: 'success', pause: true }]);
  const run = () => runCampaign(dir, { spawn: vally.spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet });
  assert.equal((await run()).reason, 'infrastructure-stall');
  const slot = join(manifest.order[0].workspace, manifest.order[0].variant, manifest.order[0].case);
  assert.ok(existsSync(slot));
  const { reconciled, nextSequence } = await reconcileCampaign(dir, { sequence: 1, as: 'excluded', reserve: 25,
    note: 'Model call stalled 20 minutes' });
  assert.equal(nextSequence, 1);
  assert.equal(reconciled.recordedPartialCredits, 36.5);
  assert.equal(reconciled.uncertaintyReserve, 25);
  assert.deepEqual(reconciled.evidence.sort(), [join('excluded-runs', 'out-1-seq1'), 'trial-1.excluded.log']);
  assert.equal(reconciled.workspaceReset, slot);
  assert.equal(existsSync(slot), false);
  assert.ok(existsSync(join(manifest.order[0].workspace)));
  assert.deepEqual(await readdir(manifest.results), []);
  const state = await readState(dir, 'budget-state.json');
  assert.deepEqual([state.halted, state.admitted.length, state.completed, state.trials.length],
    [false, 0, 0, 0]);
  assert.equal(state.knownTrialCredits, 36.5);
  assert.equal(state.reservedAiCredits, 1025);
  assert.equal(state.excluded[0].errorType, 'infrastructure-stall');
  assert.equal(state.reconciliations.length, 1);
  assert.equal((await readState(dir, 'run-progress.json')).trials.length, 0);
  assert.deepEqual(await run(), { status: 'paused', nextSequence: 2, marker: '.pause-campaign' });
  assert.deepEqual(vally.calls.map((call) => call.variant), [manifest.order[0].variant, manifest.order[0].variant]);
  assert.ok(existsSync(join(dir, 'trial-1.log')));
  assert.equal((await campaignStatus(dir)).budget.remainingAiCredits, 20000 - 1025 - 46.5);
});

test('reconcile refuses to count a never-admitted halt as an arm failure and recovers an interrupted runner', async (t) => {
  const { dir, manifest } = await campaignFixture(t);
  const spawn = () => ({ status: 1 });
  assert.equal((await runCampaign(dir, { spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet })).reason, 'exit-code:1');
  await assert.rejects(reconcileCampaign(dir, { sequence: 1, as: 'failed' }), /never admitted/);
  const { nextSequence } = await reconcileCampaign(dir, { sequence: 1, as: 'excluded' });
  assert.equal(nextSequence, 1);
  await assert.rejects(reconcileCampaign(dir, { sequence: 1, as: 'excluded' }), /Nothing to reconcile/);

  await writeFile(join(dir, 'trial-1.log'), 'runner killed before admission');
  const vally = fakeVally(dir, manifest, [{ kind: 'success', pause: true }]);
  const run = () => runCampaign(dir, { spawn: vally.spawn, git: cleanGit, vallyCli: 'vally.js', log: quiet });
  await assert.rejects(run(), /halted at sequence 1 \(interrupted-runner\)/);
  assert.equal((await campaignStatus(dir)).haltReason, 'interrupted-runner');
  const { reconciled } = await reconcileCampaign(dir, { sequence: 1, as: 'excluded' });
  assert.deepEqual(reconciled.evidence, ['trial-1.excluded-2.log']);
  assert.equal((await run()).status, 'paused');
  assert.equal(vally.calls.length, 1);
});

function silentSession(t) {
  // A real SDK connection keeps the process alive while the watchdog timer is unreferenced.
  const transport = setInterval(() => {}, 1000);
  t.after(() => clearInterval(transport));
  const handlers = new Set();
  return {
    aborted: 0, disconnected: 0, sessionId: 'session-1',
    on(handler) { handlers.add(handler); return () => handlers.delete(handler); },
    emit(type) { for (const handler of handlers) handler({ type }); },
    sendAndWait() { return new Promise(() => {}); },
    async abort() { this.aborted++; },
    async disconnect() { this.disconnected++; },
  };
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('stall watchdog aborts only a silent in-flight turn', { timeout: 10000 }, async (t) => {
  const session = silentSession(t);
  let resolveTurn;
  session.sendAndWait = () => new Promise((resolve) => { resolveTurn = resolve; });
  const activity = [];
  const stalls = [];
  const watch = watchSession(session, { stallMs: 60, onActivity: (value) => activity.push(value.kind),
    onStall: (value) => stalls.push(value) });
  const quick = session.sendAndWait({ prompt: 'one' });
  resolveTurn('done');
  assert.equal(await quick, 'done');
  await delay(120);
  assert.equal(session.aborted, 0);
  const pending = session.sendAndWait({ prompt: 'two' });
  for (let tick = 0; tick < 6; tick++) {
    await delay(20);
    session.emit('assistant.message_delta');
  }
  assert.equal(watch.stalled, null);
  await assert.rejects(pending, (error) => error instanceof InfrastructureStallError &&
    error.code === 'infrastructure-stall' && error.retryable === false && error.stall.idleMs >= 60 &&
    error.stall.lastEventType === 'assistant.message_delta');
  assert.equal(stalls.length, 1);
  await delay(5);
  assert.equal(session.aborted, 1);
  assert.equal(activity.filter((kind) => kind === 'event').length, 6);
  await assert.rejects(session.sendAndWait({ prompt: 'three' }), InfrastructureStallError);
  await session.disconnect();
  assert.equal(session.disconnected, 1);
});

test('campaign executor records an infrastructure stall with partial credits and a heartbeat', { timeout: 10000 }, async (t) => {
  const { root, dir, manifest } = await campaignFixture(t, { stallMs: 40 });
  const binding = { version: 2, arm: manifest.order[0].variant, workflowSetSha256: 'w' };
  const workDir = join(root, 'work');
  await mkdir(join(workDir, '.workloom'), { recursive: true });
  await writeFile(join(workDir, '.workloom', 'workflow.json'), JSON.stringify(binding));
  const session = silentSession(t);
  const executor = await createCampaignExecutor({ dir, heartbeatIntervalMs: 0,
    bank: { cases: spec.cases.map((id) => ({ id })) },
    workflows: { arms: { [binding.arm]: { binding } } },
    createDelegate: ({ onSession, cap }) => ({
      async execute() {
        assert.equal(cap(), 2000);
        onSession(session);
        session.emit('session.start');
        try { return await session.sendAndWait({ prompt: 'work' }); } catch (error) {
          error.partialTrajectory = { events: [usage(36_500_000_000)], metadata: {} };
          throw error;
        }
      },
      async shutdown() {},
    }) });
  await assert.rejects(executor.execute({ name: manifest.order[0].case }, { workDir }), InfrastructureStallError);
  assert.ok(existsSync(join(dir, 'execution.lock')));
  await executor.shutdown();
  assert.equal(existsSync(join(dir, 'execution.lock')), false);
  assert.equal(session.aborted, 1);
  const state = await readState(dir, 'budget-state.json');
  assert.deepEqual([state.halted, state.haltReason, state.haltSequence, state.admitted.length, state.completed],
    [true, 'infrastructure-stall', 1, 1, 0]);
  assert.equal(state.knownTrialCredits, 36.5);
  assert.equal(state.trials[0].errorType, 'infrastructure-stall');
  assert.equal(state.trials[0].recordedAiCredits, 36.5);
  assert.equal(state.trials[0].stall.stallMs, 40);
  const heartbeat = await readState(dir, 'heartbeat.json');
  assert.equal(heartbeat.phase, 'settled');
  assert.equal(heartbeat.sequence, 1);
  assert.equal(heartbeat.sessionId, 'session-1');
  assert.equal(heartbeat.stall.stallMs, 40);
  assert.ok(heartbeat.events >= 1);
});

test('a halted campaign refuses the next trial before resolving identity or creating a client', async (t) => {
  const { root, dir, manifest } = await campaignFixture(t);
  const state = { ...initialBudgetState(manifest.runId, 1000), halted: true, haltReason: 'integrity-failed',
    haltSequence: 1 };
  await writeJsonAtomic(join(dir, 'budget-state.json'), state);
  const binding = { version: 2, arm: manifest.order[0].variant };
  await mkdir(join(root, 'work', '.workloom'), { recursive: true });
  await writeFile(join(root, 'work', '.workloom', 'workflow.json'), JSON.stringify(binding));
  let identities = 0;
  const executor = await createCampaignExecutor({ dir, authenticate: async () => { identities++; },
    bank: { cases: [] }, workflows: { arms: { [binding.arm]: { binding } } } });
  try {
    await assert.rejects(executor.execute({ name: manifest.order[0].case }, { workDir: join(root, 'work') }),
      /Admission halted/);
  } finally { await executor.shutdown(); }
  assert.equal(identities, 0);
  const after = await readState(dir, 'budget-state.json');
  assert.deepEqual([after.haltReason, after.admitted.length], ['integrity-failed', 0]);
});

test('cost breakdown attributes controller credits to the preceding tool category', () => {
  const call = (toolName, args, id) => ({ type: 'tool_call', data: { toolName, arguments: args, toolCallId: id } });
  const [row] = costBreakdown([{ stimulus: 'a', variant: 'advisor', runId: 'r', trajectory: { events: [
    usage(1e9), call('powershell', { command: 'node .benchmark/check.mjs full' }, 'c1'),
    { type: 'tool_result', data: { toolCallId: 'c1', result: 'ok' } }, usage(2e9),
    usage(4e9, 'gpt-6.2-sol', 'worker'),
  ] } }]);
  assert.deepEqual(row.byPrecedingTool.map((bucket) => [bucket.category, bucket.credits]),
    [['final-check', 2], ['initial-prompt', 1]]);
  assert.equal(row.controllerCredits, 3);
  assert.deepEqual(row.workers.map((worker) => [worker.calls, worker.credits]), [[1, 4]]);
  assert.equal(row.toolResultChars['final-check'], 2);
});

test('campaign CLI reports usage errors without touching campaign state', async (t) => {
  for (const [argv, pattern] of [
    [['launch'], /Unknown command/], [['prepare', 'spec.json'], /requires --out/],
    [['run'], /positional/], [['reconcile', 'dir', '--sequence', '0', '--as', 'failed'], /positive integer/],
    [['reconcile', 'dir', '--sequence', '1', '--as', 'retry'], /failed or excluded/],
    [['reconcile', 'dir', '--sequence', '1', '--as', 'failed', '--reserve', '-1'], /non-negative/],
    [['report', 'dir', '--treatment'], /Missing value/], [['status', 'dir', '--force', 'yes'], /Unknown option/],
  ]) assert.throws(() => parseArguments(argv), pattern, argv.join(' '));
  assert.deepEqual(parseArguments(['reconcile', 'dir', '--sequence=3', '--as', 'excluded', '--reserve', '25']),
    { command: 'reconcile', target: 'dir', sequence: 3, as: 'excluded', reserve: 25, note: null });
  const cli = (...argv) => spawnSync(process.execPath, ['evals/workloom/campaign/cli.mjs', ...argv],
    { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
  const missing = cli();
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Missing command[\s\S]*Usage: npm run eval:campaign/);
  const unknown = cli('reconcile', 'dir', '--sequence', '1', '--as', 'retry');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /--as must be failed or excluded/);
  assert.equal(cli('--help').status, 0);
  const { dir } = await campaignFixture(t);
  const status = cli('status', dir);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).nextTrial, 'direct/repo-paper-crlf#0');
  const absent = cli('status', join(dir, 'absent'));
  assert.equal(absent.status, 1);
  assert.doesNotMatch(absent.stderr, /Usage/);
  const report = await reportCampaign(dir);
  assert.deepEqual(Object.keys(report.reports), ['advisor']);
  assert.equal(report.reports.advisor.verdict, 'inconclusive');
  await assert.rejects(reportCampaign(dir, { treatment: 'direct' }), /not a non-direct arm/);
  await assert.rejects(reportCampaign(dir, { baseline: 'mai' }), /mai arm, which this campaign did not run/);
  const manifestPath = join(dir, 'run-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.arms = ['luna', 'mai'];
  manifest.order = manifest.order.map((entry) => ({ ...entry,
    variant: entry.variant === 'direct' ? 'luna' : 'mai' }));
  await writeFile(manifestPath, JSON.stringify(manifest));
  const modelReport = cli('report', dir, '--baseline', 'luna', '--treatment', 'mai');
  assert.equal(modelReport.status, 0, modelReport.stderr);
  const parsed = JSON.parse(modelReport.stdout);
  assert.equal(parsed.baseline, 'luna');
  assert.deepEqual(Object.keys(parsed.reports), ['mai']);
  assert.equal(parsed.reports.mai.baseline, 'luna');
});
