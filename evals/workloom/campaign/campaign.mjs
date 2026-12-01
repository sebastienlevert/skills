import { existsSync } from 'node:fs';
import { open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export const CAMPAIGN_EXECUTOR = 'workloom-campaign';
export const CAMPAIGN_DIR_ENV = 'WORKLOOM_CAMPAIGN_DIR';
export const PAUSE_MARKER = '.pause-campaign';
export const STALL_ERROR = 'infrastructure-stall';
export const files = Object.freeze({ manifest: 'run-manifest.json', budget: 'budget-state.json',
  progress: 'run-progress.json', heartbeat: 'heartbeat.json', executionLock: 'execution.lock',
  runnerLock: 'runner.lock', results: 'private-runs', excluded: 'excluded-runs' });
export const DEFAULT_STALL_MINUTES = 15;
export const DEFAULT_MINIMUM_REMAINING_AI_CREDITS = 30;
// The runner outlives Vally's own session deadline so Vally can record a timed-out trial itself.
export const RUNNER_MARGIN_MS = 4 * 60 * 1000;

const SPEC_FIELDS = new Set(['cases', 'arms', 'replicates', 'timeout', 'sessionAiCredits', 'ceilingAiCredits',
  'reservedAiCredits', 'authorization', 'notes', 'stallMinutes', 'minimumRemainingAiCredits']);

export const isInside = (child, parent) => {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};
export const trialKey = (entry) => `${entry.variant}/${entry.case}#${entry.replicate}`;
export const trialLog = (dir, sequence) => join(dir, `trial-${sequence}.log`);
export const slotWorkspace = (entry) => join(entry.workspace, entry.variant, entry.case);

export function parseDuration(value) {
  const match = /^(\d+)(ms|s|m|h)$/.exec(typeof value === 'string' ? value.trim() : '');
  if (!match || Number(match[1]) <= 0) throw new Error('Campaign timeout must be a positive duration such as 60m');
  return Number(match[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2]];
}

function amount(raw, name, { positive = false, fallback } = {}) {
  const value = raw[name] ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0)) {
    throw new Error(`Campaign spec ${name} must be a ${positive ? 'positive' : 'non-negative'} number`);
  }
  return value;
}
function identifiers(value, name) {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length ||
      value.some((item) => typeof item !== 'string' || !/^[a-z][a-z0-9-]*$/.test(item))) {
    throw new Error(`Campaign spec ${name} must be a non-empty list of unique identifiers`);
  }
  return [...value];
}

export function validateSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Campaign spec must be a JSON object');
  const unknown = Object.keys(raw).filter((key) => !SPEC_FIELDS.has(key));
  if (unknown.length) throw new Error(`Unknown campaign spec field(s): ${unknown.join(', ')}`);
  if (!Number.isInteger(raw.replicates) || raw.replicates < 1) {
    throw new Error('Campaign spec replicates must be a positive integer');
  }
  if (typeof raw.authorization !== 'string' || !raw.authorization.trim()) {
    throw new Error('Campaign spec authorization must record who approved this spend and why');
  }
  if (raw.notes !== undefined && (!Array.isArray(raw.notes) || raw.notes.some((note) => typeof note !== 'string'))) {
    throw new Error('Campaign spec notes must be a list of strings');
  }
  const spec = {
    cases: identifiers(raw.cases, 'cases'), arms: identifiers(raw.arms, 'arms'), replicates: raw.replicates,
    timeout: raw.timeout, timeoutMs: parseDuration(raw.timeout),
    sessionAiCredits: amount(raw, 'sessionAiCredits', { positive: true }),
    ceilingAiCredits: amount(raw, 'ceilingAiCredits', { positive: true }),
    reservedAiCredits: amount(raw, 'reservedAiCredits'),
    minimumRemainingAiCredits: amount(raw, 'minimumRemainingAiCredits',
      { fallback: DEFAULT_MINIMUM_REMAINING_AI_CREDITS }),
    stallMinutes: amount(raw, 'stallMinutes', { positive: true, fallback: DEFAULT_STALL_MINUTES }),
    authorization: raw.authorization.trim(), notes: raw.notes ?? [],
  };
  if (spec.ceilingAiCredits - spec.reservedAiCredits < spec.minimumRemainingAiCredits) {
    throw new Error('No admissible allowance remains under the ceiling after reservations');
  }
  return spec;
}

// Replicate-major; arm order rotates per replicate and case so no arm always runs first.
export function buildTrialOrder({ cases, arms, runIds, workspaces }) {
  const order = [];
  runIds.forEach((runId, replicate) => {
    cases.forEach((id, index) => {
      const shift = (index + replicate) % arms.length;
      for (const variant of [...arms.slice(shift), ...arms.slice(0, shift)]) {
        order.push({ sequence: order.length + 1, case: id, variant, replicate, runId,
          workspace: join(workspaces, `r${replicate}`) });
      }
    });
  });
  return order;
}

export function resolveRootModels(arms, experiment, evalSpec, catalog) {
  const rootModels = {}, rootEfforts = {};
  for (const arm of arms) {
    const variant = experiment.variants?.[arm];
    if (!variant) throw new Error(`Unknown campaign arm: ${arm}`);
    const model = variant.overrides?.model ?? evalSpec.defaults?.model;
    const effort = variant.overrides?.reasoning_effort ?? evalSpec.defaults?.reasoning_effort ?? null;
    const entry = catalog.find((item) => item.id === model);
    if (!entry || (effort && entry.efforts && !entry.efforts.includes(effort))) {
      throw new Error(`Root model/effort for arm ${arm} is unavailable in the live catalog`);
    }
    rootModels[arm] = model;
    rootEfforts[arm] = effort;
  }
  return { rootModels, rootEfforts };
}

export const initialBudgetState = (runId, reservedAiCredits) => ({ version: 1, runId, reservedAiCredits,
  knownTrialCredits: 0, admitted: [], completed: 0, halted: false, haltReason: null, haltSequence: null,
  trials: [], excluded: [], reconciliations: [] });

export const remainingAllowance = (state, admission) =>
  admission.ceilingAiCredits - state.reservedAiCredits - state.knownTrialCredits;

export function haltCampaign(state, sequence, reason) {
  if (state.halted) return;
  Object.assign(state, { halted: true, haltReason: reason, haltSequence: sequence });
}

export function checkAdmission(state, manifest, { stimulus, binding, expectedBinding }) {
  const { admission } = manifest;
  const remaining = remainingAllowance(state, admission);
  if (state.halted || state.admitted.length >= manifest.order.length ||
      remaining < admission.minimumRemainingAiCredits || state.admitted.length !== state.completed) {
    throw new Error('Admission halted; no replay or incomplete-cost continuation');
  }
  const expected = manifest.order[state.admitted.length];
  const key = trialKey(expected);
  if (state.admitted.includes(key) || expected.case !== stimulus || expected.variant !== binding?.arm ||
      !expectedBinding || JSON.stringify(binding) !== JSON.stringify(expectedBinding)) {
    throw new Error('Trial order, uniqueness or frozen binding mismatch');
  }
  return { sequence: state.admitted.length + 1, expected, key, cap: Math.min(admission.sessionAiCredits, remaining) };
}

export function admitTrial(state, manifest, request) {
  const admitted = checkAdmission(state, manifest, request);
  state.admitted.push(admitted.key);
  return admitted;
}

const trialIdentity = ({ sequence, expected }) => ({ sequence, case: expected.case, variant: expected.variant,
  replicate: expected.replicate, runId: expected.runId });

export function completeTrial(state, manifest, { admitted, trajectory, metrics, integrity, startedAt, completedAt }) {
  if (metrics.aiCredits !== null) state.knownTrialCredits += metrics.aiCredits;
  state.completed++;
  const controllerModels = metrics.agents.controller?.models ?? [];
  const rootModel = manifest.rootModels[admitted.expected.variant];
  const problems = [
    ...(metrics.telemetryComplete ? [] : ['incomplete-telemetry']),
    ...(integrity.passed ? [] : ['integrity-failed']),
    ...(controllerModels.length === 1 && controllerModels[0] === rootModel ? [] : ['controller-root-model-mismatch']),
  ];
  if (problems.length) haltCampaign(state, admitted.sequence, problems.join(','));
  const record = { ...trialIdentity(admitted), status: 'completed',
    sessionId: trajectory.metadata?.sessionID ?? null, startedAt, completedAt,
    sessionSoftCapAiCredits: admitted.cap, inputTokens: metrics.inputTokens, outputTokens: metrics.outputTokens,
    aiCredits: metrics.aiCredits, telemetryComplete: metrics.telemetryComplete, integrity,
    metadataModel: trajectory.metadata?.model ?? null, controllerUsageModels: controllerModels,
    expectedRootModel: rootModel,
    modelIdentityEvidence: 'Host-reported controller-scoped inference usage; metadata may name a worker',
    agents: metrics.agents, nativeMode: trajectory.metadata?.nativeAgentMode ?? null,
    endReason: trajectory.endReason ?? null };
  state.trials.push(record);
  return record;
}

export function failTrial(state, { admitted, error, metrics, stall, startedAt, completedAt }) {
  if (metrics?.aiCredits != null) state.knownTrialCredits += metrics.aiCredits;
  const errorType = stall ? STALL_ERROR : error?.name ?? 'Error';
  haltCampaign(state, admitted.sequence, errorType);
  const record = { ...trialIdentity(admitted), status: 'execution-error', startedAt, completedAt,
    sessionSoftCapAiCredits: admitted.cap, errorType, recordedAiCredits: metrics?.aiCredits ?? null,
    agents: metrics?.agents ?? null, telemetryComplete: false, ...(stall && { stall }) };
  state.trials.push(record);
  return record;
}

// The only trial that may be reconciled: an unfinished admission or the halted sequence.
export function pendingSequence(state) {
  if (state.admitted.length > state.completed) return state.admitted.length;
  return state.halted ? state.haltSequence ?? state.admitted.length : null;
}

export function reconcileState(state, progress, manifest, { sequence, as, reserve = 0, note = null, at }) {
  if (!['failed', 'excluded'].includes(as)) throw new Error('Reconcile --as must be failed or excluded');
  if (!Number.isFinite(reserve) || reserve < 0) throw new Error('Reconcile --reserve must be a non-negative number');
  const pending = pendingSequence(state);
  if (pending === null || pending < 1) {
    throw new Error('Nothing to reconcile: the campaign is not halted and has no unfinished trial');
  }
  if (sequence !== pending) throw new Error(`Only sequence ${pending} can be reconciled`);
  const entry = manifest.order[sequence - 1];
  if (!entry) throw new Error('The reconciled sequence is outside the campaign order');
  const key = trialKey(entry);
  const admittedHere = state.admitted.length === sequence && state.admitted.at(-1) === key;
  if (!admittedHere && state.admitted.length !== sequence - 1) {
    throw new Error('Budget admission does not match the reconciled sequence');
  }
  const records = progress.trials;
  if (records.length > sequence || records.length < sequence - 1) {
    throw new Error('Run progress does not match the reconciled sequence');
  }
  const progressRecord = records.length === sequence ? records[sequence - 1] : null;
  const index = state.trials.findLastIndex((trial) => trial.sequence === sequence &&
    trial.case === entry.case && trial.variant === entry.variant);
  const trial = index >= 0 ? state.trials[index] : null;
  const unrecorded = { sequence, case: entry.case, variant: entry.variant, replicate: entry.replicate,
    runId: entry.runId, status: 'execution-error', errorType: progressRecord?.runtimeErrorType ?? 'unrecorded',
    recordedAiCredits: null, telemetryComplete: false };
  const haltReason = state.haltReason;
  if (as === 'failed') {
    if (!admittedHere) {
      throw new Error('A trial that was never admitted cannot count as a failed arm trial; reconcile it as excluded');
    }
    state.completed = sequence;
    if (trial) trial.countedAs = 'failed';
    else state.trials.push({ ...unrecorded, countedAs: 'failed' });
    if (progressRecord) progressRecord.reconciledAs = 'failed';
    else records.push({ sequence, case: entry.case, variant: entry.variant, replicate: entry.replicate,
      runId: entry.runId, status: 'missing-result', acceptancePassed: false, protocolPassed: false,
      integrityPassed: false, telemetryComplete: false, aiCredits: null, resultDirs: [], reconciledAs: 'failed' });
  } else {
    if (admittedHere) {
      state.admitted.pop();
      state.completed = Math.min(state.completed, sequence - 1);
    }
    if (trial) state.excluded.push({ ...state.trials.splice(index, 1)[0], excludedAt: at });
    else if (admittedHere) state.excluded.push({ ...unrecorded, excludedAt: at });
    if (progressRecord) records.pop();
  }
  state.reservedAiCredits += reserve;
  Object.assign(state, { halted: false, haltReason: null, haltSequence: null });
  const record = { at, sequence, trial: key, as, note, haltReason,
    recordedPartialCredits: trial ? trial.aiCredits ?? trial.recordedAiCredits ?? null : null,
    uncertaintyReserve: reserve, evidence: [] };
  state.reconciliations.push(record);
  return { entry, key, progressRecord, record };
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}
export async function readOptionalJson(path) {
  try { return await readJson(path); } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}
export async function writeJsonAtomic(path, value) {
  await writeFile(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  await rename(`${path}.tmp`, path);
}

export async function readManifest(dir) {
  const manifest = await readJson(join(dir, files.manifest));
  if (manifest.kind !== 'workloom-campaign' || manifest.version !== 1) {
    throw new Error('Not a Workloom campaign directory (run-manifest.json kind/version)');
  }
  return manifest;
}
export async function readBudget(dir, manifest) {
  const state = await readJson(join(dir, files.budget));
  if (state.runId !== manifest.runId) throw new Error('Budget/run identity mismatch');
  return state;
}
export async function readProgress(dir, manifest) {
  const progress = await readOptionalJson(join(dir, files.progress)) ??
    { runId: manifest.runId, plannedTrials: manifest.order.length, trials: [] };
  if (progress.runId !== manifest.runId) throw new Error('Saved progress/run identity mismatch');
  return progress;
}
export async function writeProgress(dir, manifest, progress, state) {
  await writeJsonAtomic(join(dir, files.progress), { runId: manifest.runId,
    completedResults: progress.trials.length, plannedTrials: manifest.order.length,
    halted: state.halted, haltReason: state.haltReason, knownTrialCredits: state.knownTrialCredits,
    trials: progress.trials });
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
export async function runnerActivity(dir) {
  const lock = await readOptionalJson(join(dir, files.runnerLock));
  return lock && Number.isInteger(lock.pid) && alive(lock.pid) ? lock : null;
}
// One runner or reconciler per campaign; a lock left by a dead process is replaced.
export async function acquireRunnerLock(dir, command) {
  const path = join(dir, files.runnerLock);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, command, startedAt: new Date().toISOString() }));
      } finally { await handle.close(); }
      return async () => { await unlink(path).catch(() => {}); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await runnerActivity(dir)) throw new Error('Another campaign runner or reconciler is active');
      await unlink(path).catch(() => {});
    }
  }
  throw new Error('Could not acquire the campaign runner lock');
}

export async function listResultDirs(results) {
  if (!existsSync(results)) return [];
  return (await readdir(results, { withFileTypes: true })).filter((entry) => entry.isDirectory())
    .map((entry) => entry.name).sort();
}
export async function findResultFiles(root, depth = 0) {
  if (depth > 6 || !existsSync(root)) return [];
  const out = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Result links are not supported');
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...await findResultFiles(path, depth + 1));
    else if (entry.name === 'results.jsonl') out.push(path);
  }
  return out;
}
export async function readTrialResults(roots, runIds) {
  const ids = runIds && new Set(runIds);
  const records = [];
  for (const root of roots) {
    for (const path of await findResultFiles(root)) {
      for (const line of (await readFile(path, 'utf8')).split(/\r?\n/).filter(Boolean)) {
        const value = JSON.parse(line);
        if (value.type === 'trial-result' && (!ids || ids.has(value.runId))) records.push(value);
      }
    }
  }
  return records;
}

export function summarizeTrial({ entry, sequence, trial, state, result, resultDirs }) {
  const details = trial?.gradeResult?.details ?? [];
  const grade = (type) => details.find((item) => (item.graderType ?? item.name) === type);
  const metrics = grade('workloom-metrics')?.metadata?.metrics;
  const budget = state.trials.findLast((item) => item.sequence === sequence);
  const failed = budget?.status === 'execution-error';
  return { sequence, case: entry.case, variant: entry.variant, replicate: entry.replicate, runId: entry.runId,
    status: trial?.status ?? 'missing-result',
    acceptancePassed: grade('workloom-acceptance')?.passed ?? false,
    protocolPassed: grade('workloom-protocol')?.passed ?? false,
    integrityPassed: grade('workloom-integrity')?.passed ?? false,
    telemetryComplete: metrics?.telemetryComplete ?? false,
    trialDurationMs: trial?.durationMs ?? null, aiCredits: metrics?.aiCredits ?? null,
    inputTokens: metrics?.inputTokens ?? null, outputTokens: metrics?.outputTokens ?? null,
    observedAgents: metrics?.observedAgentCount ?? null,
    executionErrorType: failed ? budget.errorType : null, recordedAiCredits: failed ? budget.recordedAiCredits : null,
    knownTrialCreditsSoFar: state.knownTrialCredits, admissionHalted: state.halted,
    runtimeExitCode: result.status ?? null, runtimeErrorType: result.error?.code ?? null, resultDirs };
}
