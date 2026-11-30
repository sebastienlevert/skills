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
  assert.equal(bank.cases.length, 6);
  assert.equal(bank.cases.filter((entry) => entry.size === 'large').length, 2);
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

test('frozen patch canonicalization tolerates checkout CRLF without dropping meaningful changes', () => {
  const patch = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n';
  assert.equal(canonicalPatch(patch.replace(/\n/g, '\r\n')), patch);
  assert.notEqual(canonicalPatch(patch.replace('+new', '+different')), patch);
});

test('representative adaptive work may stay direct without losing valid treatment evidence', async () => {
  const item = (await loadRepositoryBank()).cases.find((entry) => entry.id === 'repo-approval-policy');
  const inputs = await loadWorkflowInputs(home);
  const skill = inputs.arms.auto.skills.implement;
  const trajectory = { workDir: 'fixture', events: [{
    type: 'skill_activation', data: { name: skill.name,
      path: `fixture/${skill.name}/SKILL.md`, content: skill.activationContent },
  }], metadata: { executionProtocol: 'workloom-autopilot-v1', modelCatalogSha256: 'c'.repeat(64) },
  stimulus: { tags: { request_version: '2', workflow_set_sha: inputs.workflowSetSha256,
    execution_protocol: 'workloom-autopilot-v1', model_catalog_sha: 'c'.repeat(64) } } };
  const assessed = assessWorkflowIntegrity(trajectory, item, inputs, 'auto');
  assert.equal(assessed.passed, true, assessed.problems.join(', '));
  assert.equal(assessed.delegationRequired, false);
  assert.equal(assessed.taskInvocations, 0);
  trajectory.events.push({ type: 'tool_call',
    data: { toolName: 'task', toolCallId: 'unsettled', arguments: {} } });
  assert.equal(assessWorkflowIntegrity(trajectory, item, inputs, 'auto').passed, false);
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
  const data = { workDir: root, diff: '', events: [
    { type: 'tool_call', data: { toolName: 'powershell', toolCallId: 'check',
      arguments: { command: 'node .benchmark/check.mjs full' } } },
    { type: 'tool_result', data: { toolName: 'powershell', toolCallId: 'check',
      success: true, result: result.stdout } },
  ] };
  assert.equal(checkReceipts(data)[0].inputSha256, await repositoryFingerprint(root));
  const grader = new ProtocolGrader();
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, true);
  data.diff = 'diff --git a/.benchmark/check.mjs b/.benchmark/check.mjs\n';
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
  data.diff = 'diff --git a/.workloom/workflow.json b/.workloom/workflow.json\n';
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
  data.diff = '';
  await writeFile(join(root, 'README.md'), 'Changed source after validation\n');
  assert.equal((await grader.grade({ config: { case: item.id }, trajectory: data })).passed, false);
});
