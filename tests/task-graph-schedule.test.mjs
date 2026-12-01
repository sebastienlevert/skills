import assert from 'node:assert/strict';
import test from 'node:test';
import { criticalPath, ranks, schedule } from '../tools/task-graph/schedule.mjs';

const task = (name, duration, deps = [], extra = {}) => ({ name, deps, inputs: [], outputs: [], cmd: '', duration,
  priority: 0, tags: [], ...extra });
const job = (name, worker, start, end) => ({ task: name, worker, start, end });
const diamond = [task('a', 3), task('b', 2, ['a']), task('c', 4, ['a']), task('d', 1, ['b', 'c'])];
// Ranks: d = 1, b = 2 + 1 = 3, c = 4 + 1 = 5, a = 3 + max(3, 5) = 8.
const monorepo = [
  task('core', 4), task('util', 2), task('api', 3, ['core', 'util']), task('ui', 5, ['core'], { priority: 1 }),
  task('cli', 2, ['api']), task('e2e', 6, ['api', 'ui']), task('docs', 1, ['util']), task('bundle', 2, ['ui', 'cli']),
  task('release', 1, ['bundle', 'e2e', 'docs']),
];
// Ranks: release 1, bundle 3, e2e 7, docs 2, cli 2+3 = 5, ui 5+7 = 12, api 3+7 = 10, util 2+10 = 12, core 4+12 = 16.

test('ranks are the longest duration chain from each task to the end of the graph', () => {
  assert.deepEqual(ranks(diamond), { a: 8, b: 3, c: 5, d: 1 });
  assert.deepEqual(ranks(monorepo), { api: 10, bundle: 3, cli: 5, core: 16, docs: 2, e2e: 7, release: 1, ui: 12,
    util: 12 });
});

test('a diamond on two workers starts the higher-ranked branch first', () => {
  // t0: a on w1 (0-3). t3: c (rank 5) takes w1, b (rank 3) takes w2. t5: d waits for c. t7: d on w1 (7-8).
  assert.deepEqual(schedule(diamond, { workers: 2 }), { workers: 2, skipped: [], failed: [], cancelled: [],
    makespan: 8, timeline: [job('a', 1, 0, 3), job('c', 1, 3, 7), job('b', 2, 3, 5), job('d', 1, 7, 8)] });
});

test('one worker (the default) runs everything back to back in pick order', () => {
  const expected = { workers: 1, skipped: [], failed: [], cancelled: [], makespan: 10,
    timeline: [job('a', 1, 0, 3), job('c', 1, 3, 7), job('b', 1, 7, 9), job('d', 1, 9, 10)] };
  assert.deepEqual(schedule(diamond, { workers: 1 }), expected);
  assert.deepEqual(schedule(diamond), expected);
});

test('contention picks priority, then rank, then name, on the lowest free worker', () => {
  // Ranks: x = y = z = 2, w = 1, but w has priority 1. t0: w -> w1 (0-1), x -> w2 (0-2).
  // t1: w1 frees; y (name beats z) -> w1 (1-3). t2: w2 frees; z -> w2 (2-4).
  const independent = [task('z', 2), task('y', 2), task('x', 2), task('w', 1, [], { priority: 1 })];
  assert.deepEqual(schedule(independent, { workers: 2 }).timeline,
    [job('w', 1, 0, 1), job('x', 2, 0, 2), job('y', 1, 1, 3), job('z', 2, 2, 4)]);
  // Ranks: long 3, short 1 + 4 = 5, tail 4. t0: short (5) before long (3); t1: tail (4) before long (3).
  const chain = [task('long', 3), task('short', 1), task('tail', 4, ['short'])];
  assert.deepEqual(schedule(chain).timeline, [job('short', 1, 0, 1), job('tail', 1, 1, 5), job('long', 1, 5, 8)]);
  // Priority 1 on long overrides rank: t0 long (0-3), t3 short (3-4), t4 tail (4-8).
  chain[0] = task('long', 3, [], { priority: 1 });
  assert.deepEqual(schedule(chain).timeline, [job('long', 1, 0, 3), job('short', 1, 3, 4), job('tail', 1, 4, 8)]);
});

test('a wider graph on two workers and on one worker', () => {
  // t0: core (16) w1 0-4, util (12) w2 0-2. t2: docs w2 2-3. t4: ui (priority 1) w1 4-9, api w2 4-7.
  // t7: cli w2 7-9. t9: e2e (7) w1 9-15, bundle (3) w2 9-11. t15: release w1 15-16.
  assert.deepEqual(schedule(monorepo, { workers: 2 }), { workers: 2, skipped: [], failed: [], cancelled: [],
    makespan: 16, timeline: [
    job('core', 1, 0, 4), job('util', 2, 0, 2), job('docs', 2, 2, 3), job('ui', 1, 4, 9), job('api', 2, 4, 7),
    job('cli', 2, 7, 9), job('e2e', 1, 9, 15), job('bundle', 2, 9, 11), job('release', 1, 15, 16),
  ] });
  // A third worker never has a ready task to run, so nothing changes but the worker count.
  assert.equal(schedule(monorepo, { workers: 3 }).makespan, 16);
  // One worker: core; ui (priority) over util; util; api (10) over docs (2); e2e (7) over cli (5) and docs;
  // cli; bundle (3) over docs (2); docs; release. The makespan is the sum of durations, 26.
  assert.deepEqual(schedule(monorepo).timeline.map((entry) => `${entry.task}@${entry.start}`),
    ['core@0', 'ui@4', 'util@9', 'api@11', 'e2e@14', 'cli@20', 'bundle@22', 'docs@24', 'release@25']);
  assert.equal(schedule(monorepo).makespan, 26);
});

test('skipped tasks finish without a worker as soon as their dependencies have finished', () => {
  // gen and docs finish at 0; build (rank 3 + 2) starts at 0 on w1; test follows at 3.
  const chain = [task('gen', 2), task('build', 3, ['gen']), task('test', 2, ['build']), task('docs', 1)];
  assert.deepEqual(schedule(chain, { workers: 2, skip: ['gen', 'docs'] }), { workers: 2, skipped: ['docs', 'gen'],
    failed: [], cancelled: [], makespan: 5, timeline: [job('build', 1, 0, 3), job('test', 1, 3, 5)] });
  // A skipped task after a running one finishes when it does, releasing t at 2.
  const middle = [task('a', 2), task('s', 4, ['a']), task('t', 1, ['s'])];
  assert.deepEqual(ranks(middle, { skip: ['s'] }), { a: 3, s: 1, t: 1 });
  assert.deepEqual(schedule(middle, { skip: ['s'] }).timeline, [job('a', 1, 0, 2), job('t', 1, 2, 3)]);
  assert.deepEqual(schedule(middle, { skip: ['a', 's', 't'] }), { workers: 1, skipped: ['a', 's', 't'], failed: [],
    cancelled: [], makespan: 0, timeline: [] });
});

test('failed tasks hold their worker for their duration and cancel everything downstream', () => {
  // t0: a w1 0-3. t3: c w1 3-7, b w2 3-5. t5: b fails, so d is cancelled. c still ends at 7.
  assert.deepEqual(schedule(diamond, { workers: 2, fail: ['b'] }), { workers: 2, skipped: [], failed: ['b'],
    cancelled: ['d'], makespan: 7, timeline: [job('a', 1, 0, 3), job('c', 1, 3, 7), job('b', 2, 3, 5)] });
  assert.deepEqual(schedule(diamond, { fail: ['a', 'd'] }), { workers: 1, skipped: [], failed: ['a'],
    cancelled: ['b', 'c', 'd'], makespan: 3, timeline: [job('a', 1, 0, 3)] });
  // util fails at 2: api and docs, then cli, e2e, bundle and release are cancelled; ui still runs after core.
  assert.deepEqual(schedule(monorepo, { workers: 2, fail: ['util'] }), { workers: 2, skipped: [], failed: ['util'],
    cancelled: ['api', 'bundle', 'cli', 'docs', 'e2e', 'release'], makespan: 9,
    timeline: [job('core', 1, 0, 4), job('util', 2, 0, 2), job('ui', 1, 4, 9)] });
  // Skipping wins over failing; a skipped task below a failure is cancelled instead of skipped.
  assert.deepEqual(schedule(diamond, { workers: 2, skip: ['a'], fail: ['a'] }), { workers: 2, skipped: ['a'],
    failed: [], cancelled: [], makespan: 5, timeline: [job('c', 1, 0, 4), job('b', 2, 0, 2), job('d', 1, 4, 5)] });
  const middle = [task('a', 2), task('s', 4, ['a']), task('t', 1, ['s'])];
  assert.deepEqual(schedule(middle, { skip: ['s'], fail: ['a'] }), { workers: 1, skipped: [], failed: ['a'],
    cancelled: ['s', 't'], makespan: 2, timeline: [job('a', 1, 0, 2)] });
});

test('worker counts must be positive integers', () => {
  for (const workers of [0, -1, 1.5, '2']) {
    assert.throws(() => schedule(diamond, { workers }), { name: 'RangeError',
      message: 'workers must be a positive integer' });
  }
});

test('the critical path follows the latest-finishing dependency, ties to the smallest name', () => {
  // Finish: a 3, b 5, c 7, d 1 + 7 = 8.
  assert.deepEqual(criticalPath(diamond), { tasks: ['a', 'c', 'd'], length: 8 });
  // b and c both finish at 3, so d walks back through b.
  assert.deepEqual(criticalPath([task('a', 1), task('b', 2, ['a']), task('c', 2, ['a']), task('d', 1, ['c', 'b'])]),
    { tasks: ['a', 'b', 'd'], length: 4 });
  assert.deepEqual(criticalPath([task('y', 2), task('x', 2)]), { tasks: ['x'], length: 2 });
  // Finish: core 4, util 2, api 7, ui 9, cli 9, e2e 15, docs 3, bundle 11 (via cli), release 16 (via e2e).
  assert.deepEqual(criticalPath(monorepo), { tasks: ['core', 'ui', 'e2e', 'release'], length: 16 });
  // Skipped tasks count as zero and are left out: a 0, b 2, c 4, d 5.
  assert.deepEqual(criticalPath(diamond, { skip: ['a'] }), { tasks: ['c', 'd'], length: 5 });
});
