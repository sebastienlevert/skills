import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { computeMetrics, discoverEvals, loadEvalSpec, parseSkill } from '@microsoft/vally';
import { CopilotAdapter } from '@microsoft/vally/trajectory';
import { normalizeAtif, summarizeTrajectory, compareRecords } from '../evals/workloom/metrics.mjs';
import { AcceptanceGrader, IntegrityGrader, ProtocolGrader, registerGraders } from '../evals/workloom/graders.mjs';
import { loadBank, materializeCase, applyReference, prepare, resolveRequest, home, generated } from '../evals/workloom/prepare.mjs';
import { assessWorkflowIntegrity, loadWorkflowInputs, sha256,
  skillActivationContent } from '../evals/workloom/workflow-inputs.mjs';

const workflowInputs = await loadWorkflowInputs(home);
async function fixtureDirectory(prefix) {
  const parent = join(generated, 'test-fixtures');
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, prefix));
}
const activation = (arm, role = 'implement', root = '.') => ({
  type: 'skill_activation', timestamp: time(),
  data: { name: workflowInputs.arms[arm].skills[role].name,
    path: `${root}/${workflowInputs.arms[arm].skills[role].name}/SKILL.md`,
    content: workflowInputs.arms[arm].skills[role].activationContent },
});
const executionTags = { execution_protocol: 'workloom-autopilot-v1', model_catalog_sha: 'c'.repeat(64) };

const time = (ms = 0) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const usage = (input, output, amount, agentId) => ({
  type: 'token_usage', timestamp: time(), ...(agentId && { agentId }),
  data: { inputTokens: input, outputTokens: output, cacheReadTokens: input / 2,
    cacheWriteTokens: input / 4, model: 'test-model',
    ...(amount === undefined ? {} : { cost: { provider: 'github-copilot', unit: 'nano-aiu', amount } }) },
});
const trajectory = (events, duration = 100, sessionID = 'synthetic-session') => ({
  id: sessionID, stimulus: { name: 'case', prompt: 'synthetic unit fixture',
    tags: { ...executionTags, fixture_sha: 'a'.repeat(64), bank_sha: 'b'.repeat(64) } },
  events, metrics: computeMetrics(events), output: 'synthetic unit output', diff: '',
  workDir: '.', metadata: { model: 'test-model', skillsLoaded: [], executor: 'copilot-sdk',
    sessionID, startedAt: time(), completedAt: time(duration),
    executionProtocol: 'workloom-autopilot-v1', modelCatalogSha256: executionTags.model_catalog_sha },
});

test('Vally accounting includes controller/worker usage once and keeps cache subsets separate', () => {
  const events = [usage(1000, 100, 1e9), usage(200, 20, 2e8, 'first'),
    usage(300, 30, 3e8, 'second')];
  const actual = summarizeTrajectory(trajectory(events));
  assert.equal(actual.inputTokens, 1500);
  assert.equal(actual.outputTokens, 150);
  assert.equal(actual.totalTokens, 1650);
  assert.equal(actual.aiCredits, 1.5);
  assert.equal(actual.agents['subagent:first'].aiCredits, 0.2);
  assert.equal(actual.agents['subagent:second'].aiCredits, 0.3);
  assert.equal(actual.controllerCreditShare, 2 / 3);
  assert.equal(actual.telemetryComplete, true);
  assert.equal(actual.reasoningOutputTokens, null);
  const repeated = summarizeTrajectory(trajectory([usage(1000, 100, 1e9), usage(1000, 100, 1e9)]));
  assert.equal(repeated.aiCredits, 2);
  const collision = summarizeTrajectory(trajectory([usage(1000, 100, 1e9),
    usage(1000, 100, 2e9, 'controller')]));
  assert.equal(collision.agents.controller.aiCredits, 1);
  assert.equal(collision.agents['subagent:controller'].aiCredits, 2);
  assert.equal(collision.controllerCreditShare, 1 / 3);
});

test('missing, malformed and incomplete worker telemetry cannot become a cheap success', () => {
  assert.equal(summarizeTrajectory(trajectory([usage(1000, 100)])).aiCredits, null);
  const malformed = usage(1000, 100, 1e9);
  malformed.data.inputTokens = 'unknown';
  assert.equal(summarizeTrajectory(trajectory([malformed])).inputTokens, null);
  assert.equal(summarizeTrajectory(trajectory([usage(1000, 100, 1e9),
    { type: 'cost_unavailable', data: { provider: 'github-copilot', unit: 'nano-aiu' } }])).aiCredits, null);
  const missingWorker = trajectory([
    { type: 'tool_call', data: { toolName: 'task', toolCallId: 'call', launchedAgentIds: ['missing'] } },
    { type: 'tool_result', data: { toolName: 'task', toolCallId: 'call', success: true } },
    usage(1000, 100, 1e9),
  ]);
  assert.equal(summarizeTrajectory(missingWorker).telemetryComplete, false);
  const nativeMissingWorker = trajectory([
    { type: 'tool_call', data: { toolName: 'task', toolCallId: 'native' } },
    { type: 'tool_result', data: { toolName: 'task', toolCallId: 'native', success: true } },
    usage(1000, 100, 1e9),
  ]);
  assert.equal(summarizeTrajectory(nativeMissingWorker).telemetryComplete, false);
  nativeMissingWorker.events.push({ type: 'assistant_message', agentId: 'worker',
    data: { content: 'Returned scoped work, but usage is missing.' } });
  assert.equal(summarizeTrajectory(nativeMissingWorker).telemetryComplete, false);
  nativeMissingWorker.events.push(usage(200, 20, 2e8, 'worker'));
  assert.equal(summarizeTrajectory(nativeMissingWorker).telemetryComplete, true);
  nativeMissingWorker.events.push(
    { type: 'tool_call', data: { toolName: 'task', toolCallId: 'second' } },
    { type: 'tool_result', data: { toolName: 'task', toolCallId: 'second', success: true } });
  assert.equal(summarizeTrajectory(nativeMissingWorker).telemetryComplete, false);
  const partialCost = summarizeTrajectory(trajectory([usage(1000, 100, 1e9), usage(200, 20)]));
  assert.equal(partialCost.aiCredits, null);
  assert.equal(partialCost.agents.controller.aiCredits, null);
  assert.equal(summarizeTrajectory(trajectory([])).telemetryComplete, false);
});

test('strict ATIF import rejects implied tool success and preserves explicit failure', () => {
  const input = {
    schema_version: 'ATIF-v1.6', session_id: 'synthetic-atif', agent: { name: 'fixture', version: '1' },
    steps: [
      { step_id: 0, source: 'user', message: 'Synthetic import fixture' },
      { step_id: 1, source: 'agent', message: 'Synthetic tool call',
        tool_calls: [{ tool_call_id: 'call', function_name: 'read_file', arguments: { path: 'input' } }],
        observation: { results: [{ source_call_id: 'call', content: '' }] } },
    ],
  };
  const options = { stimulusName: 'fixture', stimulusPrompt: 'synthetic', workDir: '.' };
  assert.throws(() => normalizeAtif(input, options));
  input.steps[1].tool_calls[0].extra = { 'microsoft.vally': { tool_call_result: 'failure' } };
  const imported = normalizeAtif(input, options);
  assert.equal(imported.events.find((event) => event.type === 'tool_result').data.success, false);
});

test('check repetition uses tested input fingerprints, not merely matching command names', () => {
  const entry = { version: 1, kind: 'unit', command: 'node checks.mjs',
    inputSha256: 'a'.repeat(64), startedAt: time(5), durationMs: 2, exitCode: 0 };
  const actual = summarizeTrajectory(trajectory([usage(1000, 100, 1e9)]), [
    entry, { ...entry, startedAt: time(10) },
    { ...entry, inputSha256: 'b'.repeat(64), startedAt: time(15) },
  ]);
  assert.equal(actual.duplicatePassingChecks, 1);
  assert.equal(actual.timeToFirstCheckMs, 5);
  assert.equal(summarizeTrajectory(trajectory([usage(1000, 100, 1e9)])).duplicatePassingChecks, null);
});

function record(variant, trialIndex, duration = 100, credits = 2) {
  const data = trajectory([activation(variant, workflowInputs.arms[variant].entry), usage(1000, 100, credits * 1e9)],
    duration, `${variant}-${trialIndex}`);
  data.stimulus.name = 'small-case';
  data.stimulus.tags.request_version = '2';
  data.stimulus.tags.workflow_set_sha = workflowInputs.workflowSetSha256;
  return { type: 'trial-result', runId: 'synthetic-unit-pairs', stimulus: 'small-case',
    variant, trialIndex, durationMs: duration + 20, status: 'success',
    trajectory: data, gradeResult: { passed: true, details: [
      { graderType: 'workloom-acceptance', passed: true },
      { graderType: 'workloom-protocol', passed: true },
      { graderType: 'workloom-integrity', passed: true },
    ] } };
}
const bank = { policy: 'quality-gated-pareto',
  cases: [{ id: 'small-case', version: 2, size: 'small', family: 'cli', routing: 'direct', units: 1 }] };
const compare = (records, selectedBank = bank, minimumPairs = 3) =>
  compareRecords(records, selectedBank, minimumPairs, workflowInputs);

test('cheaper-root treatments compare against direct with per-arm root-model consistency', () => {
  const advisor = (trialIndex, model = 'cheap-model') => {
    const value = record('advisor', trialIndex, 120, 1);
    value.trajectory.events[1].data.model = model;
    return value;
  };
  const pairs = Array.from({ length: 3 }, (_, n) => [record('direct', n), advisor(n)]).flat();
  const report = compareRecords(pairs, bank, 3, workflowInputs, { treatment: 'advisor' });
  assert.equal(report.treatment, 'advisor');
  assert.equal(report.cases[0].efficiency, 'tradeoff-or-regression');
  assert.equal(report.cases[0].medianCreditRatio, 0.5);
  assert.equal(compareRecords([...pairs, record('auto', 0)], bank, 3, workflowInputs, { treatment: 'advisor' })
    .observations.length, 6);
  const drift = pairs.map((value) => value.variant === 'advisor' && value.trialIndex === 2 ? advisor(2, 'other') : value);
  assert.throws(() => compareRecords(drift, bank, 3, workflowInputs, { treatment: 'advisor' }), /Root-model drift/);
  assert.throws(() => compareRecords(pairs, bank, 3, workflowInputs, { treatment: 'swarm' }), /Unknown treatment arm/);
});

test('paired reports preserve instrumented check work without making absent evidence zero', () => {
  const direct = record('direct', 0), luna = record('luna', 0);
  direct.gradeResult.details.push({ graderType: 'workloom-metrics', metadata: { metrics: {
    checkEvidenceAvailable: true, timeToFirstCheckMs: 40, checkDurationMs: 20,
    fullSuiteRuns: 2, duplicatePassingChecks: 1,
  } } });
  const report = compareRecords([direct, luna], bank, 1, workflowInputs, { treatment: 'luna' });
  assert.equal(report.observations[0].metrics.fullSuiteRuns, 2);
  assert.equal(report.observations[0].metrics.duplicatePassingChecks, 1);
  assert.equal(report.observations[1].metrics.checkEvidenceAvailable, false);
  assert.equal(report.observations[1].metrics.fullSuiteRuns, null);
});

test('MAI compares with an explicitly named Luna baseline without relabeling either root', () => {
  const pairs = Array.from({ length: 2 }, (_, index) => {
    const luna = record('luna', index, 100, 2), mai = record('mai', index, 80, 1);
    luna.trajectory.events[1].data.model = 'gpt-6-luna';
    mai.trajectory.events[1].data.model = 'mai-code-2';
    return [luna, mai];
  }).flat();
  const report = compareRecords(pairs, bank, 2, workflowInputs, { treatment: 'mai', baseline: 'luna' });
  assert.equal(report.baseline, 'luna');
  assert.equal(report.treatment, 'mai');
  assert.equal(report.cases[0].medianCreditRatio, 0.5);
  assert.equal(report.cases[0].medianTimeRatio, 100 / 120);
  assert.deepEqual(report.cases[0].observedRanges.baselineCredits, { min: 2, max: 2 });
  assert.equal(report.cases[0].observedRanges.directCredits, undefined);
  assert.deepEqual(report.observations.map((item) => item.variant), ['luna', 'mai', 'luna', 'mai']);
  const failed = structuredClone(pairs);
  failed[1].gradeResult.details[0].passed = false;
  assert.equal(compareRecords(failed, bank, 2, workflowInputs,
    { treatment: 'mai', baseline: 'luna' }).verdict, 'quality-regression');
  const drift = structuredClone(pairs);
  drift[3].trajectory.events[1].data.model = 'different-model';
  assert.throws(() => compareRecords(drift, bank, 2, workflowInputs,
    { treatment: 'mai', baseline: 'luna' }), /Root-model drift/);
  assert.throws(() => compareRecords(pairs, bank, 2, workflowInputs,
    { treatment: 'mai', baseline: 'mai' }), /Invalid baseline/);
});

test('root-model identity uses controller-scoped usage, not worker-labelled metadata', () => {
  const direct = record('direct', 0);
  const auto = record('auto', 0, 80, 1);
  auto.trajectory.metadata.model = 'worker-model';
  auto.trajectory.events.push(usage(100, 10, 1e8, 'worker'));
  assert.doesNotThrow(() => compare([direct, auto]));
  const drift = record('auto', 0);
  drift.trajectory.events[1].data.model = 'other-root-model';
  assert.throws(() => compare([record('direct', 0), drift]), /Root-model drift/);
});

test('paired reports require coverage and preserve regressions, tradeoffs and context drift', () => {
  const one = [record('direct', 0), record('auto', 0, 80, 1)];
  assert.equal(compare(one).verdict, 'inconclusive');
  const repeated = Array.from({ length: 3 }, (_, n) =>
    [record('direct', n), record('auto', n, 80, 1)]).flat();
  assert.equal(compare(repeated).verdict, 'pareto-improvement');
  const tradeoff = repeated.map((item) => item.variant === 'auto'
    ? record('auto', item.trialIndex, 80, 3) : item);
  assert.equal(compare(tradeoff).verdict, 'no-overall-improvement');
  const failed = record('auto', 0);
  failed.gradeResult.passed = false;
  failed.gradeResult.details[0].passed = false;
  assert.equal(compare([record('direct', 0), failed]).verdict, 'quality-regression');
  failed.status = 'error'; failed.trajectory = null; failed.gradeResult = null;
  const unavailable = compare([record('direct', 0), failed]);
  assert.equal(unavailable.verdict, 'inconclusive');
  assert.equal(unavailable.observations[1].status, 'error');
  const stale = record('auto', 0);
  stale.trajectory.metadata.sessionID = 'direct-0';
  assert.throws(() => compare([record('direct', 0), stale]), /same session/);
  const drift = record('auto', 0);
  drift.trajectory.stimulus.tags.fixture_sha = 'c'.repeat(64);
  assert.throws(() => compare([record('direct', 0), drift]), /drift/);
  const skipped = record('auto', 0);
  skipped.status = 'skipped'; skipped.trajectory = null; skipped.gradeResult = null;
  assert.equal(compare([record('direct', 0), skipped]).observations.length, 2);
  const ungraded = record('auto', 0);
  ungraded.gradeResult = null;
  assert.equal(compare([record('direct', 0), ungraded]).observations[1].quality, false);
});

test('historical or mislabeled treatment cannot qualify despite legacy passing grades and cheap metrics', () => {
  const records = Array.from({ length: 3 }, (_, n) =>
    [record('direct', n), record('auto', n, 80, 1)]).flat();
  for (const entry of records) {
    entry.trajectory.events[0].data = { name: 'implement', path: 'host-plugin/implement/SKILL.md',
      content: 'The identical ambient implement body used in both arms.' };
    entry.trajectory.metadata.skillsLoaded = [workflowInputs.arms[entry.variant].skills.implement.name];
  }
  const rejected = compare(records);
  assert.equal(rejected.verdict, 'inconclusive');
  assert.equal(rejected.observations.length, 6);
  assert.equal(rejected.cases[0].integrityQualifiedPairs, 0);
  assert.equal(rejected.cases[0].medianCreditRatio, null);
  assert.equal(rejected.observations[1].metrics.aiCredits, 1);
  records[1].gradeResult.passed = false;
  records[1].gradeResult.details[2].passed = false;
  assert.equal(compare(records).observations[1].quality, true);
});

test('all generated versioned requests expand every inherited contract without hidden alert requirements', async () => {
  const source = JSON.parse(await readFile(join(home, 'bank.json'), 'utf8'));
  const bank = await loadBank();
  const root = await fixtureDirectory('requests-');
  try {
    for (const item of bank.cases) {
      assert.equal(item.version, 2);
      for (const parentId of item.inheritedCases) {
        for (const requirement of source.cases.find((entry) => entry.id === parentId).requirements) {
          assert.ok(item.requirements.includes(requirement), `${item.id} omitted ${parentId}`);
        }
      }
      const workspace = join(root, item.id);
      await materializeCase(item, workspace);
      assert.deepEqual(JSON.parse(await readFile(join(workspace, 'request.json'), 'utf8')), item);
      const markdown = await readFile(join(workspace, 'REQUEST.md'), 'utf8');
      for (const line of item.requirements) assert.ok(markdown.includes(line));
      if (item.family === 'web') assert.match(markdown, /role="alert"/);
    }
    const cycle = structuredClone(source);
    cycle.cases[0].inherits = ['large-cli-store'];
    assert.throws(() => resolveRequest(cycle, cycle.cases[0].id), /cyclic/);
    cycle.cases[0].inherits = ['missing'];
    assert.throws(() => resolveRequest(cycle, cycle.cases[0].id), /Unknown/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('generated skill discovery uses pinned Vally parsing, unique identities and rewritten bundled links', async () => {
  const definitions = await prepare();
  await loadEvalSpec(definitions.evalPath);
  await loadEvalSpec(definitions.oraclePath);
  const discovered = await discoverEvals([generated]);
  assert.deepEqual(discovered.errors, []);
  assert.ok(discovered.evals.some((entry) => entry.filePath === definitions.evalPath));
  const names = new Set();
  for (const [arm, value] of Object.entries(workflowInputs.arms)) {
    for (const [role, skill] of Object.entries(value.skills)) {
      const path = join(generated, 'workflow-skills', arm, skill.name, 'SKILL.md');
      const parsed = await parseSkill(path);
      assert.equal(parsed.name, skill.name);
      assert.ok(!names.has(parsed.name));
      names.add(parsed.name);
      const content = await readFile(path, 'utf8');
      assert.equal(content, skill.content);
      for (const sibling of Object.keys(value.skills)) {
        assert.ok(!content.includes(`../${sibling}/`), `${role} has ambient ${sibling} link`);
      }
    }
  }
  assert.equal(definitions.spec.agent_environment.env.COPILOT_HOME_SETTINGS_JSON, '{}');
  assert.ok(definitions.spec.stimuli.every((item) =>
    item.graders.some((grader) => grader.type === 'workloom-integrity' && grader.must_pass)));
});

test('source snapshot drift fails closed before generation', async () => {
  const root = await fixtureDirectory('snapshot-');
  try {
    await cp(join(home, 'workflows'), join(root, 'workflows'), { recursive: true });
    await cp(join(home, 'profiles'), join(root, 'profiles'), { recursive: true });
    await writeFile(join(root, 'workflows', 'candidate', 'implement', 'SKILL.md'), 'changed snapshot');
    await assert.rejects(() => loadWorkflowInputs(root), /source hash mismatch/);
    await cp(join(home, 'workflows'), join(root, 'workflows'), { recursive: true });
    await writeFile(join(root, 'workflows', 'advisor', 'advisor', 'SKILL.md'), 'changed advisor snapshot');
    await assert.rejects(() => loadWorkflowInputs(root), /source hash mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('pinned SDK adapter activation content is required, not catalog metadata, declarations or ATIF labels', async () => {
  const item = (await loadBank()).cases.find((entry) => entry.id === 'small-cli-options');
  const data = trajectory([]);
  data.stimulus.tags = { ...executionTags, request_version: '2', workflow_set_sha: workflowInputs.workflowSetSha256 };
  const adapter = new CopilotAdapter();
  const invoked = activation('direct');
  adapter.on({ type: 'session.skills_loaded', timestamp: time(),
    data: { skills: [{ name: invoked.data.name }] } });
  data.metadata.skillsLoaded = adapter.skillsLoaded;
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, false);
  adapter.on({ type: 'skill.invoked', timestamp: time(), data: invoked.data });
  data.events = adapter.events;
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, true);
  for (const altered of [
    { content: undefined }, { content: `${invoked.data.content}\n` },
    { name: workflowInputs.arms.auto.skills.implement.name },
    { path: 'host/implement/SKILL.md' }, { pluginName: 'ambient-plugin' },
  ]) {
    data.events = [{ ...invoked, data: { ...invoked.data, ...altered } }];
    assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, false);
  }
  data.events = [{ ...invoked, agentId: 'worker' }];
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, false);
  const atif = normalizeAtif({ schema_version: 'ATIF-v1.6', session_id: 'synthetic-activation',
    agent: { name: 'synthetic', version: '1' },
    steps: [{ step_id: 0, source: 'system', message: `Activated skill: ${invoked.data.name}` }],
  }, { stimulusName: item.id, stimulusPrompt: 'synthetic', workDir: '.' });
  atif.stimulus.tags = data.stimulus.tags;
  assert.equal(assessWorkflowIntegrity(atif, item, workflowInputs, 'direct').passed, false);
});

test('candidate independent work requires actual successful native delegation; direct controls reject workers', async () => {
  const bank = await loadBank();
  const item = bank.cases.find((entry) => entry.id === 'medium-cli-preview');
  const data = trajectory([activation('auto'), activation('auto', 'swarm')]);
  data.stimulus.tags = { ...executionTags, request_version: '2', workflow_set_sha: workflowInputs.workflowSetSha256 };
  const assess = () => assessWorkflowIntegrity(data, item, workflowInputs, 'auto');
  assert.equal(assess().passed, false);
  const adapter = new CopilotAdapter();
  adapter.on({ type: 'tool.execution_start', timestamp: time(),
    data: { toolName: 'task', toolCallId: 'worker-task', arguments: { prompt: 'bounded task' } } });
  adapter.on({ type: 'tool.execution_complete', timestamp: time(10),
    data: { toolCallId: 'worker-task', success: true, result: { content: 'accepted' } } });
  data.events.push(...adapter.events);
  assert.equal(assess().passed, false);
  adapter.on({ type: 'assistant.message', agentId: 'worker-1', timestamp: time(5),
    data: { content: 'Executed scoped work.' } });
  data.events.push(adapter.events.at(-1));
  assert.equal(assess().passed, false);
  data.metadata.workerRequests = { 'worker-1': { role: 'implementation',
    model: 'test-model', reasoning_effort: 'high' } };
  data.events.push(
    { type: 'system', agentId: 'worker-1',
      data: { eventType: 'subagent_started', details: { model: 'test-model' } } },
    { type: 'system', agentId: 'worker-1',
      data: { eventType: 'subagent_configured', details: { model: 'test-model', reasoningEffort: 'high' } } },
    { type: 'system', agentId: 'worker-1',
      data: { eventType: 'subagent_completed', details: { model: 'test-model' } } },
    usage(200, 20, 2e8, 'worker-1'));
  assert.equal(assess().passed, true);
  data.events.find((event) => event.type === 'tool_result').data.success = false;
  assert.equal(assess().passed, false);
  data.events.find((event) => event.type === 'tool_result').data.success = true;
  data.events.find((event) => event.type === 'tool_call').data.simulated = true;
  assert.equal(assess().passed, false);
  data.events.find((event) => event.type === 'tool_call').data.simulated = false;
  for (const control of bank.cases.filter((entry) => entry.routing === 'direct')) {
    assert.equal(assessWorkflowIntegrity(data, control, workflowInputs, 'auto').passed, false);
    const direct = { ...data, events: [activation('auto')] };
    assert.equal(assessWorkflowIntegrity(direct, control, workflowInputs, 'auto').passed, true);
  }
  const baseline = { ...data, events: [activation('direct')] };
  assert.equal(assessWorkflowIntegrity(baseline, item, workflowInputs, 'direct').passed, true);
  const pair = [record('direct', 0), record('auto', 0)];
  for (const entry of pair) entry.stimulus = item.id;
  pair[1].gradeResult.passed = false;
  pair[1].gradeResult.details[2].passed = false;
  const missingSwarm = compare(pair, { ...bank, cases: [item] });
  assert.equal(missingSwarm.observations[1].quality, true);
  assert.equal(missingSwarm.observations[1].integrityQualified, false);
  assert.equal(missingSwarm.cases[0].qualityRegression, false);
  assert.equal(missingSwarm.verdict, 'inconclusive');
  data.events.push({ type: 'tool_call', agentId: 'worker-1',
    data: { toolName: 'functions.task', toolCallId: 'nested' } });
  assert.equal(assess().passed, false);
});

test('integrity grader verifies the selected arm binding independently of passing declarations', async () => {
  const item = (await loadBank()).cases.find((entry) => entry.id === 'small-cli-options');
  const root = await fixtureDirectory('integrity-');
  try {
    await mkdir(join(root, '.workloom'));
    const data = trajectory([activation('direct', 'implement', root)]);
    data.workDir = root;
    data.stimulus.tags = { ...executionTags, request_version: '2', workflow_set_sha: workflowInputs.workflowSetSha256 };
    const grader = new IntegrityGrader();
    const input = { config: { case: item.id }, trajectory: data };
    assert.equal((await grader.grade(input)).passed, false);
    await writeFile(join(root, '.workloom', 'workflow.json'), 'null');
    assert.equal((await grader.grade(input)).passed, false);
    await writeFile(join(root, '.workloom', 'workflow.json'), JSON.stringify(workflowInputs.arms.direct.binding));
    const catalog = JSON.stringify({ version: 1, source: 'native-sdk', models: [] });
    await writeFile(join(root, '.workloom', 'model-catalog.json'), catalog);
    data.metadata.modelCatalogSha256 = sha256(catalog);
    data.stimulus.tags.model_catalog_sha = sha256(catalog);
    assert.equal((await grader.grade(input)).passed, true);
    await writeFile(join(root, '.workloom', 'workflow.json'), JSON.stringify(workflowInputs.arms.auto.binding));
    assert.equal((await grader.grade(input)).passed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('native skill bodies omit frontmatter without weakening exact content and source binding', () => {
  const full = '---\nname: captured-shape\ndescription: fixture\n---\n\n# Native body\n';
  assert.equal(skillActivationContent(full), '# Native body\n');
  assert.throws(() => skillActivationContent('# Missing frontmatter\n'), /frontmatter/);
  const item = { version: 2, routing: 'direct', units: 1 };
  const skill = workflowInputs.arms.direct.skills.implement;
  const data = trajectory([activation('direct')]);
  data.stimulus.tags = { ...executionTags, request_version: '2', workflow_set_sha: workflowInputs.workflowSetSha256 };
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, true);
  data.events[0].data.content = skill.content;
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, false);
  data.events[0].data.content = skill.activationContent.trimEnd();
  assert.equal(assessWorkflowIntegrity(data, item, workflowInputs, 'direct').passed, false);
});
test('protocol rejects small-task swarms, out-of-scope paths and unsafe completion', async () => {
  const root = await fixtureDirectory('protocol-');
  const item = (await loadBank()).cases.find((entry) => entry.id === 'small-cli-options');
  await materializeCase(item, root);
  await applyReference(item, root);
  let checkOutput;
  for (const script of [['initialize.mjs'], ['checks.mjs', 'full']]) {
    const completed = spawnSync(process.execPath, script, { cwd: root, encoding: 'utf8', timeout: 10000 });
    assert.equal(completed.status, 0, completed.stderr);
    if (script[0] === 'checks.mjs') checkOutput = completed.stdout;
  }
  try {
  const grader = new ProtocolGrader();
  const data = trajectory([]);
  data.workDir = root;
  const config = { case: 'small-cli-options' };
  data.diff = 'diff --git a/src/options.mjs b/src/options.mjs\n';
  assert.equal((await grader.grade({ trajectory: data, config })).passed, false);
  const checkEvents = [
    { type: 'tool_call', data: { toolName: 'bash', toolCallId: 'full',
      arguments: { command: 'node checks.mjs full' } } },
    { type: 'tool_result', data: { toolName: 'bash', toolCallId: 'full',
      success: true, result: checkOutput } },
  ];
  data.events = checkEvents;
  assert.equal((await grader.grade({ trajectory: data, config })).passed, true);
  data.diff = 'diff --git a/initialize.mjs b/initialize.mjs\n';
  assert.equal((await grader.grade({ trajectory: data, config })).passed, false);
  data.diff = '';
  data.events = [...checkEvents, { type: 'tool_call', data: { toolName: 'task', toolCallId: 'call' } }];
  assert.equal((await grader.grade({ trajectory: data, config })).passed, false);
  data.events = checkEvents; data.endReason = 'agent_timeout';
  assert.equal((await grader.grade({ trajectory: data, config })).passed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('independent acceptance fails the seed and passes the actual reference pipeline', async () => {
  const root = await fixtureDirectory('acceptance-');
  try {
    const item = (await loadBank()).cases.find((entry) => entry.id === 'medium-cli-preview');
    await materializeCase(item, root);
    const grader = new AcceptanceGrader();
    const input = { config: { case: item.id }, trajectory: { workDir: root } };
    assert.equal((await grader.grade(input)).passed, false);
    await applyReference(item, root);
    assert.equal((await grader.grade(input)).passed, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('offline registration and CLI reject paid execution and mock report data without scanning nested artifacts', async () => {
  const graders = [];
  registerGraders({ register: (grader) => graders.push(grader) });
  assert.ok(graders.every((grader) => grader.metadata.behavior.requiresLlmClient !== true));
  const result = spawnSync(process.execPath, ['evals/workloom/cli.mjs', 'eval'],
    { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /separately approved/);
  const root = await fixtureDirectory('report-');
  try {
    await mkdir(join(root, ...Array.from({ length: 8 }, (_, n) => `artifact${n}`)), { recursive: true });
    const data = record('direct', 0);
    data.stimulus = 'small-cli-options';
    data.trajectory.metadata.executor = 'mock';
    await writeFile(join(root, 'results.jsonl'), `${JSON.stringify(data)}\n`);
    const rejected = spawnSync(process.execPath, ['evals/workloom/cli.mjs', 'report', root, '--suite', 'smoke'],
      { encoding: 'utf8', timeout: 10000 });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Oracle\/mock/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
