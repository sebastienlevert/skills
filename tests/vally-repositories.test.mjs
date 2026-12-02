import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { generated, home } from '../evals/workloom/prepare.mjs';
import { applyRepositoryReference, canonicalPatch, gradeRepository, loadRepositoryBank,
  materializeRepository } from '../evals/workloom/repositories.mjs';
import { repositoryFingerprint } from '../evals/workloom/repositories/fingerprint.mjs';
import { assessWorkflowIntegrity, loadWorkflowInputs } from '../evals/workloom/workflow-inputs.mjs';
import { ProtocolGrader } from '../evals/workloom/graders.mjs';
import { checkReceipts } from '../evals/workloom/metrics.mjs';

async function fixture(t, id) {
  const bank = await loadRepositoryBank();
  const item = bank.cases.find((entry) => entry.id === id);
  const parent = join(generated, 'test-fixtures');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'repository-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'checkout');
  await materializeRepository(item, root, bank);
  return { root, bank, item };
}

test('real workload inputs are pinned full repositories without future history or prescribed edit paths', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-workspace-initialization');
  assert.equal(bank.cases.length, 11);
  assert.equal(bank.cases.filter((entry) => entry.size === 'large').length, 7);
  assert.ok((await readdir(root)).includes('README.md'));
  assert.ok(!(await readdir(root)).includes('.git'));
  const task = JSON.parse(await readFile(join(root, '.benchmark', 'task.json'), 'utf8'));
  assert.equal(task.startingRevision, item.base);
  assert.equal(task.reference, undefined);
  assert.equal(task.writePaths, undefined);
  const contract = await readFile(join(root, '.benchmark', 'acceptance', 'tests', 'init-toolkit.test.mjs'), 'utf8');
  assert.match(contract, /initializeToolkit/);
  const instructions = await readFile(join(root, 'AGENTS.md'), 'utf8');
  assert.doesNotMatch(instructions, /must[\s\S]{0,40}execute bounded native workers|node checks\.mjs/);
  assert.match(instructions, /No minimum worker count/);
  const source = await readFile(join(root, 'README.md'), 'utf8');
  assert.doesNotMatch(source, /skills\/init-toolkit\/SKILL\.md/);
});

test('trusted repository grading rejects the starter and accepts the actual historical change without mutating input', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-workspace-initialization');
  const before = await repositoryFingerprint(root);
  assert.equal((await gradeRepository(item, root, bank)).passed, false);
  assert.equal(await repositoryFingerprint(root), before);
  await applyRepositoryReference(item, root, bank);
  const changed = await repositoryFingerprint(root);
  const result = await gradeRepository(item, root, bank);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.ok(result.counts.passed > 0);
  assert.equal(await repositoryFingerprint(root), changed);
});

test('the authored greenfield builds fail on the starter and pass with their multi-module references', async (t) => {
  for (const [id, files, minimum, phrase] of [['repo-vault-run-cli', 7, 26, /teleporters 1-9/],
    ['repo-sheet-calc', 6, 49, /parse\.mjs exports parseAddress/], ['repo-task-graph', 7, 55, /tools\/task-graph/]]) {
    const { root, bank, item } = await fixture(t, id);
    assert.equal(item.family, 'greenfield-build');
    assert.equal(item.acceptanceTests.length, files);
    assert.match(await readFile(join(root, 'REQUEST.md'), 'utf8'), phrase);
    assert.ok(!(await readdir(root)).includes('tools'));
    assert.equal((await gradeRepository(item, root, bank)).passed, false, id);
    await applyRepositoryReference(item, root, bank);
    const result = await gradeRepository(item, root, bank);
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.ok(result.counts.passed >= minimum, `${id}: ${result.counts.passed}`);
  }
});

test('the brownfield rules-2 change fails on the existing game and passes with its coupled reference', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-vault-run-v2');
  assert.equal(item.family, 'brownfield-feature');
  assert.equal(item.units, 1);
  assert.equal(item.acceptanceTests.filter((path) => path.startsWith('tests/vault-run-v2-')).length, 7);
  assert.match(await readFile(join(root, 'REQUEST.md'), 'utf8'), /rules 2/);
  assert.ok((await readdir(join(root, 'tools', 'vault-run'))).includes('engine.mjs'));
  assert.equal((await gradeRepository(item, root, bank)).passed, false);
  await applyRepositoryReference(item, root, bank);
  const result = await gradeRepository(item, root, bank);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.ok(result.counts.passed >= 50, `${result.counts.passed}`);
});

test('hidden acceptance tests grade the trusted copy without reaching the agent', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-vault-run-v2-hidden');
  assert.equal(item.hiddenTests.length, 3);
  const supplied = await readdir(join(root, '.benchmark', 'acceptance', 'tests'));
  for (const path of item.hiddenTests) assert.ok(!supplied.includes(path.slice('tests/'.length)), path);
  const task = JSON.parse(await readFile(join(root, '.benchmark', 'task.json'), 'utf8'));
  assert.equal(task.acceptanceTests.length, item.acceptanceTests.length - 3);
  assert.ok(task.acceptanceTests.every((path) => !item.hiddenTests.includes(path)));
  assert.match(await readFile(join(root, 'REQUEST.md'), 'utf8'), /hidden acceptance tests that are not supplied/);
  assert.equal((await gradeRepository(item, root, bank)).passed, false);
  await applyRepositoryReference(item, root, bank);
  const visible = spawnSync(process.execPath, ['.benchmark/acceptance.mjs'], { cwd: root, encoding: 'utf8', timeout: 120000 });
  assert.equal(visible.status, 0, visible.stdout + visible.stderr);
  assert.doesNotMatch(visible.stdout, /vault-run-v2-(solver|analyze|replay)/);
  const result = await gradeRepository(item, root, bank);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.ok(result.counts.passed >= 50, `${result.counts.passed}`);
});

test('the public acceptance runner resolves tests against the checkout without modifying it', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-vault-run-cli');
  const run = (...files) => spawnSync(process.execPath, ['.benchmark/acceptance.mjs', ...files],
    { cwd: root, encoding: 'utf8', timeout: 120000 });
  assert.notEqual(run('tests/vault-run-map.test.mjs').status, 0);
  await applyRepositoryReference(item, root, bank);
  const before = await repositoryFingerprint(root);
  const dependencies = (await readdir(join(root, 'node_modules'))).sort();
  const one = run('tests/vault-run-map.test.mjs');
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.match(one.stdout, /# public acceptance: tests\/vault-run-map\.test\.mjs\n[\s\S]*# fail 0/);
  const all = run();
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /# public acceptance: [\s\S]*tests\/vault-run-cli\.test\.mjs[\s\S]*# pass 26\n/);
  assert.equal(run('tests/missing.test.mjs').status, 2);
  assert.equal(await repositoryFingerprint(root), before);
  assert.deepEqual((await readdir(join(root, 'node_modules'))).sort(), dependencies);
  assert.match(await readFile(join(root, 'AGENTS.md'), 'utf8'), /node \.benchmark\/acceptance\.mjs/);
});

test('frozen patch canonicalization tolerates checkout CRLF without dropping meaningful changes', () => {
  const patch = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n';
  assert.equal(canonicalPatch(patch.replace(/\n/g, '\r\n')), patch);
  assert.notEqual(canonicalPatch(patch.replace('+new', '+different')), patch);
});

test('representative adaptive work may stay direct or use zero advisor consults without losing valid evidence', async () => {
  const item = (await loadRepositoryBank()).cases.find((entry) => entry.id === 'repo-approval-policy');
  const inputs = await loadWorkflowInputs(home);
  for (const arm of ['auto', 'advisor']) {
    const skill = inputs.arms[arm].skills[arm === 'advisor' ? 'advisor' : 'implement'];
    const trajectory = { workDir: 'fixture', events: [{
      type: 'skill_activation', data: { name: skill.name,
        path: `fixture/${skill.name}/SKILL.md`, content: skill.activationContent },
    }], metadata: { executionProtocol: 'workloom-autopilot-v1', modelCatalogSha256: 'c'.repeat(64) },
    stimulus: { tags: { request_version: '2', workflow_set_sha: inputs.workflowSetSha256,
      execution_protocol: 'workloom-autopilot-v1', model_catalog_sha: 'c'.repeat(64) } } };
    const assessed = assessWorkflowIntegrity(trajectory, item, inputs, arm);
    assert.equal(assessed.passed, true, `${arm}: ${assessed.problems.join(', ')}`);
    assert.equal(assessed.delegationRequired, false);
    assert.equal(assessed.taskInvocations, 0);
    trajectory.events.push({ type: 'tool_call',
      data: { toolName: 'task', toolCallId: 'unsettled', arguments: {} } });
    assert.equal(assessWorkflowIntegrity(trajectory, item, inputs, arm).passed, false);
  }
});

test('no-split controls allow one settled delegated owner in the candidate arm, never two or any in direct', async () => {
  const item = (await loadRepositoryBank()).cases.find((entry) => entry.id === 'repo-paper-crlf');
  assert.equal(item.maxWorkers, 1);
  const inputs = await loadWorkflowInputs(home);
  const build = (arm, workers, contracts = []) => {
    const skills = inputs.arms[arm].skills;
    const activation = (skill) => ({ type: 'skill_activation', data: { name: skill.name,
      path: `fixture/${skill.name}/SKILL.md`, content: skill.activationContent } });
    const events = [activation(skills.implement), ...(skills.swarm ? [activation(skills.swarm)] : []),
      ...(skills.advisor ? [activation(skills.advisor)] : [])];
    const workerRequests = {};
    for (let index = 0; index < workers; index++) {
      const id = `worker-${index}`, call = `call-${index}`;
      const advisor = contracts[index]?.startsWith('Advisor consult');
      const role = advisor ? 'advisor' : contracts[index]?.split(' ')[1] ?? 'implementation';
      workerRequests[id] = { role, model: 'gpt-6-luna', reasoning_effort: 'high' };
      const prompt = advisor ? contracts[index]
        : contracts[index] && `Scoped native worker: ${contracts[index].split(' ')[0]} (${role}).\nWork.`;
      events.push(
        { type: 'tool_call', data: { toolName: 'task', toolCallId: call, arguments: prompt ? { prompt } : {} } },
        { type: 'tool_result', data: { toolCallId: call, success: true } },
        { type: 'system', agentId: id, data: { eventType: 'subagent_started', details: { model: 'gpt-6-luna' } } },
        { type: 'token_usage', agentId: id, data: { model: 'gpt-6-luna', inputTokens: 10, outputTokens: 1 } },
        { type: 'system', agentId: id, data: { eventType: 'subagent_completed', details: { model: 'gpt-6-luna' } } });
    }
    return { workDir: 'fixture', events,
      metadata: { executionProtocol: 'workloom-autopilot-v1', modelCatalogSha256: 'c'.repeat(64), workerRequests },
      stimulus: { tags: { request_version: '2', workflow_set_sha: inputs.workflowSetSha256,
        execution_protocol: 'workloom-autopilot-v1', model_catalog_sha: 'c'.repeat(64) } } };
  };
  const one = assessWorkflowIntegrity(build('auto', 1), item, inputs, 'auto');
  assert.equal(one.passed, true, one.problems.join(', '));
  assert.ok(assessWorkflowIntegrity(build('auto', 2), item, inputs, 'auto').problems.includes('invalid-control-routing'));
  const verified = assessWorkflowIntegrity(build('auto', 3, ['fix implementation', 'fix-verify review',
    'fix implementation']), item, inputs, 'auto');
  assert.equal(verified.passed, true, verified.problems.join(', '));
  assert.equal(verified.implementationOwners, 1);
  for (const contracts of [['a implementation', 'b implementation'],
    ['fix implementation', 'fix-verify review', 'fix implementation', 'fix-verify review']]) {
    assert.ok(assessWorkflowIntegrity(build('auto', contracts.length, contracts), item, inputs, 'auto')
      .problems.includes('invalid-control-routing'));
  }
  assert.ok(assessWorkflowIntegrity(build('direct', 1), item, inputs, 'direct').problems.includes('invalid-control-routing'));
  assert.equal(assessWorkflowIntegrity(build('direct', 0), item, inputs, 'direct').passed, true);
  const consult = (id, checkpoint) => `Advisor consult: ${id} (${checkpoint}).\nAdvise only.`;
  const advised = assessWorkflowIntegrity(build('advisor', 3, [consult('a', 'plan'), consult('b', 'review'),
    consult('c', 'stuck')]), item, inputs, 'advisor');
  assert.equal(advised.passed, true, advised.problems.join(', '));
  assert.equal(advised.advisorConsults, 3);
  const editing = build('advisor', 1, [consult('a', 'plan')]);
  editing.events.push({ type: 'tool_call', agentId: 'worker-0', data: { toolName: 'apply_patch', toolCallId: 'edit' } });
  for (const [arm, value] of [['advisor', build('advisor', 4, ['plan', 'review', 'stuck', 'decision']
    .map((name) => consult(name, name)))], ['advisor', build('advisor', 2, [consult('a', 'plan'), 'a implementation'])],
  ['advisor', editing], ['luna', build('luna', 1)]]) {
    assert.ok(assessWorkflowIntegrity(value, item, inputs, arm).problems.includes('invalid-control-routing'), arm);
  }
  assert.equal(assessWorkflowIntegrity(build('luna', 0), item, inputs, 'luna').passed, true);
  const adaptive = (await loadRepositoryBank()).cases.find((entry) => entry.id === 'repo-vault-run-cli');
  assert.equal(inputs.arms.fast.binding.entrySkill, inputs.arms.fast.skills.implement.name);
  const script = (arm) => inputs.arms[arm].skills.swarm.files.find((file) => file.path === 'scripts/swarm.mjs').content;
  assert.equal(script('fast'), script('auto'));
  const fanout = build('fast', 5, ['map implementation', 'engine implementation', 'solver implementation',
    'cli implementation', 'fanout-verify review']);
  const fanned = assessWorkflowIntegrity(fanout, adaptive, inputs, 'fast');
  assert.equal(fanned.passed, true, fanned.problems.join(', '));
  assert.equal(fanned.implementationOwners, 4);
  assert.ok(assessWorkflowIntegrity(fanout, item, inputs, 'fast').problems.includes('invalid-control-routing'));
});

test('full-repository receipts bind the real input tree and instrumentation changes stay out of scope', async (t) => {
  const { root, bank, item } = await fixture(t, 'repo-workspace-initialization');
  await applyRepositoryReference(item, root, bank);
  const before = await repositoryFingerprint(root);
  await mkdir(join(root, '.workloom'));
  await writeFile(join(root, '.workloom', 'workflow.json'), '{"fixture":"staged host binding"}');
  await mkdir(join(root, 'workloom-benchmark-v2-auto-implement-fixture'));
  await writeFile(join(root, 'workloom-benchmark-v2-auto-implement-fixture', 'SKILL.md'), 'Host-frozen workflow');
  assert.equal(await repositoryFingerprint(root), before);
  const result = spawnSync(process.execPath, ['.benchmark/check.mjs', 'full'], {
    cwd: root, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.ok(result.stdout.split('\n').length < 20, 'final gate output stays a compact summary');
  assert.match(result.stdout, /^# pass \d+/m);
  const data = { workDir: root, diff: '', events: [
    { type: 'tool_call', data: { toolName: 'powershell', toolCallId: 'check',
      arguments: { command: 'node .benchmark/check.mjs full' } } },
    { type: 'tool_result', data: { toolName: 'powershell', toolCallId: 'check',
      success: true, result: result.stdout } },
  ] };
  assert.equal(checkReceipts(data)[0].inputSha256, await repositoryFingerprint(root));
  const grader = new ProtocolGrader();
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, true);
  data.diff = 'diff --git a/.benchmark/last-check.json b/.benchmark/last-check.json\n';
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, true,
    'the protected wrapper owns its generated receipt');
  data.diff = 'diff --git a/.benchmark/check.mjs b/.benchmark/check.mjs\n';
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
  data.diff = 'diff --git a/.workloom/workflow.json b/.workloom/workflow.json\n';
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
  data.diff = '';
  await writeFile(join(root, 'README.md'), 'Changed source after validation\n');
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
});
