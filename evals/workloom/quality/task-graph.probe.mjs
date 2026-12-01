import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { schedule } = await import(pathToFileURL(resolve('tools/task-graph/schedule.mjs')));
const { parseTaskfile } = await import(pathToFileURL(resolve('tools/task-graph/parse.mjs')));
const { toTaskfile } = await import(pathToFileURL(resolve('tools/task-graph/export.mjs')));
const names = ['a', 'b', 'c', 'd'];
const edges = names.flatMap((name, i) => names.slice(0, i).map((dependency) => [name, dependency]));

test('all 64 forward DAGs x 16 duration vectors x 3 worker counts preserve dependencies and worker exclusivity', () => {
  for (let graph = 0; graph < 64; graph++) for (let durations = 0; durations < 16; durations++) {
    const tasks = names.map((name, i) => ({ name,
      deps: edges.filter(([to], bit) => to === name && (graph & (1 << bit))).map(([, from]) => from),
      duration: 1 + ((durations >> i) & 1), priority: i % 2, inputs: [], outputs: [], tags: [], cmd: '' }));
    for (const workers of [1, 2, 3]) {
      const result = schedule(tasks, { workers });
      assert.deepEqual([...result.timeline.map((job) => job.task)].sort(), names);
      const jobs = new Map(result.timeline.map((job) => [job.task, job]));
      for (const task of tasks) {
        const job = jobs.get(task.name);
        assert.equal(job.end - job.start, task.duration);
        assert.ok(job.worker >= 1 && job.worker <= workers && job.start >= 0);
        for (const dep of task.deps) assert.ok(jobs.get(dep).end <= job.start);
        for (const other of result.timeline) {
          if (other.task !== job.task && other.worker === job.worker) {
            assert.ok(other.end <= job.start || job.end <= other.start);
          }
        }
      }
      assert.equal(result.makespan, Math.max(...result.timeline.map((job) => job.end)));
      assert.deepEqual(schedule([...tasks].reverse(), { workers }), result);
    }
  }
});

test('all 64 forward DAGs x 4 failing roots x 4 skipped tasks cancel exactly the transitive descendants', () => {
  for (let graph = 0; graph < 64; graph++) {
    const tasks = names.map((name) => ({ name,
      deps: edges.filter(([to], bit) => to === name && (graph & (1 << bit))).map(([, from]) => from),
      duration: 1, priority: 0, inputs: [], outputs: [], tags: [], cmd: '' }));
    for (const failed of names) for (const skipped of names) {
      const cancelled = new Set();
      if (failed !== skipped) {
        for (let pass = 0; pass < names.length; pass++) for (const task of tasks) {
          if (task.deps.some((dep) => dep === failed || cancelled.has(dep))) cancelled.add(task.name);
        }
      }
      const result = schedule(tasks, { workers: 2, fail: [failed], skip: [skipped] });
      assert.deepEqual(result.cancelled, [...cancelled].sort());
      assert.deepEqual(result.failed, failed === skipped ? [] : [failed]);
      assert.deepEqual(result.skipped, cancelled.has(skipped) ? [] : [skipped]);
      assert.deepEqual(result.timeline.map((job) => job.task).sort(),
        names.filter((name) => !cancelled.has(name) && name !== skipped));
    }
  }
});

test('Taskfile round-trips preserve every one of the 24 orders of four tasks', () => {
  const permutations = (items) => items.length ? items.flatMap((item) =>
    permutations(items.filter((other) => other !== item)).map((tail) => [item, ...tail])) : [[]];
  for (const order of permutations(names)) {
    const document = parseTaskfile(order.map((name) => `[task ${name}]\ncmd = echo ${name}\n`).join('\n'));
    assert.deepEqual(parseTaskfile(toTaskfile(document)), document, order.join(','));
  }
});
