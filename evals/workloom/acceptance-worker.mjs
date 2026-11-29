import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm, readdir, lstat, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { home, loadBank, repoRoot } from './prepare.mjs';

const exec = promisify(execFile);
const controller = new AbortController();
process.on('SIGTERM', () => controller.abort());
process.on('SIGINT', () => controller.abort());
const [id, directory] = process.argv.slice(2);
const root = await realpath(resolve(directory ?? '.'));
const item = (await loadBank()).cases.find((entry) => entry.id === id);
if (!item) throw new Error('Unknown acceptance case');
const checks = [];
const check = async (name, fn) => {
  try { await fn(); checks.push({ name, passed: true }); } catch (error) {
    checks.push({ name, passed: false, error: String(error.message).slice(0, 500) });
  }
};
const module = async (name) => {
  const file = join(root, 'src', `${name}.mjs`);
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || !(await realpath(file)).startsWith(`${root}${sep}`)) {
    throw new Error('Source must be an ordinary workspace file');
  }
  return import(pathToFileURL(file));
};
const freeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const cli = (args) => spawnSync(process.execPath, ['cli.mjs', ...args],
  { cwd: root, encoding: 'utf8', timeout: 10000 });
const success = (result, expected) => {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), expected);
};
const failure = (result) => {
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.ok(JSON.parse(result.stderr).error);
};
const scratch = await mkdtemp(join(root, '.grade-input-'));
try {
  if (item.family === 'cli') {
    await check('defaults-and-valid-options', async () => {
      const { normalizeOptions } = await module('options');
      assert.deepEqual(normalizeOptions(), { concurrency: 2 });
      assert.deepEqual(normalizeOptions({ concurrency: 8 }), { concurrency: 8 });
      success(cli(['config']), { concurrency: 2 });
    });
    await check('invalid-options-and-real-cli-error', async () => {
      const { normalizeOptions } = await module('options');
      for (const value of [null, [], { concurrency: null }, { concurrency: 0 },
        { concurrency: 9 }, { concurrency: 1.5 }, { extra: 1 }]) {
        assert.throws(() => normalizeOptions(value));
      }
      failure(cli(['config', '{"concurrency":0}']));
    });
    if (item.size !== 'small') {
      await check('JSONL-schema-and-line-errors', async () => {
        const { parseRecords } = await module('records');
        assert.deepEqual(parseRecords('\r\n{"id":"constructor","value":2}\r\n'),
          [{ id: 'constructor', value: 2 }]);
        for (const text of ['{broken', '{"id":"a","value":"2"}',
          '{"id":"a","value":1,"extra":true}', 'null']) assert.throws(() => parseRecords(text));
      });
      await check('immutable-order-and-upserts', async () => {
        const { mergeRecords } = await module('merge');
        const left = freeze([{ id: 'b', value: 2 }, { id: 'a', value: 1 }]);
        const right = freeze([{ id: 'a', value: 3 }, { id: 'c', value: 4 }]);
        const result = mergeRecords(left, right);
        assert.deepEqual(result, [{ id: 'b', value: 2 }, { id: 'a', value: 3 }, { id: 'c', value: 4 }]);
        assert.notEqual(result[0], left[0]);
        assert.throws(() => mergeRecords([], [{ id: 'a', value: 1 }, { id: 'a', value: 2 }]));
        assert.throws(() => mergeRecords([{ id: 'a', value: Infinity }], []));
      });
      await check('real-preview-and-input-preservation', async () => {
        const file = join(scratch, 'input.jsonl');
        const content = '{"id":"a","value":1}\n';
        await writeFile(file, content);
        success(cli(['preview', file]), [{ id: 'a', value: 1 }]);
        assert.equal(await readFile(file, 'utf8'), content);
        await writeFile(file, '{bad');
        failure(cli(['preview', file]));
      });
    }
    if (item.size === 'large') {
      await check('atomic-store-and-stale-revision', async () => {
        const { commitStore } = await module('store');
        const path = join(scratch, 'store.json');
        assert.deepEqual(await commitStore(path, [{ id: 'a', value: 1 }], 0),
          { version: 1, revision: 1, records: [{ id: 'a', value: 1 }] });
        const bytes = await readFile(path, 'utf8');
        await assert.rejects(() => commitStore(path, [{ id: 'b', value: 2 }], 0));
        await assert.rejects(() => commitStore(path, [{ id: 'a', value: NaN }], 1));
        assert.equal(await readFile(path, 'utf8'), bytes);
        assert.deepEqual((await readdir(scratch)).filter((name) => /lock|tmp/.test(name)), []);
      });
      await check('exclusive-concurrent-writers', async () => {
        const { commitStore } = await module('store');
        const path = join(scratch, 'race.json');
        const results = await Promise.allSettled([
          commitStore(path, [{ id: 'a', value: 1 }], 0),
          commitStore(path, [{ id: 'b', value: 2 }], 0),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(JSON.parse(await readFile(path, 'utf8')).revision, 1);
      });
      await check('real-import-export-flow', async () => {
        const input = join(scratch, 'import.jsonl');
        const store = join(scratch, 'import-store.json');
        await writeFile(input, '{"id":"z","value":7}\n');
        success(cli(['import', input, store, '0']),
          { version: 1, revision: 1, records: [{ id: 'z', value: 7 }] });
        const output = cli(['export', store]);
        assert.equal(output.status, 0, output.stderr);
        assert.equal(output.stdout, '{"id":"z","value":7}\n');
        failure(cli(['import', input, store, '0']));
        const { exportRecords } = await module('output');
        assert.equal(exportRecords([]), '');
      });
    }
  } else if (item.family === 'web') {
    await check('status-and-escaping-contract', async () => {
      const { renderStatus } = await module('view');
      assert.match(renderStatus({ phase: 'loading', items: [] }), /Loading/);
      assert.match(renderStatus({ phase: 'ready', items: [] }), /No items/);
      assert.match(renderStatus({ phase: 'ready', items: [{}] }), /Ready/);
      const error = renderStatus({ phase: 'error', items: [], message: '<b>bad</b>' });
      assert.ok(error.includes('&lt;b&gt;bad&lt;/b&gt;'));
      assert.match(error, /role=["']alert["']/);
    });
    if (item.size !== 'small') {
      await check('immutable-filters-and-storage-recovery', async () => {
        const { filterItems } = await module('filters');
        const { loadPrefs, savePrefs } = await module('preferences');
        const values = freeze([{ id: 'a', title: 'Alpha', done: false },
          { id: 'b', title: 'ALPHA other', done: true }]);
        assert.deepEqual(filterItems(values, { query: 'alpha', status: 'open' }), [values[0]]);
        assert.throws(() => filterItems(values, { query: '', status: 'invalid' }));
        let text = '{bad';
        const storage = { getItem: () => text, setItem: (_key, value) => { text = value; } };
        assert.deepEqual(loadPrefs(storage), { query: '', status: 'all' });
        savePrefs(storage, { query: 'Alpha', status: 'done' });
        const before = text;
        assert.throws(() => savePrefs(storage, { query: '', status: 'wrong' }));
        assert.equal(text, before);
        assert.deepEqual(loadPrefs(storage), { query: 'Alpha', status: 'done' });
      });
    }
    if (item.size === 'large') {
      await check('latest-request-and-error-recovery', async () => {
        const { createController } = await module('controller');
        const requests = [];
        const states = [];
        const controller = createController({
          source: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
          storage: { getItem: () => null, setItem: () => {} },
          render: (state) => states.push(state),
        });
        const first = controller.reload();
        assert.equal(states.at(-1).phase, 'loading');
        const second = controller.reload();
        requests[1].resolve([{ id: 'new', title: 'New', done: false }]);
        await second;
        requests[0].resolve([{ id: 'old', title: 'Old', done: false }]);
        await first;
        assert.equal(controller.getState().items[0].id, 'new');
        const failed = controller.reload();
        requests[2].reject(new Error('failure'));
        await failed;
        assert.equal(controller.getState().phase, 'error');
        assert.equal(controller.getState().items[0].id, 'new');
        controller.toggle('new');
        assert.equal(controller.getState().items[0].done, true);
        assert.throws(() => controller.toggle('missing'));
        const snapshot = controller.getState();
        snapshot.items[0].title = 'changed';
        assert.equal(controller.getState().items[0].title, 'New');
      });
    }
    if (checks.every((entry) => entry.passed)) await check('real-Playwright-CLI-experience', async () => {
      const runner = fileURLToPath(import.meta.resolve('@playwright/test/cli'));
      await exec(process.execPath, [runner, 'test', 'browser.spec.mjs',
        '--config', join(home, 'playwright.config.mjs'), '--reporter=json'], {
        cwd: repoRoot, timeout: 60000, signal: controller.signal, maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, WORKLOOM_GRADE_WORKSPACE: root, WORKLOOM_GRADE_CASE: item.id },
      });
    });
    else checks.push({ name: 'real-Playwright-CLI-experience', passed: false, skipped: true,
      error: 'Browser prerequisites failed; no functional success claimed.' });
  } else if (item.family === 'workflow') {
    await check('unknown-delivery-is-not-replayable', async () => {
      const { canRetry } = await module('delivery');
      assert.equal(canRetry({ deliveryStatus: 'not_started' }), true);
      for (const status of ['unknown', 'running', 'completed', 'failed', 'cancelled']) {
        assert.equal(canRetry({ deliveryStatus: status }), false);
      }
      assert.throws(() => canRetry({ deliveryStatus: 'missing' }));
      success(cli(['delivery', 'unknown']), { canRetry: false });
    });
    if (item.size !== 'small') {
      await check('strict-graph-and-disconnected-cycle', async () => {
        const { validateGraph } = await module('graph');
        const input = freeze([{ id: 'child', deps: ['constructor'], resources: [] },
          { id: 'constructor', deps: [], resources: [] }]);
        assert.deepEqual(validateGraph(input), input);
        assert.notEqual(validateGraph(input)[0].deps, input[0].deps);
        for (const graph of [
          [{ id: 'a', deps: ['missing'], resources: [] }],
          [{ id: 'free', deps: [], resources: [] }, { id: 'a', deps: ['b'], resources: [] },
            { id: 'b', deps: ['a'], resources: [] }],
          [{ id: 'a', deps: [], resources: ['disk', 'disk'] }],
        ]) assert.throws(() => validateGraph(graph));
      });
      await check('both-budgets-resources-and-state-consistency', async () => {
        const { nextJobs } = await module('schedule');
        const graph = freeze([{ id: 'a', deps: [], resources: ['disk'] },
          { id: 'b', deps: [], resources: ['disk'] }, { id: 'c', deps: [], resources: [] }]);
        const budget = { concurrency: 2, maxStarts: 5 };
        assert.deepEqual(nextJobs(graph, [], budget),
          { ready: ['a', 'c'], active: 0, started: 0, remainingStarts: 5 });
        assert.deepEqual(nextJobs(graph, [{ jobId: 'a', status: 'reserved' }], budget),
          { ready: ['c'], active: 1, started: 1, remainingStarts: 4 });
        assert.deepEqual(nextJobs(graph, [{ jobId: 'a', status: 'failed' },
          { jobId: 'b', status: 'cancelled' }], { concurrency: 2, maxStarts: 2 }).ready, []);
        assert.throws(() => nextJobs(graph, [{ jobId: 'a', status: 'running' },
          { jobId: 'b', status: 'running' }], budget));
        const file = join(scratch, 'plan.json');
        await writeFile(file, JSON.stringify({ jobs: graph, receipts: [], budget }));
        success(cli(['plan', file]), { ready: ['a', 'c'], active: 0, started: 0, remainingStarts: 5 });
      });
    }
    if (item.size === 'large') {
      await check('idempotent-history-and-conflicting-ID', async () => {
        const { appendEvent } = await module('checkpoint');
        const entry = freeze({ id: 'one', kind: 'started', jobId: 'a' });
        const log = freeze([entry]);
        assert.deepEqual(appendEvent(log, entry), log);
        assert.notEqual(appendEvent(log, entry)[0], entry);
        assert.throws(() => appendEvent(log, { ...entry, kind: 'completed' }));
        const file = join(scratch, 'log.json');
        await writeFile(file, JSON.stringify(log));
        success(cli(['checkpoint', file, JSON.stringify(entry)]), log);
      });
      await check('real-Git-sync-noop-dirty-and-conflict', async () => {
        const { syncTarget } = await module('sync');
        const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
        const setup = async (name) => {
          const repo = await mkdtemp(join(scratch, name));
          git(repo, 'init', '-b', 'main');
          git(repo, 'config', 'user.name', 'Fixture');
          git(repo, 'config', 'user.email', 'fixture@localhost');
          await writeFile(join(repo, 'shared.txt'), 'base\n');
          git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
          git(repo, 'branch', 'target');
          git(repo, 'checkout', '-b', 'feature');
          return repo;
        };
        const repo = await setup('git-clean-');
        await writeFile(join(repo, 'feature.txt'), 'feature');
        git(repo, 'add', '.'); git(repo, 'commit', '-m', 'feature');
        git(repo, 'checkout', 'target');
        await writeFile(join(repo, 'target.txt'), 'target');
        git(repo, 'add', '.'); git(repo, 'commit', '-m', 'target');
        const target = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'checkout', 'feature');
        await writeFile(join(repo, 'local.txt'), 'outside edit');
        const before = git(repo, 'rev-parse', 'HEAD');
        assert.equal((await syncTarget(repo, target)).status, 'blocked');
        assert.equal(git(repo, 'rev-parse', 'HEAD'), before);
        assert.equal(await readFile(join(repo, 'local.txt'), 'utf8'), 'outside edit');
        await rm(join(repo, 'local.txt'));
        assert.equal((await syncTarget(repo, target)).status, 'synced');
        git(repo, 'merge-base', '--is-ancestor', target, 'HEAD');
        assert.equal((await syncTarget(repo, target)).status, 'unchanged');
        const conflict = await setup('git-conflict-');
        await writeFile(join(conflict, 'shared.txt'), 'feature\n');
        git(conflict, 'add', '.'); git(conflict, 'commit', '-m', 'feature');
        const original = git(conflict, 'rev-parse', 'HEAD');
        git(conflict, 'checkout', 'target');
        await writeFile(join(conflict, 'shared.txt'), 'target\n');
        git(conflict, 'add', '.'); git(conflict, 'commit', '-m', 'target');
        const conflicting = git(conflict, 'rev-parse', 'HEAD');
        git(conflict, 'checkout', 'feature');
        assert.equal((await syncTarget(conflict, conflicting)).status, 'conflict');
        assert.equal(git(conflict, 'rev-parse', 'HEAD'), original);
        assert.equal(git(conflict, 'rev-parse', 'MERGE_HEAD'), conflicting);
        assert.equal((await syncTarget(conflict, conflicting)).status, 'blocked');
      });
    }
  } else {
    await check('every-schema-boundary-and-immutable-input', async () => {
      for (const version of [1, 2]) {
        const body = freeze({ value: 7, history: [0] });
        let packet = freeze(version === 1 ? { version, payload: body } : { version, body });
        for (let n = 1; n <= item.stages; n++) {
          const { step } = await module(`stage${n}`);
          packet = step(packet);
          assert.equal(packet.version, 2);
          assert.equal(packet.body.value, 7 + n * (n + 1) / 2);
          assert.deepEqual(packet.body.history, [0, ...Array.from({ length: n }, (_, i) => i + 1)]);
        }
      }
    });
    await check('real-legacy-new-and-error-CLI', () => {
      for (const version of [1, 2]) {
        const body = { value: -3, history: [] };
        success(cli([JSON.stringify(version === 1 ? { version, payload: body } : { version, body })]),
          { version: 2, body: { value: -3 + item.stages * (item.stages + 1) / 2,
            history: Array.from({ length: item.stages }, (_, i) => i + 1) } });
      }
      failure(cli(['{"version":2,"body":null}']));
      failure(cli(['{"version":3,"body":{"value":0,"history":[]}}']));
    });
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
console.log(JSON.stringify({ case: id, passed: checks.length > 0 && checks.every((entry) => entry.passed),
  checks }));
