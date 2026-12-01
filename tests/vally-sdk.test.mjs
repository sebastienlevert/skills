import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { delegationEvidence, rejectedTaskCalls } from '../evals/workloom/workflow-inputs.mjs';
import { advisorTaskRequest, configureNativeMode, guardSession, lifecycleEvent, nativeAdvisorSelection,
  nativeRoleSelections, normalizeModelCatalog, scopedTaskRequest } from '../evals/workloom/sdk-executor.mjs';

const models = normalizeModelCatalog([
  { id: 'gpt-6.2-sol', supportedReasoningEfforts: ['high'] },
  { id: 'gpt-6-luna', supportedReasoningEfforts: ['high'] },
]);
const selections = nativeRoleSelections(JSON.stringify({ version: 1,
  source: 'native-sdk', models }), models, { enabled: 'auto' }).selections;
const args = { prompt: 'Scoped native worker: intake (implementation).\nComplete intake.',
  model: 'gpt-6-luna', reasoning_effort: 'high' };
const event = (type, data, agentId) => ({ id: randomUUID(), type,
  timestamp: new Date().toISOString(), data, ...(agentId && { agentId }) });

function sessionFixture() {
  const handlers = new Set();
  const capture = { raw: [], lifecycle: [] };
  let finish;
  const session = {
    aborted: 0,
    on(handler) { handlers.add(handler); return () => handlers.delete(handler); },
    emit(value) { for (const handler of handlers) handler(value); },
    sendAndWait(message, timeout) {
      this.message = message;
      this.timeout = timeout;
      return new Promise((resolve) => { finish = resolve; });
    },
    async abort() { this.aborted++; },
    async disconnect() {},
  };
  guardSession(session, selections, capture);
  return { session, capture, finish: (value) => finish(value), handlers };
}
function startWorker(session) {
  session.emit(event('tool.execution_start', { toolName: 'task', toolCallId: 'call', arguments: args }));
  session.emit(event('subagent.started', { toolCallId: 'call', model: 'gpt-6-luna' }, 'worker'));
  session.emit(event('subagent.configured', { model: 'gpt-6-luna', reasoningEffort: 'high' }, 'worker'));
}

test('stale or offline model catalogs cannot admit a model request', () => {
  const stale = JSON.stringify({ version: 1, source: 'native-sdk',
    models: [{ id: 'gpt-6.1-luna' }] });
  assert.throws(() => nativeRoleSelections(stale, models, {}), /current native/);
  assert.throws(() => nativeRoleSelections(JSON.stringify({ version: 1,
    source: 'offline', models }), models, {}), /current native/);
  const prepared = JSON.stringify({ version: 1, source: 'native-sdk', models });
  const added = normalizeModelCatalog([...models.map((model) => ({ id: model.id,
    supportedReasoningEfforts: model.efforts })), { id: 'gemini-4-neon', supportedReasoningEfforts: ['high'] }]);
  assert.equal(nativeRoleSelections(prepared, added, {}).selections.implementation.request.model, 'gpt-6-luna');
  const newer = normalizeModelCatalog([...models.map((model) => ({ id: model.id,
    supportedReasoningEfforts: model.efforts })), { id: 'gpt-6.1-luna', supportedReasoningEfforts: ['high'] }]);
  assert.throws(() => nativeRoleSelections(prepared, newer, {}), /changes the verified role selection/);
});

test('advisor arms admit only the read-only consult contract at the verified model and effort', () => {
  const prepared = JSON.stringify({ version: 1, source: 'native-sdk', models });
  const profile = { enabled: true, model: 'sol', effort: 'high', maxConsults: 3 };
  const { request } = nativeAdvisorSelection(prepared, models, profile);
  assert.deepEqual(request, { model: 'gpt-6.2-sol', reasoning_effort: 'high' });
  const consult = { prompt: 'Advisor consult: plan-1 (plan).\nAdvise only.', model: 'gpt-6.2-sol',
    reasoning_effort: 'high' };
  assert.deepEqual(advisorTaskRequest(consult, request), { role: 'advisor', ...request });
  assert.deepEqual(advisorTaskRequest(JSON.stringify(consult), request).role, 'advisor');
  assert.throws(() => advisorTaskRequest({ ...consult, model: 'gpt-6-luna' }, request), /differs from the verified advisor/);
  for (const prompt of ['Scoped native worker: plan-1 (implementation).', 'Advisor consult: plan-1 (deploy).']) {
    assert.throws(() => advisorTaskRequest({ ...consult, prompt }, request), /advisor consult contract/);
  }
  const newer = normalizeModelCatalog([...models.map((model) => ({ id: model.id,
    supportedReasoningEfforts: model.efforts })), { id: 'gpt-6.3-sol', supportedReasoningEfforts: ['high'] }]);
  assert.throws(() => nativeAdvisorSelection(prepared, newer, profile), /changes the verified advisor selection/);
  assert.equal(scopedTaskRequest(args, selections).model, 'gpt-6-luna');
  assert.throws(() => scopedTaskRequest({ ...args, model: 'gpt-6.1-luna' }, selections), /differs/);
  assert.throws(() => scopedTaskRequest({ ...args, reasoning_effort: 'low' }, selections), /differs/);
  assert.throws(() => scopedTaskRequest({ ...args, prompt: 'Unscoped work' }, selections), /scoped role/);
});

test('native Autopilot completion preserves the original timeout and settled worker evidence', async () => {
  const { session, capture, finish, handlers } = sessionFixture();
  const result = session.sendAndWait({ prompt: 'Original bounded request', mode: 'immediate' }, 1234);
  startWorker(session);
  session.emit(event('session.idle', { mode: 'autopilot' }));
  let resolved = false;
  void result.then(() => { resolved = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(resolved, false);
  session.emit(event('subagent.completed', { toolCallId: 'call',
    model: 'gpt-6-luna', firstDispatchedModel: 'gpt-6-luna' }, 'worker'));
  finish({ data: { content: 'Integrated actual worker output' } });
  assert.equal((await result).data.content, 'Integrated actual worker output');
  assert.equal(session.message.agentMode, 'autopilot');
  assert.equal(session.timeout, 1234);
  assert.equal(capture.lifecycle.length, 3);
  assert.equal(capture.workerRequests.worker.model, 'gpt-6-luna');
  await session.disconnect();
  assert.equal(handlers.size, 0);
});

test('a root waiting turn cannot become a completed trial with workers still running', async () => {
  const { session, finish } = sessionFixture();
  const result = session.sendAndWait({ prompt: 'Request' }, 1000);
  startWorker(session);
  finish({ data: { content: 'Waiting for background workers' } });
  await assert.rejects(result, /preceded native worker settlement/);
  assert.equal(session.aborted, 1);
});

test('raw native worker failure aborts instead of waiting, replaying or claiming success', async () => {
  const { session, capture } = sessionFixture();
  const result = session.sendAndWait({ prompt: 'Request' }, 1000);
  startWorker(session);
  session.emit(event('subagent.failed', { toolCallId: 'call',
    model: 'gpt-6-luna', error: 'Private provider text must not become normalized evidence' }, 'worker'));
  await assert.rejects(result, /failed or was cancelled/);
  assert.equal(session.aborted, 1);
  assert.equal(capture.lifecycle.at(-1).data.eventType, 'subagent_failed');
  assert.equal(capture.lifecycle.at(-1).data.details.error, undefined);
});

test('native cancellation and configured model mismatch remain terminal failures', async () => {
  for (const value of [
    event('subagent.completed', { model: 'gpt-6-luna', cancelled: true }, 'worker'),
    event('subagent.configured', { model: 'gpt-6.2-sol', reasoningEffort: 'high' }, 'worker'),
    event('assistant.usage', { model: 'gpt-6.2-sol' }, 'worker'),
  ]) {
    const { session } = sessionFixture();
    const result = session.sendAndWait({ prompt: 'Request' }, 1000);
    startWorker(session);
    session.emit(value);
    await assert.rejects(result, /cancelled|differs|different model/);
    assert.equal(session.aborted, 1);
  }
});

test('admitted tasks without native startup cannot be mistaken for completed work', async () => {
  const { session, finish } = sessionFixture();
  const result = session.sendAndWait({ prompt: 'Request' }, 1000);
  session.emit(event('tool.execution_start', { toolName: 'task', toolCallId: 'call', arguments: args }));
  session.emit(event('tool.execution_complete', { toolCallId: 'call', success: true }));
  finish({ data: { content: 'Waiting for queued worker' } });
  await assert.rejects(result, /preceded native worker settlement/);
});
test('a task call the native tool rejects before startup is recoverable and not counted as delegation', async () => {
  const { session, capture, finish } = sessionFixture();
  const result = session.sendAndWait({ prompt: 'Request' }, 1000);
  session.emit(event('tool.execution_start', { toolName: 'task', toolCallId: 'bad', arguments: args }));
  session.emit(event('tool.execution_complete', { toolCallId: 'bad', success: false,
    error: { message: '"description": Required', code: 'failure' } }));
  startWorker(session);
  session.emit(event('subagent.completed', { toolCallId: 'call', model: 'gpt-6-luna' }, 'worker'));
  finish({ data: { content: 'Retried with a valid call' } });
  assert.equal((await result).data.content, 'Retried with a valid call');
  assert.equal(session.aborted, 0);
  assert.deepEqual(capture.rejectedTasks, ['bad']);
  const events = [
    { type: 'tool_call', data: { toolName: 'task', toolCallId: 'bad', arguments: args } },
    { type: 'tool_result', data: { toolCallId: 'bad', success: false } },
    { type: 'tool_call', data: { toolName: 'task', toolCallId: 'call', arguments: args } },
    { type: 'system', agentId: 'worker', data: { eventType: 'subagent_started', details: { toolCallId: 'call' } } },
    { type: 'tool_result', data: { toolCallId: 'call', success: true } },
  ];
  assert.deepEqual([...rejectedTaskCalls(events)], ['bad']);
  assert.equal(delegationEvidence({ events }).taskInvocations, 1);
  assert.equal(delegationEvidence({ events }).rejectedTaskCalls, 1);
  const failedAfterStart = sessionFixture();
  const launched = failedAfterStart.session.sendAndWait({ prompt: 'Request' }, 1000);
  startWorker(failedAfterStart.session);
  failedAfterStart.session.emit(event('tool.execution_complete', { toolCallId: 'call', success: false }));
  await assert.rejects(launched, /admission failed/);
});

test('lifecycle normalization preserves scoped model reports and ignores replay checkpoints', () => {
  const source = event('subagent.configured', { model: 'gpt-6-luna', reasoningEffort: 'high' }, 'worker');
  const normalized = lifecycleEvent(source);
  assert.equal(normalized.agentId, 'worker');
  assert.equal(normalized.data.details.reasoningEffort, 'high');
  assert.equal(lifecycleEvent({ ...source, checkpoint: true }), null);
  assert.equal(lifecycleEvent({ ...source, agentId: undefined }), null);
});

test('native mode is configured and read back instead of inferred from message metadata', async () => {
  let mode = 'interactive', requested;
  const session = { rpc: { mode: {
    async get() { return mode; },
    async set(value) { requested = value; mode = value.mode; return { status: 'changed', modelChanged: false }; },
  } } };
  assert.equal(await configureNativeMode(session), 'autopilot');
  assert.deepEqual(requested, { mode: 'autopilot', expectedMode: 'interactive' });
  session.rpc.mode.get = async () => 'interactive';
  await assert.rejects(configureNativeMode(session), /did not enter/);
});

test('mode configuration cannot silently switch the approved controller model', async () => {
  const session = { rpc: { mode: {
    async get() { return 'interactive'; },
    async set() { return { status: 'changed', modelChanged: true }; },
  } } };
  await assert.rejects(configureNativeMode(session), /unapproved model change/);
});
