import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import YAML from 'yaml';
import { generated, home, repoRoot } from '../prepare.mjs';
import { CAMPAIGN_DIR_ENV, CAMPAIGN_EXECUTOR, PAUSE_MARKER, RUNNER_MARGIN_MS, acquireRunnerLock,
  buildTrialOrder, files, haltCampaign, initialBudgetState, isInside, listResultDirs, pendingSequence,
  readBudget, readManifest, readOptionalJson, readProgress, readTrialResults, reconcileState,
  remainingAllowance, resolveRootModels, runnerActivity, slotWorkspace, summarizeTrial, trialKey, trialLog,
  validateSpec, writeJsonAtomic, writeProgress } from './campaign.mjs';

const require = createRequire(import.meta.url);
export const defaultVallyCli = () =>
  join(dirname(require.resolve('@microsoft/vally-cli/package.json')), 'dist', 'index.js');
export const gitIn = (cwd) => (args) => execFileSync('git', args,
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
const samePath = (a, b) => isInside(a, b) && isInside(b, a);

export function verifyCleanHead(git, expected) {
  const head = git(['rev-parse', 'HEAD']).trim();
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Could not resolve the harness checkout HEAD');
  if (git(['status', '--porcelain']).trim()) {
    throw new Error('The harness checkout has uncommitted changes; campaigns pin a clean HEAD');
  }
  if (expected && head !== expected) throw new Error('Pinned harness revision changed; no further trial admitted');
  return head;
}

function checkLocations(dir, workspaces) {
  if (isInside(dir, repoRoot) && !isInside(dir, generated)) {
    throw new Error('Keep campaign state outside the harness checkout (or under its ignored evals/workloom/.generated)');
  }
  if (isInside(workspaces, repoRoot)) throw new Error('Trial workspaces must be outside the harness checkout');
  if (isInside(workspaces, dir) || isInside(dir, workspaces)) {
    throw new Error('Trial workspaces and campaign state must not contain each other');
  }
}

export async function prepareCampaign({ specPath, out, workspaces, git = gitIn(repoRoot), catalog, prepare,
  newId = randomUUID, now = () => new Date() }) {
  const spec = validateSpec(JSON.parse(await readFile(resolve(specPath), 'utf8')));
  const dir = resolve(out);
  const campaignId = newId();
  const workspaceRoot = resolve(workspaces ?? join(dirname(repoRoot), `${basename(dir)}-${campaignId}`));
  checkLocations(dir, workspaceRoot);
  if (existsSync(dir) && (await readdir(dir)).length) throw new Error('Campaign directory already exists and is not empty');
  if (existsSync(workspaceRoot)) throw new Error('Campaign workspace root already exists; trials need fresh workspaces');
  const head = verifyCleanHead(git);
  catalog ??= (await import('./identity.mjs')).liveModelCatalog;
  prepare ??= (await import('../repositories.mjs')).prepareRepositories;
  const models = await catalog();
  if (!Array.isArray(models) || !models.length) throw new Error('Live model catalog preflight returned no models');
  const { spec: evalSpec, experiment } = await prepare({ modelCatalog: models });
  const missing = spec.cases.filter((id) => !evalSpec.stimuli.some((item) => item.name === id));
  if (missing.length) throw new Error(`Unknown campaign case(s): ${missing.join(', ')}`);
  const { rootModels, rootEfforts } = resolveRootModels(spec.arms, experiment, evalSpec, models);
  verifyCleanHead(git, head);
  const runIds = Array.from({ length: spec.replicates }, () => newId());
  const order = buildTrialOrder({ cases: spec.cases, arms: spec.arms, runIds, workspaces: workspaceRoot });
  const results = join(dir, files.results);
  await mkdir(results, { recursive: true });
  for (const id of spec.cases) {
    const selected = structuredClone(evalSpec);
    selected.defaults = { ...selected.defaults, executor: CAMPAIGN_EXECUTOR, timeout: spec.timeout };
    selected.stimuli = selected.stimuli.filter((item) => item.name === id);
    for (const item of selected.stimuli) {
      delete item.golden_patch; delete item.golden_trajectory; delete item.golden_command;
    }
    await writeFile(join(dir, `${id}.eval.yaml`), YAML.stringify(selected));
    await writeFile(join(dir, `${id}.experiment.yaml`),
      YAML.stringify({ ...structuredClone(experiment), evals: [`${id}.eval.yaml`] }));
  }
  const manifest = { version: 1, kind: 'workloom-campaign', runId: campaignId, createdAt: now().toISOString(),
    harness: repoRoot, sourceHead: head, cases: spec.cases, arms: spec.arms, replicates: spec.replicates, runIds,
    rootModels, rootEfforts, workspaces: workspaceRoot, results,
    runnerTimeoutMs: spec.timeoutMs + RUNNER_MARGIN_MS, watchdog: { stallMs: spec.stallMinutes * 60000 },
    admission: { executor: CAMPAIGN_EXECUTOR, maxTrials: order.length, workers: 1, timeout: spec.timeout,
      sessionAiCredits: spec.sessionAiCredits, ceilingAiCredits: spec.ceilingAiCredits,
      reservedAiCredits: spec.reservedAiCredits, minimumRemainingAiCredits: spec.minimumRemainingAiCredits,
      authorization: spec.authorization, notes: spec.notes, paidJudges: false, automaticOutcomeRetries: false },
    order,
    inputTags: evalSpec.stimuli.filter((item) => spec.cases.includes(item.name))
      .map((item) => ({ case: item.name, tags: item.tags })),
    models };
  await writeJsonAtomic(join(dir, files.manifest), manifest);
  await writeJsonAtomic(join(dir, files.budget), initialBudgetState(campaignId, spec.reservedAiCredits));
  return { dir, campaignId, runIds, rootModels, cases: spec.cases.length, arms: spec.arms,
    replicates: spec.replicates, plannedTrials: order.length, workspaces: workspaceRoot, sourceHead: head,
    modelRequestSent: false, remainingAllowanceAiCredits: spec.ceilingAiCredits - spec.reservedAiCredits };
}

export async function runCampaign(dir, { spawn = spawnSync, git, vallyCli,
  log = (value) => console.log(JSON.stringify(value)) } = {}) {
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  if (!samePath(manifest.harness, repoRoot)) throw new Error('Run the campaign from the harness checkout that prepared it');
  git ??= gitIn(repoRoot);
  vallyCli ??= defaultVallyCli();
  const release = await acquireRunnerLock(dir, 'run');
  try {
    const progress = await readProgress(dir, manifest);
    for (let index = progress.trials.length; index < manifest.order.length; index++) {
      const sequence = index + 1;
      const entry = manifest.order[index];
      if (existsSync(join(dir, PAUSE_MARKER))) {
        const outcome = { status: 'paused', nextSequence: sequence, marker: PAUSE_MARKER };
        log(outcome);
        return outcome;
      }
      const before = await readBudget(dir, manifest);
      // A runner killed mid-trial leaves its log or an unrecorded admission; that slot needs reconciliation.
      if (pendingSequence(before) === null && (existsSync(trialLog(dir, sequence)) ||
          before.admitted.length !== index || before.completed !== index)) {
        if (before.admitted.length < index || before.admitted.length > sequence) {
          throw new Error('Budget admission and run progress disagree; inspect status before continuing');
        }
        haltCampaign(before, sequence, 'interrupted-runner');
        await writeJsonAtomic(join(dir, files.budget), before);
      }
      const pending = pendingSequence(before);
      if (pending !== null) {
        throw new Error(`Campaign halted at sequence ${pending} (${before.haltReason ?? 'unfinished trial'}); ` +
          'inspect the evidence and reconcile before continuing');
      }
      verifyCleanHead(git, manifest.sourceHead);
      const existing = new Set(await listResultDirs(manifest.results));
      const descriptor = openSync(trialLog(dir, sequence), 'wx');
      let result;
      try {
        result = spawn(process.execPath, [vallyCli, 'experiment', 'run', join(dir, `${entry.case}.experiment.yaml`),
          '--variant', entry.variant, '--executor-plugin', join(home, 'campaign', 'executor.mjs'),
          '--grader-plugin', join(home, 'graders.mjs'), '--run-id', entry.runId, '--workspace', entry.workspace,
          '--output-dir', manifest.results, '--workers', '1'],
        { cwd: repoRoot, stdio: ['ignore', descriptor, descriptor], timeout: manifest.runnerTimeoutMs,
          env: { ...process.env, EVALUATE_USE_HOST_COPILOT_HOME: '1', [CAMPAIGN_DIR_ENV]: dir } });
      } finally { closeSync(descriptor); }
      const resultDirs = (await listResultDirs(manifest.results)).filter((name) => !existing.has(name));
      const state = await readBudget(dir, manifest);
      const trial = (await readTrialResults(resultDirs.map((name) => join(manifest.results, name)), [entry.runId]))
        .find((item) => item.stimulus === entry.case && item.variant === entry.variant);
      const problem = result.error ? `runtime-error:${result.error.code ?? result.error.name}`
        : result.status !== 0 ? `exit-code:${result.status ?? result.signal}`
          : !trial ? 'missing-result'
            : state.admitted.length !== sequence || state.completed !== sequence ? 'admission-mismatch' : null;
      if (problem && !state.halted) {
        haltCampaign(state, sequence, problem);
        await writeJsonAtomic(join(dir, files.budget), state);
      }
      const summary = summarizeTrial({ entry, sequence, trial, state, result, resultDirs });
      progress.trials.push(summary);
      await writeProgress(dir, manifest, progress, state);
      log(summary);
      if (state.halted) {
        const outcome = { status: 'halted', sequence, reason: state.haltReason,
          next: 'Execution/admission evidence needs reconciliation; no automatic retry' };
        log(outcome);
        return outcome;
      }
    }
    const outcome = { status: 'complete', plannedTrials: manifest.order.length };
    log(outcome);
    return outcome;
  } finally { await release(); }
}

export async function campaignStatus(dir, { now = Date.now } = {}) {
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  const state = await readBudget(dir, manifest);
  const progress = await readProgress(dir, manifest);
  const heartbeat = await readOptionalJson(join(dir, files.heartbeat));
  const runner = await runnerActivity(dir);
  const next = manifest.order[progress.trials.length] ?? null;
  const beat = Date.parse(heartbeat?.lastEventAt ?? heartbeat?.writtenAt);
  const ageMs = Number.isFinite(beat) ? now() - beat : null;
  const arms = Object.fromEntries(manifest.arms.map((arm) => {
    const recorded = progress.trials.filter((trial) => trial.variant === arm);
    return [arm, { rootModel: manifest.rootModels[arm],
      planned: manifest.order.filter((entry) => entry.variant === arm).length, recorded: recorded.length,
      succeeded: recorded.filter((trial) => trial.status === 'success').length,
      acceptancePassed: recorded.filter((trial) => trial.acceptancePassed).length,
      failed: recorded.filter((trial) => trial.status !== 'success').length,
      knownAiCredits: state.trials.filter((trial) => trial.variant === arm)
        .reduce((sum, trial) => sum + (trial.aiCredits ?? trial.recordedAiCredits ?? 0), 0) }];
  }));
  return { campaign: manifest.runId, sourceHead: manifest.sourceHead, plannedTrials: manifest.order.length,
    recordedTrials: progress.trials.length, nextSequence: next ? progress.trials.length + 1 : null,
    nextTrial: next && trialKey(next), paused: existsSync(join(dir, PAUSE_MARKER)), runnerActive: !!runner,
    halted: state.halted, haltReason: state.haltReason, reconcileSequence: pendingSequence(state),
    admitted: state.admitted.length, completed: state.completed,
    budget: { ceilingAiCredits: manifest.admission.ceilingAiCredits, reservedAiCredits: state.reservedAiCredits,
      knownTrialCredits: state.knownTrialCredits, remainingAiCredits: remainingAllowance(state, manifest.admission),
      sessionAiCredits: manifest.admission.sessionAiCredits,
      minimumRemainingAiCredits: manifest.admission.minimumRemainingAiCredits },
    excluded: state.excluded.length, reconciliations: state.reconciliations.length,
    heartbeat: heartbeat && { ...heartbeat, ageMs,
      overdue: heartbeat.turnInFlight === true && ageMs !== null && ageMs >= manifest.watchdog.stallMs },
    arms };
}

function vacant(path, suffix = '') {
  for (let attempt = 1; ; attempt++) {
    const candidate = `${path}${attempt === 1 ? '' : `-${attempt}`}${suffix}`;
    if (!existsSync(candidate)) return candidate;
  }
}

export async function reconcileCampaign(dir, { sequence, as, reserve = 0, note = null, now = () => new Date() }) {
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  const release = await acquireRunnerLock(dir, 'reconcile');
  try {
    const lock = join(dir, files.executionLock);
    if (existsSync(lock)) {
      try { await unlink(lock); } catch {
        throw new Error('execution.lock is held by a live executor; stop it before reconciling');
      }
    }
    const state = await readBudget(dir, manifest);
    const progress = await readProgress(dir, manifest);
    const attributed = new Set(progress.trials.flatMap((trial) => trial.resultDirs ?? []));
    const unattributed = (await listResultDirs(manifest.results)).filter((name) => !attributed.has(name));
    const plan = reconcileState(state, progress, manifest, { sequence, as, reserve, note, at: now().toISOString() });
    const evidence = plan.record.evidence;
    if (as === 'failed' && !plan.progressRecord) progress.trials.at(-1).resultDirs = unattributed;
    if (as === 'excluded') {
      const slot = slotWorkspace(plan.entry);
      if (!isInside(slot, manifest.workspaces) || samePath(slot, manifest.workspaces)) {
        throw new Error('The trial workspace slot is outside the campaign workspace root');
      }
      const excludedRoot = join(dir, files.excluded);
      await mkdir(excludedRoot, { recursive: true });
      for (const name of plan.progressRecord?.resultDirs ?? unattributed) {
        const source = join(manifest.results, name);
        if (!existsSync(source)) continue;
        const target = vacant(join(excludedRoot, `${name}-seq${sequence}`));
        await rename(source, target);
        evidence.push(relative(dir, target));
      }
      const log = trialLog(dir, sequence);
      if (existsSync(log)) {
        const target = vacant(join(dir, `trial-${sequence}.excluded`), '.log');
        await rename(log, target);
        evidence.push(relative(dir, target));
      }
      if (existsSync(slot)) {
        await rm(slot, { recursive: true, force: true, maxRetries: 3 });
        plan.record.workspaceReset = slot;
      }
    }
    await writeJsonAtomic(join(dir, files.budget), state);
    await writeProgress(dir, manifest, progress, state);
    return { reconciled: plan.record, nextSequence: progress.trials.length + 1,
      remainingAiCredits: remainingAllowance(state, manifest.admission) };
  } finally { await release(); }
}

export async function reportCampaign(dir, { treatment, baseline = 'direct', minimumPairs = 3 } = {}) {
  const manifest = await readManifest(resolve(dir));
  if (!manifest.arms.includes(baseline)) {
    throw new Error(`Reports compare against the ${baseline} arm, which this campaign did not run`);
  }
  const treatments = treatment ? [treatment] : manifest.arms.filter((arm) => arm !== baseline);
  if (!treatments.length) throw new Error('This campaign has no treatment arm to compare');
  for (const arm of treatments) {
    if (arm === baseline || !manifest.arms.includes(arm)) {
      throw new Error(`Treatment ${arm} is not a non-${baseline} arm of this campaign`);
    }
  }
  const [{ compareRecords }, { loadRepositoryBank }, { loadWorkflowInputs }] = await Promise.all([
    import('../metrics.mjs'), import('../repositories.mjs'), import('../workflow-inputs.mjs')]);
  const bank = await loadRepositoryBank();
  const scoped = { ...bank, cases: bank.cases.filter((item) => manifest.cases.includes(item.id)) };
  const workflows = await loadWorkflowInputs(home);
  const records = await readTrialResults([manifest.results], manifest.runIds);
  let quality = await readOptionalJson(join(resolve(dir), 'quality.json'));
  const progress = quality ? await readProgress(resolve(dir), manifest) : null;
  const { qualitySummary, bindQualityToWorkspaces } = quality ? await import('./quality.mjs') : {};
  if (quality) quality = await bindQualityToWorkspaces(manifest, quality);
  return { campaign: manifest.runId, baseline, results: records.length, minimumPairs,
    reports: Object.fromEntries(treatments.map((arm) =>
      [arm, compareRecords(records, scoped, minimumPairs, workflows, { treatment: arm, baseline })])),
    ...(quality ? { quality: Object.fromEntries(treatments.map((arm) =>
      [arm, qualitySummary(manifest, progress, quality, arm, { baseline })])) } : {}) };
}

export async function qualityCampaign(dir, { suite = true, judge = false, judgeModel, maxJudgeCredits,
  baseline = 'direct', log } = {}) {
  const { scoreCampaign } = await import('./quality.mjs');
  let createClient;
  if (judge) {
    const [{ CopilotClient }, { currentIdentityOptions, runtimeEnv }] = await Promise.all([
      import('@github/copilot-sdk'), import('./identity.mjs')]);
    const authentication = await currentIdentityOptions();
    createClient = async () => new CopilotClient({ env: runtimeEnv(), ...authentication });
  }
  return scoreCampaign(dir, { suite, judge, judgeModel, maxJudgeCredits, baseline, createClient, log });
}

export async function costsCampaign(dir) {
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  const { costBreakdown } = await import('./costs.mjs');
  const rows = costBreakdown(await readTrialResults([manifest.results], manifest.runIds));
  await writeFile(join(dir, 'cost-breakdown.json'), `${JSON.stringify(rows, null, 2)}\n`);
  return rows;
}
