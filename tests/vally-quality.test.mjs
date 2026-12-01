import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generated } from '../evals/workloom/prepare.mjs';
import { JUDGE_SCHEMA, gateReceipt, judgePrompt, objectiveQuality, patchStats, qualitySummary, runJudge,
  workspaceChange } from '../evals/workloom/campaign/quality.mjs';
import { parseArguments } from '../evals/workloom/campaign/cli.mjs';

test('objective quality scores the change from the pinned start without benchmark instrumentation', async (t) => {
  await mkdir(join(generated, 'test-fixtures'), { recursive: true });
  const root = await mkdtemp(join(generated, 'test-fixtures', 'quality-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
    { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'Pin isolated repository starting state');
  const head = git('rev-parse', 'HEAD').trim();
  await mkdir(join(root, '.benchmark'));
  await writeFile(join(root, '.benchmark', 'initial-head.json'), JSON.stringify({ head }));
  await writeFile(join(root, 'src', 'a.mjs'), 'export const a = 2; // TODO tidy\n');
  await mkdir(join(root, 'tools'));
  await writeFile(join(root, 'tools', 'new.mjs'), 'export const b = 1;\nexport const c = 2;\n');
  await writeFile(join(root, 'notes.bak'), 'scratch\n');
  await mkdir(join(root, 'workloom-benchmark-v2-auto-swarm-x'));
  await writeFile(join(root, 'workloom-benchmark-v2-auto-swarm-x', 'SKILL.md'), '# bound skill\n');
  await writeFile(join(root, 'REQUEST.md'), '# request\n');
  const reference = patchStats('diff --git a/src/a.mjs b/src/a.mjs\n--- a/src/a.mjs\n+++ b/src/a.mjs\n' +
    '-export const a = 1;\n+export const a = 3;\n+export const z = 0;\n' +
    'diff --git a/docs/guide.md b/docs/guide.md\n--- /dev/null\n+++ b/docs/guide.md\n+# Guide\n');
  assert.deepEqual(reference.get('src/a.mjs'), { path: 'src/a.mjs', added: 2, removed: 1 });
  const change = workspaceChange(root);
  assert.equal(change.base, head);
  assert.deepEqual(change.files.map((file) => file.path).sort(), ['notes.bak', 'src/a.mjs', 'tools/new.mjs']);
  assert.match(change.diff, /\+\+\+ b\/tools\/new\.mjs\n\+export const b = 1;/);
  const quality = objectiveQuality(change, reference);
  assert.equal(quality.changedFiles, 3);
  assert.deepEqual(quality.extraSourceSample.sort(), ['notes.bak', 'tools/new.mjs']);
  assert.equal(quality.docsGap, true);
  assert.equal(quality.debrisLines, 1);
  assert.deepEqual(quality.debrisFiles, ['notes.bak']);
  assert.equal(quality.sizeRatio, 1.67);
  await writeFile(join(root, '.benchmark', 'last-check.json'), JSON.stringify({ exitCode: 0, inputSha256: 'old' }));
  assert.deepEqual(await gateReceipt(root, 'new'), { ran: true, passed: true, fresh: false });
  assert.deepEqual(await gateReceipt(root, 'old'), { ran: true, passed: true, fresh: true });
});

test('quality summary is quality-first: regressions or judged losses beyond the margin are not equivalent', () => {
  const entry = (sequence, id, variant) => ({ sequence, case: id, variant, replicate: 0, workspace: 'W' });
  const manifest = { cases: ['c1', 'c2', 'c3'], order: [entry(1, 'c1', 'direct'), entry(2, 'c1', 'fast'),
    entry(3, 'c2', 'direct'), entry(4, 'c2', 'fast'), entry(5, 'c3', 'direct'), entry(6, 'c3', 'fast')] };
  const trial = (sequence, minutes, credits) => ({ sequence, status: 'success', acceptancePassed: true,
    trialDurationMs: minutes * 60000, aiCredits: credits, inputTokens: credits * 1000, outputTokens: credits * 10 });
  const progress = { trials: [trial(1, 6, 50), trial(2, 5, 40), trial(3, 6, 50), trial(4, 5, 40),
    trial(5, 6, 50), trial(6, 5, 40)] };
  const scored = (failed) => ({ gate: { passed: true, fresh: true }, suite: { exitCode: failed ? 1 : 0, failed },
    objective: { sizeRatio: 1, extraSourceFiles: 0, debrisLines: 0, debrisFiles: [], docsGap: false, testFilesTouched: 1 } });
  const scores = (value) => ({ correctness: value, requirements: value, design: value, tests: value, hygiene: value });
  const judged = (delta) => ({ treatment: scores(4 + delta), direct: scores(4), delta, preferred: delta < 0 ? 'direct' : 'treatment' });
  const quality = { trials: { 'direct/c1#0': scored(0), 'fast/c1#0': scored(0), 'direct/c2#0': scored(0),
    'fast/c2#0': scored(2), 'direct/c3#0': scored(0), 'fast/c3#0': scored(0) },
  judgments: { 'fast/c1#0': judged(-0.4), 'fast/c2#0': judged(0), 'fast/c3#0': judged(1) } };
  const summary = qualitySummary(manifest, progress, quality, 'fast');
  assert.equal(summary.cases.c1.verdict, 'equivalent');
  assert.equal(summary.cases.c2.verdict, 'worse');
  assert.equal(summary.cases.c3.verdict, 'better');
  assert.equal(summary.verdict, 'not-equivalent');
  assert.deepEqual(summary.cases.c1.efficiency.fast, { trials: 1, passed: 1, medianMinutes: 5, medianCredits: 40,
    medianInputTokens: 40000, medianOutputTokens: 400 });
  assert.equal(summary.cases.c1.judge.byCriterion.tests, -0.4);
  assert.equal(qualitySummary(manifest, progress, { trials: {}, judgments: {} }, 'fast').verdict, 'incomplete');
});

test('the pairwise judge is blind, tool-less and schema-bound, and meters session credits', async () => {
  const calls = {};
  const createClient = async () => ({
    start: async () => { calls.started = true; },
    stop: async () => { calls.stopped = true; },
    createSession: async (config) => {
      calls.config = config;
      let listener;
      return { on: (handler) => { listener = handler; },
        sendAndWait: async (options) => {
          calls.options = options;
          listener({ type: 'assistant.usage', data: { inputTokens: 900, outputTokens: 80 } });
          listener({ type: 'session.usage_checkpoint', data: { totalNanoAiu: 2.5e9 } });
          return { data: { content: JSON.stringify({ a: { correctness: 9, requirements: 4, design: 4, tests: 0, hygiene: 3 },
            b: { correctness: 3, requirements: 3, design: 3, tests: 3, hygiene: 3 }, preferred: 'A', confidence: 'high',
            risks_a: 'r', risks_b: 's' }) } };
        },
        disconnect: async () => { calls.disconnected = true; } };
    } });
  const prompt = judgePrompt({ request: 'Build it.', diffA: '+a', diffB: '+b', limit: 10 });
  assert.match(prompt, /## Implementation A \(diff\)\n\+a[\s\S]*## Implementation B \(diff\)\n\+b/);
  assert.doesNotMatch(prompt, /direct|advisor|swarm|luna|treatment/i);
  const result = await runJudge({ prompt, model: 'judge-model', createClient });
  assert.deepEqual(calls.config.availableTools, []);
  assert.equal(calls.config.model, 'judge-model');
  assert.equal(calls.options.responseSchema, JUDGE_SCHEMA);
  assert.deepEqual(result.a, { correctness: 5, requirements: 4, design: 4, tests: 1, hygiene: 3 });
  assert.equal(result.aiCredits, 2.5);
  assert.equal(result.inputTokens, 900);
  assert.ok(calls.started && calls.disconnected && calls.stopped);
});

test('quality CLI options default to the suite without a paid judge and validate toggles', () => {
  assert.deepEqual(parseArguments(['quality', 'dir']), { command: 'quality', target: 'dir', suite: true,
    judge: false, judgeModel: 'claude-sonnet-5.5', maxJudgeCredits: 300 });
  assert.equal(parseArguments(['quality', 'dir', '--judge', 'on', '--max-judge-credits', '50']).maxJudgeCredits, 50);
  assert.throws(() => parseArguments(['quality', 'dir', '--suite', 'maybe']), /--suite must be on or off/);
});
