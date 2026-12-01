import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CopilotClient } from '@github/copilot-sdk';
import { CopilotSdkExecutor } from '@microsoft/vally/executor';
import { CopilotAdapter } from '@microsoft/vally/trajectory';
import { computeMetrics } from '@microsoft/vally';
import { mergeConfig, resolveModels } from './workflows/candidate/swarm/scripts/config.mjs';
import { mergeConfig as advisorConfig, resolveAdvisor } from './workflows/advisor/advisor/scripts/advisor.mjs';
import { ADVISOR_CONTRACT, sha256 } from './workflow-inputs.mjs';

const roles = new Set(['coordinator', 'implementation', 'research', 'review', 'proof']);
const taskTool = (name) => /^(?:functions\.)?task$/.test(name ?? '');
const runtimeEnv = (env = process.env) => {
  const result = { ...env };
  delete result.COPILOT_CLI_PATH;
  return result;
};
export function normalizeModelCatalog(models) {
  return models.map((model) => ({ id: model.id,
    ...(model.supportedReasoningEfforts && { efforts: [...model.supportedReasoningEfforts].sort() }) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
export function nativeRoleSelections(text, liveModels, profile) {
  const catalog = preparedCatalog(text, liveModels);
  const config = mergeConfig({ ...profile, enabled: profile.enabled === false ? 'off' : profile.enabled });
  // Host additions are tolerated only when every prepared model is still live and role resolution is unchanged.
  const selections = resolveModels(config, catalog.models);
  if (JSON.stringify(selections) !== JSON.stringify(resolveModels(config, liveModels))) {
    throw new Error('The live model catalog changes the verified role selection');
  }
  return { config, selections };
}
function preparedCatalog(text, liveModels) {
  const catalog = JSON.parse(text);
  const live = new Set(liveModels.map((model) => JSON.stringify(model)));
  if (catalog.version !== 1 || catalog.source !== 'native-sdk' || !Array.isArray(catalog.models) ||
      !catalog.models.length || !catalog.models.every((model) => live.has(JSON.stringify(model)))) {
    throw new Error('A current native SDK model catalog is required before model execution');
  }
  return catalog;
}
export function nativeAdvisorSelection(text, liveModels, profile) {
  const catalog = preparedCatalog(text, liveModels);
  const config = advisorConfig(profile);
  const request = resolveAdvisor(config, catalog.models);
  if (JSON.stringify(request) !== JSON.stringify(resolveAdvisor(config, liveModels))) {
    throw new Error('The live model catalog changes the verified advisor selection');
  }
  return { config, request };
}
export function advisorTaskRequest(args, request) {
  if (typeof args === 'string') args = JSON.parse(args);
  if (!ADVISOR_CONTRACT.test(args?.prompt ?? '')) throw new Error('Native task lacks the advisor consult contract');
  if (args.model !== request.model || args.reasoning_effort !== request.reasoning_effort) {
    throw new Error('Native task model/effort differs from the verified advisor request');
  }
  return { role: 'advisor', ...request };
}
export function scopedTaskRequest(args, selections) {
  if (typeof args === 'string') args = JSON.parse(args);
  const role = args?.prompt?.match(/^Scoped native worker: [a-z0-9-]+ \(([a-z]+)\)\./)?.[1];
  if (!roles.has(role)) throw new Error('Native task lacks its prepared scoped role contract');
  const request = selections[role].request;
  if (request.model && args.model !== request.model ||
      request.reasoning_effort && args.reasoning_effort !== request.reasoning_effort ||
      request.context_tier && args.context_tier !== request.context_tier) {
    throw new Error('Native task model/effort differs from the verified role request');
  }
  return { role, ...request };
}
export function lifecycleEvent(event) {
  const kinds = { 'subagent.started': 'subagent_started', 'subagent.configured': 'subagent_configured',
    'subagent.completed': 'subagent_completed', 'subagent.failed': 'subagent_failed' };
  if (!kinds[event.type] || !event.agentId?.trim() || event.checkpoint) return null;
  const data = event.data ?? {};
  return { type: 'system', timestamp: event.timestamp, agentId: event.agentId.trim(),
    data: { eventType: kinds[event.type], details: Object.fromEntries([
      'toolCallId', 'model', 'reasoningEffort', 'contextTier', 'firstDispatchedModel', 'cancelled',
      'executionMode', 'totalTokens', 'totalToolCalls', 'durationMs',
    ].filter((key) => data[key] !== undefined).map((key) => [key, data[key]])) } };
}
export async function configureNativeMode(session) {
  const current = await session.rpc.mode.get();
  if (current !== 'autopilot') {
    const changed = await session.rpc.mode.set({ mode: 'autopilot', expectedMode: current });
    if (changed.modelChanged || changed.deferImplementation || changed.confirmation) {
      throw new Error('Native Autopilot mode requires an unapproved model change or confirmation');
    }
  }
  const actual = await session.rpc.mode.get();
  if (actual !== 'autopilot') throw new Error('Native session did not enter Autopilot mode');
  return actual;
}

export function guardSession(session, admission, capture) {
  const admit = typeof admission === 'function' ? admission : (args) => scopedTaskRequest(args, admission);
  const originalSend = session.sendAndWait.bind(session);
  const nativeAbort = session.abort.bind(session);
  const nativeDisconnect = session.disconnect.bind(session);
  const workers = new Map(), tasks = new Map(), seen = new Set(), startedCalls = new Set();
  capture.workerRequests = {};
  capture.rejectedTasks = [];
  let failure, rejectFailure;
  const failed = new Promise((_, reject) => { rejectFailure = reject; });
  void failed.catch(() => {});
  const fail = (reason) => {
    if (failure) return;
    failure = new Error(reason);
    capture.failure = failure;
    rejectFailure(failure);
    void nativeAbort().catch(() => {});
  };
  const unsubscribe = session.on((event) => {
    if (event.id && seen.has(event.id) || event.checkpoint) return;
    if (event.id) seen.add(event.id);
    capture.raw.push(event);
    if (event.type === 'tool.execution_start' && !event.agentId && taskTool(event.data?.toolName)) {
      try { tasks.set(event.data.toolCallId, capture.effectiveRequests?.get(event.data.toolCallId) ??
        admit(event.data.arguments)); }
      catch { fail('Controller dispatched an unbound native task request'); }
    }
    if (event.type === 'tool.execution_complete' && !event.agentId &&
        tasks.has(event.data?.toolCallId) && event.data.success !== true) {
      // A call the native tool rejected before any worker started (for example invalid input) is a
      // recoverable tool error the controller can correct; only a launched task's failure is terminal.
      if (startedCalls.has(event.data.toolCallId)) fail('Native task admission failed; no automatic replay');
      else {
        tasks.delete(event.data.toolCallId);
        capture.rejectedTasks.push(event.data.toolCallId);
      }
    }
    if (event.type === 'assistant.usage' && event.agentId) {
      const request = workers.get(event.agentId.trim())?.request;
      if (request?.model && event.data?.model && request.model !== event.data.model) {
        fail('Native worker inference used a different model from its verified request');
      }
    }
    const normalized = lifecycleEvent(event);
    if (!normalized) return;
    capture.lifecycle.push(normalized);
    const id = normalized.agentId, data = event.data ?? {};
    if (event.type === 'subagent.started') {
      const request = tasks.get(data.toolCallId);
      if (!request || workers.has(id)) return fail('Unbound or duplicate native worker startup');
      startedCalls.add(data.toolCallId);
      workers.set(id, { request, status: 'running' });
      capture.workerRequests[id] = request;
    }
    const worker = workers.get(id);
    if (!worker) return fail('Native worker event has no matching startup');
    if (data.model && worker.request.model && data.model !== worker.request.model ||
        data.reasoningEffort && worker.request.reasoning_effort &&
        data.reasoningEffort !== worker.request.reasoning_effort ||
        data.contextTier && worker.request.context_tier &&
        data.contextTier !== worker.request.context_tier ||
        data.firstDispatchedModel && worker.request.model &&
        data.firstDispatchedModel !== worker.request.model) {
      return fail('Native worker execution differs from its verified role request');
    }
    if (event.type === 'subagent.failed' || data.cancelled) {
      worker.status = 'failed';
      return fail('Native worker failed or was cancelled; no automatic replay');
    }
    if (event.type === 'subagent.completed') worker.status = 'completed';
  });
  session.sendAndWait = async (options, timeout) => {
    if (failure) throw failure;
    const message = typeof options === 'string' ? { prompt: options } : options;
    if (message.agentMode && message.agentMode !== 'autopilot') {
      throw new Error('This executor requires native Autopilot completion');
    }
    const result = await Promise.race([
      originalSend({ ...message, agentMode: 'autopilot' }, timeout), failed,
    ]);
    if (tasks.size !== workers.size || [...workers.values()].some((worker) => worker.status !== 'completed')) {
      fail('Controller completion preceded native worker settlement');
      throw failure;
    }
    return result;
  };
  session.disconnect = async () => {
    try { return await nativeDisconnect(); } finally { unsubscribe(); }
  };
  return session;
}

export class WorkloomCopilotExecutor {
  name = 'workloom-copilot-sdk';
  constructor(options = {}) {
    this.captures = new Map();
    const wrap = (client) => new Proxy(client, { get: (target, key) => {
      if (key !== 'createSession' && key !== 'resumeSession') {
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (...args) => {
        const config = key === 'createSession' ? args[0] : args[1];
        const workloom = (name) => readFile(join(config.workingDirectory, '.workloom', name), 'utf8');
        const text = await workloom('model-catalog.json');
        const liveModels = normalizeModelCatalog(await target.listModels());
        const binding = JSON.parse(await workloom('workflow.json'));
        let admit;
        if (binding.arm === 'advisor') {
          const { request } = nativeAdvisorSelection(text, liveModels, JSON.parse(await workloom('advisor.json')));
          admit = (taskArgs) => advisorTaskRequest(taskArgs, request);
        } else {
          const { config: effective, selections } = nativeRoleSelections(text, liveModels,
            JSON.parse(await workloom('swarm.json')));
          admit = (taskArgs) => {
            if (effective.enabled === 'off') throw new Error('Direct control cannot dispatch workers');
            return scopedTaskRequest(taskArgs, selections);
          };
        }
        const previousHook = config.hooks?.onPreToolUse;
        const effectiveRequests = new Map();
        const guarded = { ...config, hooks: { ...config.hooks,
          onPreToolUse: async (input, invocation) => {
            const prior = await previousHook?.(input, invocation);
            if (!taskTool(input.toolName) || prior?.permissionDecision === 'deny') return prior;
            try {
              const request = admit(prior?.modifiedArgs ?? input.toolArgs);
              if (input.toolCallId) effectiveRequests.set(input.toolCallId, request);
              return prior;
            } catch {
              return { permissionDecision: 'deny',
                permissionDecisionReason: 'Use only the prepared role or advisor request resolved from .workloom/model-catalog.json; direct controls stay direct.' };
            }
          } } };
        const session = key === 'createSession' ? await target.createSession(guarded) :
          await target.resumeSession(args[0], guarded);
        const capture = { raw: [], lifecycle: [], workDir: config.workingDirectory,
          startedAt: new Date(), sessionId: session.sessionId, catalogSha256: sha256(text),
          effectiveRequests, arm: binding.arm };
        this.captures.set(session.sessionId, capture);
        try {
          guardSession(session, admit, capture);
          capture.nativeAgentMode = await configureNativeMode(session);
          return session;
        } catch (error) {
          await Promise.allSettled([session.abort(), session.disconnect()]);
          this.captures.delete(session.sessionId);
          throw error;
        }
      };
    } });
    this.delegate = new CopilotSdkExecutor({ ...options,
      createClient: (telemetry, trace) => wrap(options.createClient
        ? options.createClient(telemetry, trace)
        : new CopilotClient({ env: runtimeEnv(), telemetry, onGetTraceContext: trace })),
      createEnvClient: (env, telemetry, trace) => wrap(options.createEnvClient
        ? options.createEnvClient(env, telemetry, trace)
        : new CopilotClient({ env: runtimeEnv(env), telemetry, onGetTraceContext: trace })),
    });
    for (const field of ['supportsPreparedWorkspace', 'supportsMultiTurn', 'supportsTurnCompletion',
      'supportsSimulation', 'supportsMcpSimulation', 'supportsAttachments', 'supportsEnvVars']) {
      this[field] = this.delegate[field];
    }
    this.supportsEnvVars = true;
  }
  validateConfig(config) { return this.delegate.validateConfig(config); }
  configureTracing(config) { return this.delegate.configureTracing(config); }
  async execute(stimulus, options) {
    try {
      const trajectory = await this.delegate.execute(stimulus, options);
      const capture = this.captures.get(trajectory.metadata.sessionID);
      if (!capture || stimulus.tags?.model_catalog_sha !== capture.catalogSha256) {
        throw new Error('Executed model catalog differs from declared trial input');
      }
      if (capture.failure) throw capture.failure;
      trajectory.events = [...trajectory.events, ...capture.lifecycle]
        .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      trajectory.metrics = { ...computeMetrics(trajectory.events), wallTimeMs: trajectory.metrics.wallTimeMs };
      trajectory.metadata.executionProtocol = 'workloom-autopilot-v1';
      trajectory.metadata.agentModeRequested = 'autopilot';
      trajectory.metadata.nativeAgentMode = capture.nativeAgentMode;
      trajectory.metadata.modelCatalogSha256 = capture.catalogSha256;
      trajectory.metadata.workerRequests = capture.workerRequests;
      trajectory.metadata.rejectedTaskCalls = capture.rejectedTasks;
      trajectory.metadata.workflowArm = capture.arm;
      this.captures.delete(trajectory.metadata.sessionID);
      return trajectory;
    } catch (error) {
      const capture = [...this.captures.values()].find((entry) => entry.workDir === options.workDir);
      if (capture) {
        const adapter = new CopilotAdapter();
        capture.raw.forEach((event) => adapter.on(event));
        error.partialTrajectory = { id: randomUUID(), output: '',
          events: [...adapter.events, ...capture.lifecycle],
          stimulus, workDir: options.workDir, endReason: 'execution_error',
          metadata: { executor: 'copilot-sdk', executionProtocol: 'workloom-autopilot-v1',
            sessionID: capture.sessionId, startedAt: capture.startedAt, completedAt: new Date(),
            workerRequests: capture.workerRequests, modelCatalogSha256: capture.catalogSha256,
            model: adapter.model ?? options.model ?? 'unknown', skillsLoaded: adapter.skillsLoaded, partial: true },
          metrics: computeMetrics(adapter.events) };
      }
      throw error;
    }
  }
  async shutdown() {
    try { return await this.delegate.shutdown(); } finally { this.captures.clear(); }
  }
}
export function registerExecutors(registry) { registry.register(new WorkloomCopilotExecutor()); }
