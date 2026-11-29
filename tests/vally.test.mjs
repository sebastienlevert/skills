import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { computeMetrics } from '@microsoft/vally';
import { normalizeAtif, summarizeTrajectory, compareRecords } from '../evals/workloom/metrics.mjs';
import { AcceptanceGrader, ProtocolGrader, registerGraders } from '../evals/workloom/graders.mjs';
import { loadBank, materializeCase, applyReference } from '../evals/workloom/prepare.mjs';

const time = (ms = 0) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const usage = (input, output, amount, agentId) => ({
  type: 'token_usage', timestamp: time(), ...(agentId && { agentId }),
  data: { inputTokens: input, outputTokens: output, cacheReadTokens: input / 2,
    cacheWriteTokens: input / 4, model: 'test-model',
    ...(amount === undefined ? {} : { cost: { provider: 'github-copilot', unit: 'nano-aiu', amount } }) },
});
const trajectory = (events, duration = 100, sessionID = 'synthetic-session') => ({
  id: sessionID, stimulus: { name: 'case', prompt: 'synthetic unit fixture',
    tags: { fixture_sha: 'a'.repeat(64), bank_sha: 'b'.repeat(64) } },
  events, metrics: computeMetrics(events), output: 'synthetic unit output', diff: '',
  workDir: '.', metadata: { model: 'test-model', skillsLoaded: [], executor: 'copilot-sdk',
    sessionID, startedAt: time(), completedAt: time(duration) },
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
  const data = trajectory([usage(1000, 100, credits * 1e9)], duration, `${variant}-${trialIndex}`);
  data.stimulus.name = 'small-case';
  return { type: 'trial-result', runId: 'synthetic-unit-pairs', stimulus: 'small-case',
    variant, trialIndex, durationMs: duration + 20, status: 'success',
    trajectory: data, gradeResult: { passed: true, details: [
      { graderType: 'workloom-acceptance', passed: true },
      { graderType: 'workloom-protocol', passed: true },
    ] } };
}
const bank = { policy: 'quality-gated-pareto',
  cases: [{ id: 'small-case', size: 'small', family: 'cli', routing: 'direct' }] };

test('paired reports require coverage and preserve regressions, tradeoffs and context drift', () => {
  const one = [record('direct', 0), record('auto', 0, 80, 1)];
  assert.equal(compareRecords(one, bank).verdict, 'inconclusive');
  const repeated = Array.from({ length: 3 }, (_, n) =>
    [record('direct', n), record('auto', n, 80, 1)]).flat();
  assert.equal(compareRecords(repeated, bank).verdict, 'pareto-improvement');
  const tradeoff = repeated.map((item) => item.variant === 'auto'
    ? record('auto', item.trialIndex, 80, 3) : item);
  assert.equal(compareRecords(tradeoff, bank).verdict, 'no-overall-improvement');
  const failed = record('auto', 0);
  failed.status = 'error'; failed.trajectory = null; failed.gradeResult = null;
  assert.equal(compareRecords([record('direct', 0), failed], bank).verdict, 'quality-regression');
  const stale = record('auto', 0);
  stale.trajectory.metadata.sessionID = 'direct-0';
  assert.throws(() => compareRecords([record('direct', 0), stale], bank), /same session/);
  const drift = record('auto', 0);
  drift.trajectory.stimulus.tags.fixture_sha = 'c'.repeat(64);
  assert.throws(() => compareRecords([record('direct', 0), drift], bank), /drift/);
  const skipped = record('auto', 0);
  skipped.status = 'skipped'; skipped.trajectory = null; skipped.gradeResult = null;
  assert.equal(compareRecords([record('direct', 0), skipped], bank).observations.length, 2);
});

test('protocol rejects small-task swarms, out-of-scope paths and unsafe completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workloom-protocol-'));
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
  const root = await mkdtemp(join(tmpdir(), 'workloom-vally-'));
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
  const root = await mkdtemp(join(tmpdir(), 'workloom-report-'));
  try {
    await mkdir(join(root, ...Array.from({ length: 8 }, (_, n) => `artifact${n}`)), { recursive: true });
    const data = record('direct', 0);
    data.stimulus = 'small-cli-options';
    data.trajectory.metadata.executor = 'mock';
    await writeFile(join(root, 'results.jsonl'), `${JSON.stringify(data)}\n`);
    const rejected = spawnSync(process.execPath, ['evals/workloom/cli.mjs', 'report', root],
      { encoding: 'utf8', timeout: 10000 });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Oracle\/mock/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
