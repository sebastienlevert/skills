import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generated } from '../evals/workloom/prepare.mjs';
import { applyRepositoryReference, gradeRepository, loadRepositoryBank, materializeRepository }
  from '../evals/workloom/repositories.mjs';
import { qualityContract, QUALITY_GUIDANCE } from '../evals/workloom/quality/contracts.mjs';

test('all arms receive the same boundary contract and trusted grading ignores a weakened public copy', async (t) => {
  const parent = join(generated, 'test-fixtures');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'boundary-contract-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bank = await loadRepositoryBank();
  const item = bank.cases.find((entry) => entry.id === 'repo-sheet-calc');
  await materializeRepository(item, root, bank);
  const contract = qualityContract(item.id);
  const provided = join(root, '.benchmark', 'acceptance', 'tests', contract.testName);
  assert.equal(await readFile(provided, 'utf8'), await readFile(contract.probe, 'utf8'));
  assert.ok((await readFile(join(root, 'REQUEST.md'), 'utf8')).includes(QUALITY_GUIDANCE));
  const instructions = await readFile(join(root, 'AGENTS.md'), 'utf8');
  assert.match(instructions, /Shared quality boundary contract is mandatory/);
  assert.match(instructions, /outer controller owns planning,[\s\S]*production publication/);
  assert.match(instructions, /keep coupled work direct unless explicitly delegated/);
  const task = JSON.parse(await readFile(join(root, '.benchmark', 'task.json'), 'utf8'));
  assert.ok(task.acceptanceTests.includes(`tests/${contract.testName}`));
  await applyRepositoryReference(item, root, bank);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const publicRun = () => spawnSync(process.execPath, ['.benchmark/acceptance.mjs', `tests/${contract.testName}`],
    { cwd: root, encoding: 'utf8', env, timeout: 60000 });
  const result = publicRun();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  await writeFile(provided, "import test from 'node:test'; test('weakened copy',()=>{});\n");
  const product = join(root, 'tools', 'sheet-calc', 'evaluate.mjs');
  const source = await readFile(product, 'utf8');
  await writeFile(product, source.replace("typeof value === 'string' ? 1 : 2", "typeof value === 'string' ? 1 : 0"));
  assert.equal(publicRun().status, 0, 'the deliberately weakened public copy is not trusted');
  const trusted = await gradeRepository(item, root, bank);
  assert.equal(trusted.passed, false);
  assert.ok(trusted.tests.includes(`tests/${contract.testName}`));
  assert.ok(trusted.counts.failed > 0);
});
