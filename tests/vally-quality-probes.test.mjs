import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyRepositoryReference, loadRepositoryBank, materializeRepository } from '../evals/workloom/repositories.mjs';
import { qualityProbe } from '../evals/workloom/campaign/quality.mjs';

test('bounded quality challenges pass references and reject CSV corruption and scheduler invariant violations', async (t) => {
  const bank = await loadRepositoryBank();
  const fixtures = new Map();
  for (const [id, file, mutations] of [
    ['repo-sheet-calc', 'io.mjs', [
      (source) => source.replace('export function exportCsv(', 'function originalExportCsv(') +
        '\nexport const exportCsv = (...args) => originalExportCsv(...args).replace(/""/g, \'"\');\n',
      (source) => source.replace("if (!field.quoted && field.text === '') return;", "if (field.text === '') return;"),
      (source) => source.replace('!bareSafe(value)', "value === '' || literal(value) !== value"),
      (source) => source.replace('if (!content) {', 'if (!content && !Object.hasOwn(firstLine, address)) {'),
    ]],
    ['repo-sheet-calc', 'evaluate.mjs', [
      (source) => source.replace("typeof value === 'string' ? 1 : 2", "typeof value === 'string' ? 1 : 0"),
      (source) => source.replace('compareAddresses, FormulaError', 'rangeCells, compareAddresses, FormulaError')
        .replace('return lookup.range(node.from, node.to);',
          'return rangeCells(node.from, node.to).map((address) => lookup.value(address));'),
    ]],
    ['repo-sheet-calc', 'functions.mjs', [
      (source) => source.replace('whenFalse === undefined ? false', 'whenFalse == null ? false'),
    ]],
    ['repo-task-graph', 'schedule.mjs', [
      (source) => source.replace('end: time + duration(name)', 'end: time + 1'),
      (source) => source.replace('deps.get(name).every((dep) => finished.has(dep))', 'true'),
    ]],
    ['repo-task-graph', 'export.mjs', [
      (source) => source.replace('for (const task of tasks)', 'for (const task of [...tasks].sort((a, b) => a.name.localeCompare(b.name)))'),
      (source) => source.replace('.padEnd(workerWidth)', '.padEnd(String(result.workers).length + 1)'),
    ]],
    ['repo-task-graph', 'parse.mjs', [
      (source) => source.replace('export function tokenize(', 'function tokenize('),
    ]],
  ]) {
    if (!fixtures.has(id)) {
      const root = await mkdtemp(join(tmpdir(), 'workloom-probes-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const item = bank.cases.find((entry) => entry.id === id);
      await materializeRepository(item, root, bank);
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const run = () => spawnSync(process.execPath, ['--test', qualityProbe(id)],
        { cwd: root, encoding: 'utf8', timeout: 60000, env });
      assert.notEqual(run().status, 0, `${id}: unchanged starter must fail`);
      await applyRepositoryReference(item, root, bank);
      const reference = run();
      assert.equal(reference.status, 0, reference.stdout + reference.stderr);
      fixtures.set(id, { root, run });
    }
    const { root, run } = fixtures.get(id);
    const target = join(root, 'tools', id.slice('repo-'.length), file);
    const source = await readFile(target, 'utf8');
    for (const mutate of mutations) {
      const broken = mutate(source);
      assert.notEqual(broken, source, 'mutation must change the reference');
      await writeFile(target, broken);
      const result = run();
      assert.notEqual(result.status, 0, `${id}: mutation escaped\n${result.stdout}`);
      assert.match(result.stdout + result.stderr, /AssertionError|SheetError/,
        'a behavioral failure, not a syntax or module-loading error, must kill the mutation');
    }
    await writeFile(target, source);
  }
});
