import { computeMetrics, fromAtif, validateAtifTrajectory } from '@microsoft/vally';
import { admittedTaskCalls, assessWorkflowIntegrity } from './workflow-inputs.mjs';

const count = (value) => Number.isSafeInteger(value) && value >= 0;
const key = (event) => event.agentId == null ? 'controller' : `subagent:${event.agentId}`;
const cost = (value) => value?.provider === 'github-copilot' &&
  value.unit === 'nano-aiu' && count(value.amount);

function resultText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(resultText).join('\n');
  if (value && typeof value === 'object') {
    return ['stdout', 'output', 'content', 'text', 'result', 'value', 'data']
      .filter((key) => Object.hasOwn(value, key)).map((key) => resultText(value[key])).join('\n');
  }
  return '';
}

export function checkReceipts(trajectory) {
  const pending = new Map();
  const records = [];
  for (const event of trajectory.events ?? []) {
    const id = `${key(event)}\0${event.data?.toolCallId}`;
    if (event.type === 'tool_call' && /bash|powershell|shell/.test(event.data?.toolName ?? '')) {
      const args = event.data.arguments;
      const command = typeof args === 'string' ? args
        : args && !Array.isArray(args) ? args.command : '';
      const match = typeof command === 'string' &&
        command.trim().match(/^node ((?:\.\/|\.\\)?checks\.mjs|\.benchmark[\\/]check\.mjs) (full|unit)$/);
      if (match) pending.set(id, { kind: match[2], command:
        match[1].includes('.benchmark') ? 'node .benchmark/check.mjs' : 'node checks.mjs' });
    } else if (event.type === 'tool_result' && pending.has(id)) {
      const { kind, command } = pending.get(id);
      pending.delete(id);
      const lines = resultText(event.data.result).split(/\r?\n/)
        .filter((line) => line.startsWith('WORKLOOM_CHECK_RECEIPT '));
      if (!lines.length || typeof event.data.success !== 'boolean') continue;
      try {
        const record = JSON.parse(lines.at(-1).slice('WORKLOOM_CHECK_RECEIPT '.length));
        if (record.version !== 1 || record.kind !== kind || record.command !== command ||
            !/^[a-f0-9]{64}$/.test(record.inputSha256) || !count(record.durationMs) ||
            !Number.isFinite(Date.parse(record.startedAt)) || !Number.isInteger(record.exitCode) ||
            (record.exitCode === 0) !== event.data.success) continue;
        records.push({ ...record, agentId: event.agentId ?? null });
      } catch { /* Malformed receipts remain unavailable, not successful. */ }
    }
  }
  return records;
}

export function normalizeAtif(input, options) {
  return fromAtif(validateAtifTrajectory(input), {
    ...options, toolResultStatus: 'require-explicit', subagentIdentity: 'instance',
  });
}

// Vally metadata can name a worker's model; controller-scoped inference usage is the root identity.
export function controllerModel(trajectory) {
  const models = new Set((trajectory?.events ?? []).filter((event) => event.type === 'token_usage' &&
    event.agentId == null && typeof event.data?.model === 'string' && event.data.model)
    .map((event) => event.data.model));
  return models.size === 1 ? [...models][0] : models.size ? 'mixed' : trajectory?.metadata?.model;
}

export function summarizeTrajectory(trajectory, checks = checkReceipts(trajectory)) {
  if (!Array.isArray(trajectory?.events)) throw new Error('Missing normalized Vally trajectory');
  const events = trajectory.events.map((event) => ({ ...event,
    endTimestamp: event.endTimestamp ?? event.end_timestamp }));
  const usage = events.filter((event) => event.type === 'token_usage');
  const valid = usage.filter((event) => count(event.data?.inputTokens) &&
    count(event.data?.outputTokens) && typeof event.data.model === 'string' && event.data.model);
  const complete = usage.length > 0 && valid.length === usage.length;
  const computed = computeMetrics(events);
  const agents = Object.create(null);
  for (const id of new Set(events.map(key))) {
    const scoped = events.filter((event) => key(event) === id);
    const values = computeMetrics(scoped);
    const scopedUsage = scoped.filter((event) => event.type === 'token_usage');
    const validUsage = scopedUsage.length > 0 && scopedUsage.every((event) =>
      count(event.data?.inputTokens) && count(event.data?.outputTokens) &&
      typeof event.data?.model === 'string' && event.data.model);
    const validCost = validUsage && scopedUsage.every((event) => cost(event.data.cost)) &&
      !scoped.some((event) => event.type === 'cost_unavailable');
    agents[id] = {
      inputTokens: validUsage ? values.tokenUsage.inputTokens : null,
      outputTokens: validUsage ? values.tokenUsage.outputTokens : null,
      inferenceCalls: values.tokenUsage.callCount,
      toolCalls: values.toolCallCount,
      aiCredits: validCost && values.tokenUsage.cost ? values.tokenUsage.cost.amount / 1e9 : null,
      models: Object.keys(values.tokenUsage.byModel),
    };
  }
  const hasCost = complete && usage.every((event) => cost(event.data.cost)) &&
    !events.some((event) => event.type === 'cost_unavailable') && computed.tokenUsage.cost;
  const aiCredits = hasCost ? computed.tokenUsage.cost.amount / 1e9 : null;
  const launched = new Set(events.filter((event) => event.type === 'tool_call')
    .flatMap((event) => event.data?.launchedAgentIds ?? []));
  for (const event of events) if (event.agentId != null) launched.add(event.agentId);
  const covered = new Set(usage.filter((event) => event.agentId != null).map((event) => event.agentId));
  const taskCalls = admittedTaskCalls(events);
  const subagentCoverage = [...launched].every((id) => covered.has(id)) &&
    covered.size >= new Set(taskCalls.map((event) => `${key(event)}\0${event.data.toolCallId}`)).size;
  const pending = new Map();
  let failedTools = 0;
  let unknownToolOutcomes = 0;
  for (const event of events) {
    if (event.type === 'tool_call') {
      const id = `${key(event)}\0${event.data.toolCallId}`;
      if (pending.has(id)) unknownToolOutcomes++;
      pending.set(id, event);
    } else if (event.type === 'tool_result') {
      const id = `${key(event)}\0${event.data.toolCallId}`;
      if (!pending.has(id) || typeof event.data.success !== 'boolean') unknownToolOutcomes++;
      else if (!event.data.success) failedTools++;
      pending.delete(id);
    }
  }
  unknownToolOutcomes += pending.size;
  const intervals = events.filter((event) => event.type === 'tool_call' && event.endTimestamp &&
    Number.isFinite(Date.parse(event.timestamp)) &&
    Date.parse(event.endTimestamp) >= Date.parse(event.timestamp))
    .flatMap((event) => [
      { at: Date.parse(event.timestamp), delta: 1 },
      { at: Date.parse(event.endTimestamp), delta: -1 },
    ]).filter((point) => Number.isFinite(point.at))
    .sort((a, b) => a.at - b.at || a.delta - b.delta);
  let active = 0;
  let peakTools = 0;
  for (const point of intervals) { active += point.delta; peakTools = Math.max(peakTools, active); }
  const validChecks = checks.filter((entry) => entry?.version === 1 &&
    ['full', 'unit'].includes(entry.kind) && /^[a-f0-9]{64}$/.test(entry.inputSha256) &&
    count(entry.durationMs) && typeof entry.startedAt === 'string' &&
    Number.isFinite(Date.parse(entry.startedAt)) &&
    ['node checks.mjs', 'node .benchmark/check.mjs'].includes(entry.command) &&
    Number.isInteger(entry.exitCode));
  let duplicatePassingChecks = null;
  if (validChecks.length === checks.length && checks.length) {
    const seen = new Set();
    duplicatePassingChecks = 0;
    for (const entry of [...validChecks].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
      if (entry.exitCode !== 0) continue;
      const id = `${entry.kind}\0${entry.command}\0${entry.inputSha256}`;
      if (seen.has(id)) duplicatePassingChecks++;
      seen.add(id);
    }
  }
  const starts = Date.parse(trajectory.metadata?.startedAt);
  const ends = Date.parse(trajectory.metadata?.completedAt);
  const wallTimeMs = Number.isFinite(starts) && Number.isFinite(ends) && ends >= starts
    ? ends - starts : null;
  const firstCheck = validChecks.length && Number.isFinite(starts)
    ? Math.max(0, Math.min(...validChecks.map((entry) => Date.parse(entry.startedAt))) - starts)
    : null;
  const models = Object.keys(computed.tokenUsage.byModel);
  return {
    inputTokens: complete ? computed.tokenUsage.inputTokens : null,
    outputTokens: complete ? computed.tokenUsage.outputTokens : null,
    totalTokens: complete ? computed.tokenUsage.totalTokens : null,
    cacheReadTokens: complete && usage.every((event) => count(event.data.cacheReadTokens))
      ? computed.tokenUsage.cacheReadTokens : null,
    cacheWriteTokens: complete && usage.every((event) => count(event.data.cacheWriteTokens))
      ? computed.tokenUsage.cacheWriteTokens : null,
    reasoningOutputTokens: null,
    aiCredits,
    inferenceCalls: valid.length,
    toolCalls: computed.toolCallCount,
    failedTools, unknownToolOutcomes,
    turns: computed.turnCount,
    compactions: events.filter((event) => event.type === 'system' &&
      event.data?.eventType === 'compaction').length,
    maxInputTokensPerCall: complete ? Math.max(...usage.map((event) => event.data.inputTokens)) : null,
    observedAgentCount: Object.keys(agents).length,
    peakTimedToolConcurrency: intervals.length ? peakTools : null,
    peakAgentConcurrency: null,
    wallTimeMs,
    timeToFirstCheckMs: firstCheck || firstCheck === 0 ? firstCheck : null,
    checkDurationMs: validChecks.length ? validChecks.reduce((sum, entry) => sum + entry.durationMs, 0) : null,
    fullSuiteRuns: validChecks.length ? validChecks.filter((entry) => entry.kind === 'full').length : null,
    duplicatePassingChecks,
    agents, models,
    controllerCreditShare: aiCredits !== null && aiCredits > 0 && agents.controller?.aiCredits !== null
      ? (agents.controller?.aiCredits ?? 0) / aiCredits : null,
    telemetryComplete: complete && aiCredits !== null && subagentCoverage &&
      unknownToolOutcomes === 0 && wallTimeMs !== null,
    coverage: { tokenEvents: usage.length, validTokenEvents: valid.length,
      reportedCostEvents: usage.filter((event) => cost(event.data?.cost)).length,
      launchedAgents: launched.size, nativeTaskInvocations: taskCalls.length, subagentCoverage },
    limits: [
      'Input includes cached read/write subsets; output includes reasoning. Subsets are not added again.',
      'Vally 0.21 normalized token events do not expose reasoning-token counts or agent-lifetime concurrency.',
      'Repeated identical normalized token events are not deduplicated by value; use strict instance-aware producer conversion.',
      'Check fingerprints identify repeated passing checks, not whether a fresh check was mandated by policy.',
      ...(complete ? [] : ['Missing/malformed token telemetry prevents an efficiency verdict.']),
      ...(aiCredits !== null ? [] : ['Missing/partial/mixed-provider cost remains unknown, never zero.']),
    ],
  };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Treatment arms compared against the direct (current default) arm; auto* report fields describe the treatment.
export const TREATMENTS = ['auto', 'advisor', 'luna', 'fast', 'mai'];

export function compareRecords(records, bank, minimumPairs = 3, workflowInputs,
  { treatment = 'auto', baseline = 'direct' } = {}) {
  if (!Number.isInteger(minimumPairs) || minimumPairs < 1) throw new Error('Invalid repetition minimum');
  if (!TREATMENTS.includes(treatment)) throw new Error('Unknown treatment arm');
  if (!['direct', ...TREATMENTS].includes(baseline) || treatment === baseline) throw new Error('Invalid baseline arm');
  const grouped = new Map();
  const observations = [];
  for (const record of records) {
    if (record.type !== 'trial-result') continue;
    if (!record.runId || !['direct', ...TREATMENTS].includes(record.variant) ||
        !bank.cases.some((item) => item.id === record.stimulus)) {
      throw new Error('Unknown or unbound experiment result');
    }
    if (record.variant !== baseline && record.variant !== treatment) continue;
    if (record.trajectory && record.trajectory.metadata?.executor !== 'copilot-sdk') {
      throw new Error('Oracle/mock trajectories cannot be benchmark performance evidence');
    }
    const pairId = `${record.runId}\0${record.stimulus}\0${record.trialIndex ?? 0}`;
    const pair = grouped.get(pairId) ?? {};
    if (pair[record.variant]) throw new Error('Duplicate variant result');
    const measurement = record.gradeResult?.details?.find((result) =>
      (result.graderType ?? result.name) === 'workloom-metrics')?.metadata?.metrics;
    const metrics = record.trajectory ? summarizeTrajectory(record.trajectory) : null;
    if (metrics && measurement?.checkEvidenceAvailable) {
      for (const field of ['checkDurationMs', 'timeToFirstCheckMs', 'fullSuiteRuns',
        'duplicatePassingChecks', 'checkEvidenceAvailable']) metrics[field] = measurement[field];
    }
    if (metrics) {
      metrics.trialWallTimeMs = Number.isFinite(record.durationMs) && record.durationMs >= 0
        ? record.durationMs : null;
      metrics.nonAgentOverheadMs = metrics.trialWallTimeMs !== null && metrics.wallTimeMs !== null &&
        metrics.trialWallTimeMs >= metrics.wallTimeMs ? metrics.trialWallTimeMs - metrics.wallTimeMs : null;
    }
    const gates = ['workloom-acceptance', 'workloom-protocol'];
    const quality = record.status === 'success' &&
      gates.every((name) => record.gradeResult?.details?.some((result) =>
        (result.graderType ?? result.name) === name && result.passed === true && result.status !== 'error')) &&
      record.trajectory?.endReason !== 'agent_timeout';
    const item = bank.cases.find((entry) => entry.id === record.stimulus);
    const integrity = assessWorkflowIntegrity(record.trajectory, item, workflowInputs, record.variant);
    const integrityGate = record.gradeResult?.details?.some((result) =>
      (result.graderType ?? result.name) === 'workloom-integrity' &&
      result.passed === true && result.status !== 'error');
    if (!integrityGate) integrity.problems.push('missing-or-failed-integrity-grade');
    const integrityQualified = integrity.passed && integrityGate === true;
    pair[record.variant] = { quality, integrityQualified, metrics,
      model: record.trajectory ? controllerModel(record.trajectory) : undefined,
      sessionId: record.trajectory?.metadata?.sessionID,
      fixtureHash: record.trajectory?.stimulus?.tags?.fixture_sha,
      bankHash: record.trajectory?.stimulus?.tags?.bank_sha,
      status: record.status, endReason: record.trajectory?.endReason ?? null };
    grouped.set(pairId, pair);
    observations.push({ case: record.stimulus, variant: record.variant,
      status: record.status, quality, endReason: pair[record.variant].endReason,
      routeObserved: record.trajectory ? integrity.taskInvocations ? 'delegated' : 'direct' : 'unknown',
      taskInvocations: integrity.taskInvocations, completedWorkers: integrity.completedWorkers,
      integrityQualified, integrityProblems: integrity.problems,
      metrics: metrics && { trialWallTimeMs: metrics.trialWallTimeMs,
        agentWallTimeMs: metrics.wallTimeMs, nonAgentOverheadMs: metrics.nonAgentOverheadMs,
        aiCredits: metrics.aiCredits, inputTokens: metrics.inputTokens, outputTokens: metrics.outputTokens,
        inferenceCalls: metrics.inferenceCalls, toolCalls: metrics.toolCalls,
        checkEvidenceAvailable: metrics.checkEvidenceAvailable ?? false,
        timeToFirstCheckMs: metrics.timeToFirstCheckMs, checkDurationMs: metrics.checkDurationMs,
        fullSuiteRuns: metrics.fullSuiteRuns, duplicatePassingChecks: metrics.duplicatePassingChecks,
        controllerCreditShare: metrics.controllerCreditShare, agents: metrics.agents } });
  }
  const cases = [];
  let regression = false;
  for (const item of bank.cases) {
    const pairs = [...grouped].filter(([id]) => id.split('\0')[1] === item.id).map(([, pair]) => pair);
    const matched = pairs.filter((pair) => pair[baseline] && pair[treatment]);
    const rootModels = (arm) => new Set(matched.filter((pair) => pair[baseline].quality && pair[treatment].quality)
      .map((pair) => pair[arm].model));
    if (rootModels(baseline).size > 1 || rootModels(treatment).size > 1 || (treatment === 'auto' && baseline === 'direct' &&
        matched.some((pair) => pair[baseline].quality && pair[treatment].quality && pair[baseline].model !== pair[treatment].model))) {
      throw new Error('Root-model drift invalidates the paired comparison');
    }
    if (matched.some((pair) => pair[baseline].sessionId &&
        pair[baseline].sessionId === pair[treatment].sessionId)) {
      throw new Error('Both arms reused the same session context');
    }
    if (matched.some((pair) => pair[baseline].fixtureHash && pair[treatment].fixtureHash &&
        (pair[baseline].fixtureHash !== pair[treatment].fixtureHash || pair[baseline].bankHash !== pair[treatment].bankHash))) {
      throw new Error('Fixture/bank drift invalidates the paired comparison');
    }
    const qualityRegression = matched.some((pair) => pair[baseline].integrityQualified &&
      pair[treatment].integrityQualified && pair[baseline].quality && !pair[treatment].quality);
    regression ||= qualityRegression;
    const eligible = matched.filter((pair) => pair[baseline].quality && pair[treatment].quality &&
      pair[baseline].integrityQualified && pair[treatment].integrityQualified &&
      pair[baseline].metrics?.telemetryComplete && pair[treatment].metrics?.telemetryComplete &&
      pair[baseline].metrics.trialWallTimeMs !== null && pair[treatment].metrics.trialWallTimeMs !== null &&
      typeof pair[baseline].model === 'string' && pair[baseline].model &&
      pair[baseline].fixtureHash && pair[baseline].bankHash &&
      pair[baseline].fixtureHash === pair[treatment].fixtureHash && pair[baseline].bankHash === pair[treatment].bankHash &&
      pair[baseline].sessionId && pair[treatment].sessionId);
    const complete = matched.length >= minimumPairs && pairs.length === matched.length &&
      eligible.length === matched.length;
    let efficiency = 'inconclusive';
    let timeRatio = null;
    let creditRatio = null;
    if (complete) {
      const directTime = median(eligible.map((pair) => pair[baseline].metrics.trialWallTimeMs));
      const directCost = median(eligible.map((pair) => pair[baseline].metrics.aiCredits));
      const autoTime = median(eligible.map((pair) => pair[treatment].metrics.trialWallTimeMs));
      const autoCost = median(eligible.map((pair) => pair[treatment].metrics.aiCredits));
      timeRatio = directTime > 0 ? autoTime / directTime : null;
      creditRatio = directCost > 0 ? autoCost / directCost : null;
      efficiency = autoTime <= directTime && autoCost <= directCost &&
        (autoTime < directTime || autoCost < directCost) ? 'pareto-improvement'
        : autoTime === directTime && autoCost === directCost ? 'tie' : 'tradeoff-or-regression';
    }
    const samples = eligible.map((pair) => ({ baselineMs: pair[baseline].metrics.trialWallTimeMs,
      treatmentMs: pair[treatment].metrics.trialWallTimeMs, baselineCredits: pair[baseline].metrics.aiCredits,
      treatmentCredits: pair[treatment].metrics.aiCredits }));
    const range = (field) => samples.length
      ? { min: Math.min(...samples.map((sample) => sample[field])),
        max: Math.max(...samples.map((sample) => sample[field])) } : null;
    cases.push({ id: item.id, size: item.size, family: item.family, routing: item.routing,
      observedPairs: matched.length, missingPairs: pairs.length - matched.length,
      qualityRegression, telemetryQualifiedPairs: eligible.length,
      integrityQualifiedPairs: matched.filter((pair) =>
        pair[baseline].integrityQualified && pair[treatment].integrityQualified).length,
      minimumPairs, efficiency, medianTimeRatio: timeRatio, medianCreditRatio: creditRatio,
      observedRanges: baseline === 'direct'
        ? { directMs: range('baselineMs'), autoMs: range('treatmentMs'),
          directCredits: range('baselineCredits'), autoCredits: range('treatmentCredits') }
        : { baselineMs: range('baselineMs'), treatmentMs: range('treatmentMs'),
          baselineCredits: range('baselineCredits'), treatmentCredits: range('treatmentCredits') } });
  }
  return {
    version: 2, policy: bank.policy, baseline, treatment, observations, cases,
    verdict: regression ? 'quality-regression'
      : cases.some((item) => item.efficiency === 'inconclusive') ? 'inconclusive'
        : cases.every((item) => ['pareto-improvement', 'tie'].includes(item.efficiency)) &&
          cases.some((item) => item.efficiency === 'pareto-improvement') ? 'pareto-improvement'
          : 'no-overall-improvement',
    limits: [
      'Per-case pairs, including failed/skipped/timed-out runs, are retained; no aggregate score masks a quality regression.',
      'Minimum repetitions are a readiness floor, not statistical confidence. No p95 or significance claim from a tiny sample.',
      'Cost is controller plus all normalized worker usage; grader/judge costs are outside the trajectory and must be reported separately.',
      'Controlled and coupled-control families are reported separately; size alone is not a routing or workload oracle.',
      'Missing/stale execution bindings or unsettled delegation invalidate treatment. Representative adaptive work may stay direct; synthetic forced-delegation smoke cases are not performance evidence.',
    ],
  };
}
