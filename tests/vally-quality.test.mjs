import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generated } from '../evals/workloom/prepare.mjs';
import { JUDGE_SCHEMA, QUALITY_VERSION, bindQualityToWorkspaces, gateReceipt, judgmentIdentity, judgePrompt,
  objectiveQuality, patchStats, qualitySummary, runJudge, validateJudgment, workspaceChange }
  from '../evals/workloom/campaign/quality.mjs';
import { parseArguments } from '../evals/workloom/campaign/cli.mjs';
import { qualityContract } from '../evals/workloom/quality/contracts.mjs';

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
  const { repositoryFingerprint } = await import('../evals/workloom/repositories/fingerprint.mjs');
  const fingerprint = await repositoryFingerprint(root);
  const manifest = { order: [{ workspace: root, variant: '', case: '', replicate: 0 }] };
  const cache = { trials: { '/#0': { fingerprint } } };
  assert.equal((await bindQualityToWorkspaces(manifest, cache)).trials['/#0'].currentFingerprint, fingerprint);
  await writeFile(join(root, 'src', 'a.mjs'), 'changed after scoring\n');
  assert.notEqual((await bindQualityToWorkspaces(manifest, cache)).trials['/#0'].currentFingerprint, fingerprint);
});

test('trusted suite executes nested test files and quality probes, retaining failures', async (t) => {
  const { trustedSuite } = await import('../evals/workloom/campaign/quality.mjs');
  const root = await mkdtemp(join(generated, 'test-fixtures', 'trusted-quality-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = "import test from 'node:test';\n";
  const script = "import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n" +
    " z.writestr('tests/pass.test.mjs',sys.argv[2])\n z.writestr('tests/nested/fail.test.mjs',sys.argv[3])\n";
  const zip = join(root, 'suite.zip'), probe = join(root, 'challenge.probe.mjs');
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', script, zip,
    source + "test('trusted pass',()=>{});\n",
    source + "test('trusted fail',()=>{throw new Error('behavior gap')});\n"]);
  await writeFile(probe, source + "test('[quality:semantics] probe pass',()=>{});\n");
  const result = await trustedSuite(root, zip, { probe });
  assert.equal(result.exitCode, 1);
  assert.equal(result.passed, 2);
  assert.equal(result.failed, 1);
  assert.ok(result.failing.includes('trusted fail'));
  assert.deepEqual(result.checks, [{ group: 'semantics', name: 'probe pass', passed: true }]);
});

test('quality summary is quality-first: regressions or judged losses beyond the margin are not equivalent', () => {
  const entry = (sequence, id, variant) => ({ sequence, case: id, variant, replicate: 0, workspace: 'W' });
  const manifest = { cases: ['c1', 'c2', 'c3'], order: [entry(1, 'c1', 'direct'), entry(2, 'c1', 'fast'),
    entry(3, 'c2', 'direct'), entry(4, 'c2', 'fast'), entry(5, 'c3', 'direct'), entry(6, 'c3', 'fast')] };
  manifest.order.forEach((entry) => { entry.runId = 'run'; });
  const trial = (sequence, minutes, credits) => ({ sequence, status: 'success', acceptancePassed: true,
    protocolPassed: true, integrityPassed: true,
    trialDurationMs: minutes * 60000, aiCredits: credits, inputTokens: credits * 1000, outputTokens: credits * 10 });
  const progress = { trials: [trial(1, 6, 50), trial(2, 5, 40), trial(3, 6, 50), trial(4, 5, 40),
    trial(5, 6, 50), trial(6, 5, 40)] };
  const scored = (failed) => ({ runId: 'run', fingerprint: 'f', currentFingerprint: 'f',
    gate: { passed: true, fresh: true }, suite: { exitCode: failed ? 1 : 0, passed: 5, cancelled: 0, failed },
    objective: { sizeRatio: 1, extraSourceFiles: 0, debrisLines: 0, debrisFiles: [], docsGap: false, testFilesTouched: 1 } });
  const scores = (value) => ({ correctness: value, requirements: value, design: value, tests: value, hygiene: value });
  const judged = (delta) => ({ treatment: scores(4 + delta), direct: scores(4), delta,
    confidence: 'high', risks: { treatment: '', direct: '' }, preferred: delta < 0 ? 'direct' : 'treatment' });
  const quality = { version: QUALITY_VERSION, trials: { 'direct/c1#0': scored(0), 'fast/c1#0': scored(0), 'direct/c2#0': scored(0),
    'fast/c2#0': scored(2), 'direct/c3#0': scored(0), 'fast/c3#0': scored(0) },
  judgments: { 'fast/c1#0': judged(0), 'fast/c2#0': judged(0), 'fast/c3#0': judged(1) } };
  for (let i = 0; i < manifest.order.length; i += 2) {
    const [direct, entry] = manifest.order.slice(i, i + 2);
    quality.judgments[`fast/${entry.case}#0`].identity = judgmentIdentity(entry, direct, quality.trials);
  }
  const summary = qualitySummary(manifest, progress, quality, 'fast');
  assert.equal(summary.cases.c1.verdict, 'sampled-quality-parity');
  assert.equal(summary.cases.c2.verdict, 'worse');
  assert.equal(summary.cases.c3.verdict, 'sampled-quality-parity');
  assert.equal(summary.verdict, 'not-equivalent');
  assert.deepEqual(summary.cases.c1.efficiency.fast, { trials: 1, planned: 1, passed: 1, medianMinutes: 5, medianCredits: 40,
    medianInputTokens: 40000, medianOutputTokens: 400 });
  assert.equal(summary.cases.c1.judge.byCriterion.tests, 0);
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
          return { data: { content: JSON.stringify({ a: { correctness: 5, requirements: 4, design: 4, tests: 3, hygiene: 3 },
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
  assert.deepEqual(result.a, { correctness: 5, requirements: 4, design: 4, tests: 3, hygiene: 3 });
  assert.equal(result.aiCredits, 2.5);
  assert.equal(result.inputTokens, 900);
  assert.ok(calls.started && calls.disconnected && calls.stopped);
});

test('quality CLI options default to the suite without a paid judge and validate toggles', () => {
  assert.deepEqual(parseArguments(['quality', 'dir']), { command: 'quality', target: 'dir', suite: true,
    judge: false, baseline: 'direct', judgeModel: 'claude-sonnet-5.5', maxJudgeCredits: 300 });
  assert.equal(parseArguments(['quality', 'dir', '--baseline', 'luna']).baseline, 'luna');
  assert.equal(parseArguments(['report', 'dir', '--baseline', 'luna']).baseline, 'luna');
  assert.equal(parseArguments(['quality', 'dir', '--judge', 'on', '--max-judge-credits', '50']).maxJudgeCredits, 50);
  assert.throws(() => parseArguments(['quality', 'dir', '--suite', 'maybe']), /--suite must be on or off/);
});

function qualityFixture() {
  const manifest = { cases: ['case'], order: [
    { sequence: 1, case: 'case', variant: 'direct', replicate: 0, runId: 'run' },
    { sequence: 2, case: 'case', variant: 'fast', replicate: 0, runId: 'run' },
  ] };
  const progress = { trials: manifest.order.map((entry) => ({ sequence: entry.sequence, status: 'success',
    acceptancePassed: true, protocolPassed: true, integrityPassed: true })) };
  const trial = () => ({ runId: 'run', fingerprint: 'f', currentFingerprint: 'f', suiteInputSha256: 'suite',
    gate: { passed: true, fresh: true }, suite: { exitCode: 0, passed: 5, failed: 0, cancelled: 0 },
    objective: { debrisLines: 0, debrisFiles: [], testFilesTouched: 1 } });
  const quality = { version: QUALITY_VERSION,
    trials: { 'direct/case#0': trial(), 'fast/case#0': trial() },
    judgments: { 'fast/case#0': { model: 'judge', effort: 'high', confidence: 'high',
      treatment: { correctness: 4, requirements: 4, design: 4, tests: 4, hygiene: 4 },
      direct: { correctness: 4, requirements: 4, design: 4, tests: 4, hygiene: 4 },
      risks: { treatment: '', direct: '' }, preferred: 'tie', delta: 0 } } };
  quality.judgments['fast/case#0'].identity = judgmentIdentity(manifest.order[1], manifest.order[0],
    quality.trials, 'judge', 'high');
  return { manifest, progress, quality, summary: () => qualitySummary(manifest, progress, quality, 'fast') };
}

test('quality gate exhaustively evaluates all 3125 five-criterion score combinations without averaging away defects', () => {
  const keys = ['correctness', 'requirements', 'design', 'tests', 'hygiene'];
  for (let encoded = 0; encoded < 3125; encoded++) {
    const f = qualityFixture();
    let remaining = encoded;
    for (const key of keys) {
      f.quality.judgments['fast/case#0'].treatment[key] = 1 + remaining % 5;
      remaining = Math.floor(remaining / 5);
    }
    // A forged cached aggregate cannot hide a critical or per-criterion loss.
    f.quality.judgments['fast/case#0'].delta = 100;
    const scores = f.quality.judgments['fast/case#0'].treatment;
    const good = keys.every((key) => scores[key] >= 4);
    assert.equal(f.summary().verdict === 'sampled-quality-parity', good, JSON.stringify(scores));
    assert.equal(f.summary().cases.case.functionalVerdict, 'observed-parity');
  }
});

test('missing, stale, low-confidence and failed evidence never yields quality equivalence', () => {
  const mutations = [
    (f) => { f.progress.trials.pop(); },
    (f) => { f.manifest.order.push({ ...f.manifest.order[1], sequence: 3, replicate: 1 }); },
    (f) => { delete f.quality.trials['fast/case#0']; },
    (f) => { f.quality.version--; },
    (f) => { f.quality.trials['fast/case#0'].currentFingerprint = 'edited'; },
    (f) => { f.quality.trials['fast/case#0'].runId = 'different-run'; },
    (f) => { f.quality.trials['fast/case#0'].gate.fresh = false; },
    (f) => { f.quality.trials['fast/case#0'].gate.passed = false; },
    (f) => { delete f.quality.trials['fast/case#0'].suite; },
    (f) => { f.quality.trials['fast/case#0'].suite.exitCode = null; },
    (f) => { f.quality.trials['fast/case#0'].suite.passed = 0; },
    (f) => { f.quality.trials['fast/case#0'].suite.cancelled = 1; },
    (f) => { f.progress.trials[1].protocolPassed = false; },
    (f) => { f.progress.trials[1].integrityPassed = false; },
    (f) => { f.progress.trials[1].acceptancePassed = false; },
    (f) => { delete f.quality.judgments['fast/case#0']; },
    (f) => { f.quality.judgments['fast/case#0'].confidence = 'low'; },
    (f) => { f.quality.judgments['fast/case#0'].model = 'changed-judge'; },
    (f) => { f.quality.trials['fast/case#0'].suiteInputSha256 = 'changed-suite'; },
    (f) => { f.quality.judgments['fast/case#0'].treatment.tests = '5'; },
  ];
  assert.equal(qualityFixture().summary().verdict, 'sampled-quality-parity');
  for (const mutate of mutations) {
    const f = qualityFixture();
    mutate(f);
    assert.notEqual(f.summary().verdict, 'sampled-quality-parity', String(mutate));
  }
  const f = qualityFixture();
  for (const scores of ['treatment', 'direct']) {
    Object.assign(f.quality.judgments['fast/case#0'][scores],
      { correctness: 3, requirements: 3, design: 3, tests: 3, hygiene: 3 });
  }
  assert.equal(f.summary().cases.case.verdict, 'review-concerns', 'subjective concerns are separate from functional results');
  assert.equal(f.summary().cases.case.functionalVerdict, 'observed-parity');
});

test('judge validation rejects incomplete or coercible scores rather than manufacturing evidence', () => {
  const valid = { a: { correctness: 4, requirements: 4, design: 4, tests: 4, hygiene: 4 },
    b: { correctness: 4, requirements: 4, design: 4, tests: 4, hygiene: 4 },
    preferred: 'tie', confidence: 'medium', risks_a: '', risks_b: '' };
  for (const value of [undefined, null, 0, 6, 3.5, '4', NaN]) {
    assert.throws(() => validateJudgment({ ...valid, a: { ...valid.a, correctness: value } }), /Invalid judge evidence/);
  }
  assert.equal(validateJudgment(valid), valid);
});

test('quality evidence compares MAI with Luna and cannot borrow judgments from a different baseline', () => {
  const f = qualityFixture();
  const [control, treatment] = f.manifest.order;
  control.variant = 'luna';
  treatment.variant = 'mai';
  f.quality.trials['luna/case#0'] = f.quality.trials['direct/case#0'];
  f.quality.trials['mai/case#0'] = f.quality.trials['fast/case#0'];
  const judgment = f.quality.judgments['fast/case#0'];
  judgment.baseline = 'luna';
  judgment.control = judgment.direct;
  judgment.identity = judgmentIdentity(treatment, control, f.quality.trials, judgment.model, judgment.effort);
  f.quality.judgments['mai/case#0'] = judgment;
  const report = () => qualitySummary(f.manifest, f.progress, f.quality, 'mai', { baseline: 'luna' });
  assert.equal(report().verdict, 'sampled-quality-parity');
  assert.deepEqual(Object.keys(report().cases.case.efficiency), ['mai', 'luna']);
  assert.equal(report().cases.case.judge.baselineMean, 4);
  assert.equal(report().cases.case.judge.directMean, undefined);
  judgment.baseline = 'direct';
  assert.equal(report().verdict, 'observed-functional-parity');
});

test('low-confidence scores cannot manufacture a functional regression', () => {
  const f = qualityFixture();
  const judgment = f.quality.judgments['fast/case#0'];
  judgment.treatment.correctness = 2;
  judgment.confidence = 'low';
  assert.equal(f.summary().cases.case.reviewerVerdict, 'inconclusive');
  assert.equal(f.summary().cases.case.functionalVerdict, 'observed-parity');
  assert.equal(f.summary().verdict, 'observed-functional-parity');
  f.quality.judgments = {};
  f.quality.review = { requested: true };
  assert.equal(f.summary().cases.case.reviewerVerdict, 'inconclusive');
  assert.equal(f.summary().verdict, 'observed-functional-parity');
});

test('functional parity requires every declared boundary group to be observed', () => {
  const f = qualityFixture();
  const id = 'repo-sheet-calc';
  f.manifest.cases = [id];
  for (const entry of f.manifest.order) entry.case = id;
  f.quality.trials[`direct/${id}#0`] = f.quality.trials['direct/case#0'];
  f.quality.trials[`fast/${id}#0`] = f.quality.trials['fast/case#0'];
  f.quality.judgments = {};
  const report = () => qualitySummary(f.manifest, f.progress, f.quality, 'fast');
  assert.equal(report().verdict, 'incomplete');
  for (const arm of ['direct', 'fast']) f.quality.trials[`${arm}/${id}#0`].suite.checks =
    qualityContract(id).groups.flatMap((group) => Array.from({ length: qualityContract(id).checkCounts[group] },
      (_, index) => ({ group, name: `${group}-${index}`, passed: true })));
  assert.equal(report().verdict, 'observed-functional-parity');
  const saved = f.quality.trials[`fast/${id}#0`].suite.checks.pop();
  assert.equal(report().verdict, 'incomplete');
  f.quality.trials[`fast/${id}#0`].suite.checks.push(saved);
  f.quality.trials[`fast/${id}#0`].suite.checks[0].passed = false;
  f.quality.trials[`fast/${id}#0`].suite.failed = 1;
  f.quality.trials[`fast/${id}#0`].suite.exitCode = 1;
  assert.equal(report().verdict, 'not-equivalent');
  assert.equal(report().cases[id].objective.fast.boundaryGroups.serialization.failed, 1);
});
