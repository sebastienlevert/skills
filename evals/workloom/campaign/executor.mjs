import { open, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CopilotClient } from '@github/copilot-sdk';
import { WorkloomCopilotExecutor } from '../sdk-executor.mjs';
import { summarizeTrajectory } from '../metrics.mjs';
import { assessWorkflowIntegrity, loadWorkflowInputs } from '../workflow-inputs.mjs';
import { loadRepositoryBank } from '../repositories.mjs';
import { home } from '../prepare.mjs';
import { CAMPAIGN_DIR_ENV, CAMPAIGN_EXECUTOR, STALL_ERROR, admitTrial, checkAdmission, completeTrial, failTrial,
  files, haltCampaign, readBudget, readManifest, writeJsonAtomic } from './campaign.mjs';
import { currentIdentityOptions, runtimeEnv } from './identity.mjs';

export class InfrastructureStallError extends Error {
  constructor(stall) {
    super(`No session event for ${Math.round(stall.idleMs / 1000)}s while a turn was in flight; session aborted`);
    this.name = 'InfrastructureStallError';
    this.code = STALL_ERROR;
    // An explicit decision keeps Vally from re-classifying the abort as a retryable timeout.
    this.retryable = false;
    this.stall = stall;
  }
}

// Aborts a session whose in-flight turn produces no session event for stallMs.
export function watchSession(session, { stallMs, onActivity = () => {}, onStall = () => {}, now = Date.now }) {
  if (!(stallMs > 0)) throw new Error('The stall watchdog requires a positive interval');
  let lastEventAt = now(), lastEventType = null, inFlight = 0, timer, stalled = null;
  const waiters = new Set();
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(check, Math.max(1, ms));
    timer.unref?.();
  };
  function check() {
    timer = undefined;
    if (!inFlight || stalled) return;
    const idleMs = now() - lastEventAt;
    if (idleMs < stallMs) return arm(stallMs - idleMs);
    stalled = { stallMs, idleMs, lastEventAt: new Date(lastEventAt).toISOString(), lastEventType,
      detectedAt: new Date(now()).toISOString() };
    onStall(stalled);
    const error = new InfrastructureStallError(stalled);
    for (const reject of waiters) reject(error);
    void Promise.resolve().then(() => session.abort()).catch(() => {});
  }
  const unsubscribe = session.on((event) => {
    lastEventAt = now();
    lastEventType = event?.type ?? null;
    onActivity({ kind: 'event', eventType: lastEventType, at: lastEventAt, inFlight: inFlight > 0 });
  });
  const dispose = () => {
    clearTimeout(timer);
    timer = undefined;
    if (typeof unsubscribe === 'function') unsubscribe();
  };
  const send = session.sendAndWait.bind(session);
  session.sendAndWait = async (...args) => {
    if (stalled) throw new InfrastructureStallError(stalled);
    let reject;
    const stall = new Promise((_, fail) => { reject = fail; });
    waiters.add(reject);
    inFlight++;
    lastEventAt = now();
    onActivity({ kind: 'turn-start', at: lastEventAt, inFlight: true });
    arm(stallMs);
    try {
      return await Promise.race([send(...args), stall]);
    } finally {
      waiters.delete(reject);
      if (!--inFlight) {
        clearTimeout(timer);
        timer = undefined;
      }
      onActivity({ kind: 'turn-end', at: now(), inFlight: inFlight > 0 });
    }
  };
  const disconnect = session.disconnect.bind(session);
  session.disconnect = async (...args) => {
    try { return await disconnect(...args); } finally { dispose(); }
  };
  return { get stalled() { return stalled; }, dispose };
}

// Best-effort, throttled heartbeat file with a trailing write so the last event is never lost.
export function createHeartbeat(path, { intervalMs = 5000, now = Date.now } = {}) {
  let snapshot = {}, lastWrite = -Infinity, trailing, chain = Promise.resolve();
  const flush = () => {
    clearTimeout(trailing);
    trailing = undefined;
    lastWrite = now();
    const text = `${JSON.stringify({ ...snapshot, writtenAt: new Date(lastWrite).toISOString() }, null, 2)}\n`;
    chain = chain.then(() => writeFile(path, text)).catch(() => {});
    return chain;
  };
  const update = (fields = {}, force = false) => {
    snapshot = { ...snapshot, ...fields };
    if (force || now() - lastWrite >= intervalMs) return flush();
    if (!trailing) {
      trailing = setTimeout(flush, Math.max(1, intervalMs - (now() - lastWrite)));
      trailing.unref?.();
    }
    return chain;
  };
  update.reset = (fields) => {
    snapshot = {};
    return update(fields, true);
  };
  update.settled = () => chain;
  update.stop = () => {
    clearTimeout(trailing);
    trailing = undefined;
    return chain;
  };
  return update;
}

export function campaignClientFactory({ Client = CopilotClient, authentication, cap, onSession }) {
  const attach = async (session) => {
    try { onSession(session); } catch (error) {
      await Promise.allSettled([session.abort(), session.disconnect()]);
      throw error;
    }
    return session;
  };
  class CampaignClient extends Client {
    async createSession(config) {
      const session = await super.createSession({ ...config, sessionLimits: { maxAiCredits: cap() } });
      session.on('session_limits_exhausted.requested', () => { void session.abort().catch(() => {}); });
      return attach(session);
    }
    async resumeSession(id, config) {
      return attach(await super.resumeSession(id, { ...config, sessionLimits: { maxAiCredits: cap() } }));
    }
  }
  return (env, telemetry, onGetTraceContext) => {
    const credentials = authentication();
    if (!credentials) throw new Error('The campaign identity must be resolved before a client is created');
    return new CampaignClient({ env: runtimeEnv(env), telemetry, onGetTraceContext, ...credentials });
  };
}

export async function createCampaignExecutor({ dir = process.env[CAMPAIGN_DIR_ENV], createDelegate,
  authenticate = currentIdentityOptions, bank, workflows, heartbeatIntervalMs = 5000 } = {}) {
  if (!dir) throw new Error(`${CAMPAIGN_DIR_ENV} must name a prepared campaign directory`);
  dir = resolve(dir);
  const manifest = await readManifest(dir);
  const state = await readBudget(dir, manifest);
  bank ??= await loadRepositoryBank();
  workflows ??= await loadWorkflowInputs(home);
  const budgetPath = join(dir, files.budget);
  const persist = () => writeJsonAtomic(budgetPath, state);
  const heartbeat = createHeartbeat(join(dir, files.heartbeat), { intervalMs: heartbeatIntervalMs });
  const { stallMs } = manifest.watchdog;
  let lock, authentication, current = null, activeCap = manifest.admission.sessionAiCredits;
  const onSession = (session) => {
    const trial = current;
    if (!trial) throw new Error('A campaign session was created outside an admitted trial');
    trial.sessionId = session.sessionId ?? null;
    let events = 0;
    heartbeat({ phase: 'session', sessionId: trial.sessionId }, true);
    trial.watch = watchSession(session, { stallMs,
      onActivity: ({ kind, eventType, at, inFlight }) => {
        if (kind === 'event') events++;
        heartbeat({ phase: inFlight ? 'turn' : 'idle', turnInFlight: inFlight,
          lastEventAt: new Date(at).toISOString(), ...(kind === 'event' && { lastEventType: eventType }), events },
        kind !== 'event');
      },
      onStall: (stall) => {
        trial.stall = stall;
        heartbeat({ phase: 'stalled', stall }, true);
      } });
  };
  const cap = () => activeCap;
  let delegate;
  if (createDelegate) delegate = createDelegate({ onSession, cap });
  else {
    const create = campaignClientFactory({ authentication: () => authentication, cap, onSession });
    delegate = new WorkloomCopilotExecutor({
      createClient: (telemetry, trace) => create(process.env, telemetry, trace),
      createEnvClient: (env, telemetry, trace) => create(env, telemetry, trace),
    });
  }
  const executor = {
    name: CAMPAIGN_EXECUTOR,
    validateConfig: (config) => delegate.validateConfig?.(config),
    configureTracing: (config) => delegate.configureTracing?.(config),
    async execute(stimulus, options) {
      if (!lock) lock = await open(join(dir, files.executionLock), 'wx');
      const binding = JSON.parse(await readFile(join(options.workDir, '.workloom', 'workflow.json'), 'utf8'));
      const request = { stimulus: stimulus.name, binding, expectedBinding: workflows.arms[binding.arm]?.binding };
      let admitted;
      try {
        // A refused trial never reaches identity resolution or the network.
        checkAdmission(state, manifest, request);
        if (!createDelegate) authentication ??= await authenticate();
        admitted = admitTrial(state, manifest, request);
      } catch (error) {
        haltCampaign(state, state.admitted.length + 1, `not-admitted: ${error.message}`);
        await persist();
        throw error;
      }
      activeCap = admitted.cap;
      const startedAt = new Date().toISOString();
      current = { ...admitted, stall: null, sessionId: null };
      heartbeat.reset({ version: 1, runId: manifest.runId, sequence: admitted.sequence, trial: admitted.key,
        phase: 'admitted', startedAt, stallMs, turnInFlight: false, events: 0 });
      await persist();
      try {
        const trajectory = await delegate.execute(stimulus, options);
        if (current.stall) {
          throw Object.assign(new InfrastructureStallError(current.stall), { partialTrajectory: trajectory });
        }
        const metrics = summarizeTrajectory(trajectory);
        const item = bank.cases.find((entry) => entry.id === stimulus.name);
        const integrity = assessWorkflowIntegrity(trajectory, item, workflows, binding.arm);
        completeTrial(state, manifest, { admitted, trajectory, metrics, integrity, startedAt,
          completedAt: new Date().toISOString() });
        await persist();
        return trajectory;
      } catch (error) {
        let metrics = null;
        try { metrics = error?.partialTrajectory ? summarizeTrajectory(error.partialTrajectory) : null; } catch {
          metrics = null;
        }
        failTrial(state, { admitted, error, metrics,
          stall: current.stall ?? (error?.code === STALL_ERROR ? error.stall : null),
          startedAt, completedAt: new Date().toISOString() });
        await persist();
        throw error;
      } finally {
        current.watch?.dispose();
        heartbeat({ phase: 'settled', turnInFlight: false, completedAt: new Date().toISOString() }, true);
        await heartbeat.settled();
        current = null;
      }
    },
    async shutdown() {
      try { await delegate.shutdown?.(); } finally {
        await heartbeat.stop();
        if (lock) {
          await lock.close();
          await unlink(join(dir, files.executionLock)).catch(() => {});
          lock = undefined;
        }
      }
    },
  };
  for (const field of ['supportsPreparedWorkspace', 'supportsMultiTurn', 'supportsTurnCompletion',
    'supportsSimulation', 'supportsMcpSimulation', 'supportsAttachments']) executor[field] = delegate[field];
  executor.supportsEnvVars = true;
  return executor;
}

export async function registerExecutors(registry) {
  registry.register(await createCampaignExecutor());
}
