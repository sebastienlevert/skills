// Quality scoring for finished campaign trials, kept separate from grading so it can be added to past campaigns.
// Objective signals come from each final workspace (change scope, hygiene, gate receipt) and an optional trusted
// full-suite run of the reference tests; an optional blind pairwise judge compares each treatment trial with the
// matched direct trial. Results are cached in <campaign>/quality.json; report merges them into an equivalence verdict.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, readdir, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { home } from '../prepare.mjs';
import { readManifest, readOptionalJson, readProgress, slotWorkspace, trialKey, writeJsonAtomic } from './campaign.mjs';

export const QUALITY_VERSION = 1;
export const CRITERIA = ['correctness', 'requirements', 'design', 'tests', 'hygiene'];
export const EQUIVALENCE_MARGIN = 0.5;
const INSTRUMENTATION = /^(\.benchmark|\.workloom|\.git|node_modules|workloom-benchmark-[^/]+)(\/|$)|^(AGENTS|REQUEST)\.md$/;
const isTest = (path) => /^tests\//.test(path) || /\.test\.[cm]?js$/.test(path);
const isDoc = (path) => /\.md$/i.test(path);
const DEBRIS_LINE = /\b(TODO|FIXME|XXX|HACK)\b|\bdebugger\s*;/;
const DEBRIS_FILE = /\.(bak|orig|tmp|log|rej)$|(^|\/)(scratch|tmp)[^/]*$|(^|\/)[^/]*plan[^/]*\.json$/i;
const python = process.platform === 'win32' ? 'python' : 'python3';
const median = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const round = (value, digits = 2) => value === null || value === undefined ? null : Number(value.toFixed(digits));

// Per-file added/removed line counts from a unified diff.
export function patchStats(text) {
  const files = new Map();
  let current;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const header = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (header) { current = { path: header[2], added: 0, removed: 0 }; files.set(current.path, current); continue; }
    if (!current || line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) current.added++;
    else if (line.startsWith('-')) current.removed++;
  }
  return files;
}

// The agent's complete product change against the pinned starting commit, excluding benchmark instrumentation.
export function workspaceChange(workspace) {
  const git = (args) => execFileSync('git', ['-c', 'core.quotepath=off', ...args],
    { cwd: workspace, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const headFile = join(workspace, '.benchmark', 'initial-head.json');
  const pinned = existsSync(headFile) ? JSON.parse(readFileSync(headFile, 'utf8')).head : null;
  const base = pinned ?? git(['rev-list', '--max-parents=0', 'HEAD']).trim().split('\n')[0];
  const tracked = git(['diff', '--no-renames', '--numstat', base, '--']).split('\n').filter(Boolean)
    .map((line) => line.split('\t')).map(([added, removed, path]) =>
      ({ path, added: Number(added) || 0, removed: Number(removed) || 0, untracked: false }))
    .filter((file) => !INSTRUMENTATION.test(file.path));
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)
    .filter((path) => !INSTRUMENTATION.test(path));
  let diff = tracked.length ? git(['diff', '--no-renames', base, '--', ...tracked.map((file) => file.path)]) : '';
  const files = [...tracked];
  for (const path of untracked) {
    let text = '';
    try {
      const bytes = readFileSync(join(workspace, path));
      text = bytes.length > 1048576 || bytes.includes(0) ? '' : bytes.toString('utf8');
    } catch { text = ''; }
    const lines = text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
    files.push({ path, added: lines.length, removed: 0, untracked: true });
    diff += `diff --git a/${path} b/${path}\nnew file\n--- /dev/null\n+++ b/${path}\n` +
      lines.map((line) => `+${line}`).join('\n') + '\n';
  }
  return { base, files, diff };
}

// Objective change quality relative to the reference patch. Flags are descriptive, not a hidden score.
export function objectiveQuality(change, reference) {
  const product = change.files;
  const lines = (files) => files.reduce((sum, file) => sum + file.added + file.removed, 0);
  const source = product.filter((file) => !isTest(file.path) && !isDoc(file.path));
  const referenceFiles = [...reference.keys()];
  const referenceSource = referenceFiles.filter((path) => !isTest(path) && !isDoc(path));
  const referenceSourceLines = referenceSource.reduce((sum, path) =>
    sum + reference.get(path).added + reference.get(path).removed, 0);
  const addedLines = change.diff.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  const extraSource = source.map((file) => file.path).filter((path) => !reference.has(path));
  return {
    changedFiles: product.length, addedLines: product.reduce((sum, file) => sum + file.added, 0),
    removedLines: product.reduce((sum, file) => sum + file.removed, 0),
    sourceLines: lines(source), testFilesTouched: product.filter((file) => isTest(file.path)).length,
    docFilesTouched: product.filter((file) => isDoc(file.path)).length,
    extraSourceFiles: extraSource.length, extraSourceSample: extraSource.slice(0, 8),
    docsGap: referenceFiles.some(isDoc) && !product.some((file) => isDoc(file.path)),
    debrisLines: addedLines.filter((line) => DEBRIS_LINE.test(line)).length,
    debrisFiles: product.filter((file) => file.untracked && DEBRIS_FILE.test(file.path)).map((file) => file.path),
    sizeRatio: referenceSourceLines ? round(lines(source) / referenceSourceLines) : null,
  };
}

export async function gateReceipt(workspace, fingerprint) {
  const receipt = await readOptionalJson(join(workspace, '.benchmark', 'last-check.json'));
  if (!receipt) return { ran: false, passed: false, fresh: false };
  return { ran: true, passed: receipt.exitCode === 0,
    fresh: Boolean(fingerprint) && receipt.inputSha256 === fingerprint };
}

const SUITE_SKIP = new Set(['.git', 'node_modules', 'tests', '.benchmark', '.workloom']);
// Runs the reference commit's complete test directory against a mirror of the candidate (never the workspace).
export async function trustedSuite(workspace, testsZip, { timeoutMs = 300000 } = {}) {
  const mirror = await mkdtemp(join(tmpdir(), 'workloom-quality-'));
  try {
    for (const entry of await readdir(workspace, { withFileTypes: true })) {
      if (SUITE_SKIP.has(entry.name) || entry.name.startsWith('workloom-benchmark-')) continue;
      await cp(join(workspace, entry.name), join(mirror, entry.name), { recursive: true });
    }
    execFileSync(python, ['-m', 'zipfile', '-e', testsZip, mirror], { timeout: 60000, stdio: 'ignore' });
    if (existsSync(join(workspace, 'node_modules'))) {
      await symlink(join(workspace, 'node_modules'), join(mirror, 'node_modules'), 'junction');
    }
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const started = Date.now();
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: mirror, encoding: 'utf8',
      timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env });
    const count = (name) => Number(result.stdout?.match(new RegExp(`# ${name} (\\d+)`))?.[1] ?? 0);
    const failing = (result.stdout ?? '').split(/\r?\n/).filter((line) => /^not ok \d+/.test(line))
      .map((line) => line.replace(/^not ok \d+ - /, '')).slice(0, 10);
    return { exitCode: result.status, passed: count('pass'), failed: count('fail'), skipped: count('skipped'),
      cancelled: count('cancelled'), durationMs: Date.now() - started, failing };
  } finally {
    await unlink(join(mirror, 'node_modules')).catch(() => {});
    await rm(mirror, { recursive: true, force: true });
  }
}

export const JUDGE_SCHEMA = (() => {
  // Plain integers: some providers reject numeric bounds in strict schemas, so scores are clamped after parsing.
  const scores = { type: 'object', additionalProperties: false, required: CRITERIA,
    properties: Object.fromEntries(CRITERIA.map((name) => [name, { type: 'integer' }])) };
  return { type: 'object', additionalProperties: false,
    required: ['a', 'b', 'preferred', 'confidence', 'risks_a', 'risks_b'],
    properties: { a: scores, b: scores, preferred: { type: 'string', enum: ['A', 'B', 'tie'] },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      risks_a: { type: 'string' }, risks_b: { type: 'string' } } };
})();

const clip = (text, limit) => text.length <= limit ? text
  : `${text.slice(0, limit)}\n[... ${text.length - limit} more characters of this diff were omitted ...]\n`;

export function judgePrompt({ request, diffA, diffB, limit = 90000 }) {
  return 'You review two independent implementations, A and B, of the same request in the same repository. ' +
    'Both passed the same automated acceptance tests, so judge what the tests may not show. Score each from 1 ' +
    '(poor) to 5 (excellent) on:\n' +
    '- correctness: likely behavior beyond the tests (edge cases, error handling, no regressions or unsafe paths)\n' +
    '- requirements: every stated requirement is met, including documentation and conventions it names\n' +
    '- design: clarity, structure, naming, no needless duplication, consistency with the codebase\n' +
    '- tests: quality of the tests the change adds or updates (3 when the request needs none)\n' +
    '- hygiene: scope discipline, no unrelated edits, debug leftovers, dead code or stray files\n' +
    'Judge substance, not length: do not reward verbosity or penalize concision. Then state which change you ' +
    'would rather merge (or tie) with your confidence, and the most important risk in each (one sentence each).\n\n' +
    `## Request\n${clip(request, 20000)}\n\n## Implementation A (diff)\n${clip(diffA, limit)}\n\n` +
    `## Implementation B (diff)\n${clip(diffB, limit)}\n`;
}

// One blind, tool-less, schema-constrained judgment; returns the parsed scores and the metered credits.
export async function runJudge({ prompt, model, effort = 'high', createClient, timeoutMs = 600000 }) {
  const client = await createClient();
  let credits = 0, inputTokens = 0, outputTokens = 0, session;
  try {
    await client.start();
    session = await client.createSession({ model, reasoningEffort: effort, availableTools: [],
      workingDirectory: tmpdir(), onPermissionRequest: () => ({ kind: 'reject', feedback: 'The judge has no tools.' }) });
    session.on((event) => {
      // Session checkpoints carry cumulative AI units; usage events carry token counts.
      if (event.type === 'session.usage_checkpoint' && Number.isFinite(event.data?.totalNanoAiu)) {
        credits = Math.max(credits, event.data.totalNanoAiu / 1e9);
      }
      if (event.type !== 'assistant.usage') return;
      inputTokens += event.data?.inputTokens ?? 0;
      outputTokens += event.data?.outputTokens ?? 0;
    });
    const reply = await session.sendAndWait({ prompt, responseSchema: JUDGE_SCHEMA }, timeoutMs);
    const content = reply?.data?.content ?? '';
    const parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
    const clamp = (scores) => Object.fromEntries(CRITERIA.map((name) =>
      [name, Math.min(5, Math.max(1, Math.round(Number(scores?.[name]) || 1)))]));
    if (!['A', 'B', 'tie'].includes(parsed.preferred)) throw new Error('Judge returned no valid preference');
    return { ...parsed, a: clamp(parsed.a), b: clamp(parsed.b), aiCredits: round(credits, 4), inputTokens, outputTokens };
  } finally {
    if (session) await session.disconnect().catch(() => {});
    await client.stop().catch(() => {});
  }
}

const overall = (scores) => mean(CRITERIA.map((name) => scores[name]));
const pairKey = (arm, entry) => `${arm}/${entry.case}#${entry.replicate}`;
// Deterministic blind order per pair so reruns of the cache are reproducible.
const treatmentIsA = (key) => createHash('sha256').update(key).digest()[0] % 2 === 0;

export async function scoreCampaign(dir, { suite = true, judge = false, judgeModel = 'claude-sonnet-5.5',
  judgeEffort = 'high', maxJudgeCredits = 300, createClient, log = () => {} } = {}) {
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  const progress = await readProgress(dir, manifest);
  const { loadRepositoryBank } = await import('../repositories.mjs');
  const { repositoryFingerprint } = await import('../repositories/fingerprint.mjs');
  const bank = await loadRepositoryBank();
  const frozen = join(home, 'repositories', 'frozen');
  const path = join(dir, 'quality.json');
  const cache = await readOptionalJson(path) ?? { version: QUALITY_VERSION, trials: {}, judgments: {} };
  const recorded = new Map(progress.trials.map((trial) => [trial.sequence, trial]));
  const entries = manifest.order.filter((entry) => recorded.get(entry.sequence)?.status === 'success');
  const references = new Map();
  for (const entry of entries) {
    const workspace = slotWorkspace(entry);
    if (!existsSync(workspace)) continue;
    const source = bank.sources.tasks.find((task) => task.id === entry.case);
    if (!references.has(entry.case)) {
      references.set(entry.case, patchStats(await readFile(join(frozen, source.patch), 'utf8')));
    }
    const fingerprint = await repositoryFingerprint(workspace);
    const key = trialKey(entry);
    const cached = cache.trials[key];
    if (cached?.fingerprint === fingerprint && cached.runId === entry.runId && (!suite || cached.suite)) continue;
    log(`objective ${key}`);
    const change = workspaceChange(workspace);
    const trial = { runId: entry.runId, fingerprint, objective: objectiveQuality(change, references.get(entry.case)),
      gate: await gateReceipt(workspace, fingerprint), suite: cached?.fingerprint === fingerprint ? cached.suite : null };
    if (suite && !trial.suite) {
      log(`suite ${key}`);
      trial.suite = await trustedSuite(workspace, join(frozen, source.tests));
    }
    cache.trials[key] = trial;
    await writeJsonAtomic(path, { ...cache, version: QUALITY_VERSION, generatedAt: new Date().toISOString() });
  }
  if (judge) {
    if (!createClient) throw new Error('Judging needs an authenticated client factory');
    let spent = Object.values(cache.judgments).reduce((sum, item) => sum + (item.aiCredits ?? 0), 0);
    for (const arm of manifest.arms.filter((name) => name !== 'direct')) {
      for (const entry of entries.filter((item) => item.variant === arm)) {
        const direct = entries.find((item) => item.variant === 'direct' && item.case === entry.case &&
          item.replicate === entry.replicate);
        const key = pairKey(arm, entry);
        const identity = direct && [entry, direct].map((item) =>
          `${item.sequence}:${cache.trials[trialKey(item)]?.fingerprint ?? 'unscored'}`).join('|');
        if (!direct || cache.judgments[key]?.identity === identity) continue;
        if (spent >= maxJudgeCredits) { log(`judge budget ${maxJudgeCredits} reached; ${key} left unjudged`); continue; }
        const a = treatmentIsA(key);
        const treatmentDiff = workspaceChange(slotWorkspace(entry)).diff;
        const directDiff = workspaceChange(slotWorkspace(direct)).diff;
        const request = await readFile(join(slotWorkspace(direct), 'REQUEST.md'), 'utf8');
        log(`judge ${key}`);
        const verdict = await runJudge({ prompt: judgePrompt({ request, diffA: a ? treatmentDiff : directDiff,
          diffB: a ? directDiff : treatmentDiff }), model: judgeModel, effort: judgeEffort, createClient });
        const treatment = a ? verdict.a : verdict.b, control = a ? verdict.b : verdict.a;
        const preferred = verdict.preferred === 'tie' ? 'tie'
          : (verdict.preferred === 'A') === a ? 'treatment' : 'direct';
        cache.judgments[key] = { identity, model: judgeModel, effort: judgeEffort,
          treatmentWas: a ? 'A' : 'B', treatment, direct: control, preferred, confidence: verdict.confidence,
          risks: { treatment: a ? verdict.risks_a : verdict.risks_b, direct: a ? verdict.risks_b : verdict.risks_a },
          delta: round(overall(treatment) - overall(control)), aiCredits: verdict.aiCredits,
          inputTokens: verdict.inputTokens, outputTokens: verdict.outputTokens };
        spent += verdict.aiCredits ?? 0;
        await writeJsonAtomic(path, { ...cache, version: QUALITY_VERSION, generatedAt: new Date().toISOString() });
      }
    }
  }
  return { path, trials: Object.keys(cache.trials).length, judgments: Object.keys(cache.judgments).length,
    judgeCredits: round(Object.values(cache.judgments).reduce((sum, item) => sum + (item.aiCredits ?? 0), 0)) };
}

// Merges efficiency (time, credits, tokens) with quality for one treatment arm; the verdict is quality-first:
// a treatment is equivalent only when it shows no objective regression and its judged quality is within margin.
export function qualitySummary(manifest, progress, quality, arm) {
  const trials = new Map(progress.trials.map((trial) => [trial.sequence, trial]));
  const cases = {};
  for (const id of manifest.cases) {
    const rows = (variant) => manifest.order.filter((entry) => entry.case === id && entry.variant === variant)
      .map((entry) => ({ entry, trial: trials.get(entry.sequence), quality: quality?.trials?.[trialKey(entry)] }))
      .filter((row) => row.trial);
    const efficiency = (list) => {
      const done = list.filter((row) => row.trial.status === 'success');
      return { trials: list.length, passed: done.filter((row) => row.trial.acceptancePassed).length,
        medianMinutes: round(median(done.map((row) => row.trial.trialDurationMs / 60000)), 1),
        medianCredits: round(median(done.map((row) => row.trial.aiCredits)), 1),
        medianInputTokens: median(done.map((row) => row.trial.inputTokens)),
        medianOutputTokens: median(done.map((row) => row.trial.outputTokens)) };
    };
    const objective = (list) => {
      const scored = list.filter((row) => row.quality);
      if (!scored.length) return null;
      const pick = (fn) => scored.map((row) => fn(row.quality));
      return { scored: scored.length,
        gatePassedFresh: pick((q) => q.gate.passed && q.gate.fresh).filter(Boolean).length,
        suitePassed: pick((q) => q.suite ? q.suite.exitCode === 0 && q.suite.failed === 0 : null)
          .filter((value) => value === true).length,
        suiteFailures: pick((q) => q.suite?.failed ?? 0).reduce((sum, value) => sum + value, 0),
        medianSizeRatio: median(pick((q) => q.objective.sizeRatio)),
        extraSourceFiles: pick((q) => q.objective.extraSourceFiles).reduce((sum, value) => sum + value, 0),
        debris: pick((q) => q.objective.debrisLines + q.objective.debrisFiles.length).reduce((s, v) => s + v, 0),
        docsGaps: pick((q) => q.objective.docsGap).filter(Boolean).length,
        testFilesTouched: median(pick((q) => q.objective.testFilesTouched)) };
    };
    const treated = rows(arm), control = rows('direct');
    const judged = Object.entries(quality?.judgments ?? {})
      .filter(([key]) => key.startsWith(`${arm}/${id}#`)).map(([, value]) => value);
    const objectiveRegression = treated.some((row) => {
      const peer = control.find((item) => item.entry.replicate === row.entry.replicate);
      if (!peer) return false;
      if (peer.trial.acceptancePassed && !row.trial.acceptancePassed) return true;
      const failures = (item) => item.quality?.suite?.failed ?? 0;
      return Boolean(row.quality?.suite && peer.quality?.suite) && failures(row) > failures(peer);
    });
    const delta = judged.length ? round(mean(judged.map((item) => item.delta))) : null;
    const verdict = objectiveRegression ? 'worse'
      : delta === null ? (treated.some((row) => row.quality) ? 'objective-equivalent' : 'unscored')
        : delta >= EQUIVALENCE_MARGIN ? 'better' : delta >= -EQUIVALENCE_MARGIN ? 'equivalent' : 'worse';
    cases[id] = { efficiency: { [arm]: efficiency(treated), direct: efficiency(control) },
      objective: { [arm]: objective(treated), direct: objective(control) },
      judge: judged.length ? { pairs: judged.length, meanDelta: delta,
        treatmentMean: round(mean(judged.map((item) => overall(item.treatment)))),
        directMean: round(mean(judged.map((item) => overall(item.direct)))),
        preferred: { treatment: judged.filter((item) => item.preferred === 'treatment').length,
          direct: judged.filter((item) => item.preferred === 'direct').length,
          tie: judged.filter((item) => item.preferred === 'tie').length },
        byCriterion: Object.fromEntries(CRITERIA.map((name) => [name,
          round(mean(judged.map((item) => item.treatment[name] - item.direct[name])))])) } : null,
      verdict };
  }
  const verdicts = Object.values(cases).map((item) => item.verdict);
  return { arm, margin: EQUIVALENCE_MARGIN,
    verdict: verdicts.includes('worse') ? 'not-equivalent'
      : verdicts.every((value) => value === 'better' || value === 'equivalent') ? 'quality-equivalent'
        : verdicts.includes('unscored') ? 'incomplete' : 'objective-only',
    cases };
}
