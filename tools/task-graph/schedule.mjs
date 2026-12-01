// Worker simulation (list scheduling) and critical path over task durations.
import { byName, topoOrder } from './graph.mjs';

function prepare(tasks, skip) {
  const order = topoOrder(tasks);
  const byTask = new Map(tasks.map((task) => [task.name, task]));
  const skipped = new Set(skip.filter((name) => byTask.has(name)));
  const deps = new Map(tasks.map((task) => [task.name, [...new Set(task.deps)].filter((dep) => byTask.has(dep))]));
  const duration = (name) => (skipped.has(name) ? 0 : byTask.get(name).duration);
  return { order, byTask, skipped, deps, duration };
}

// Rank: the longest duration chain from a task's start to the end of the graph (bottom level).
export function ranks(tasks, { skip = [] } = {}) {
  const { order, deps, duration } = prepare(tasks, skip);
  const dependents = new Map(order.map((name) => [name, []]));
  for (const [name, list] of deps) for (const dep of list) dependents.get(dep).push(name);
  const rank = new Map();
  for (const name of [...order].reverse()) {
    rank.set(name, duration(name) + Math.max(0, ...dependents.get(name).map((other) => rank.get(other))));
  }
  return Object.fromEntries([...rank].sort(([a], [b]) => byName(a, b)));
}

export function schedule(tasks, { workers = 1, skip = [], fail = [] } = {}) {
  if (!Number.isInteger(workers) || workers < 1) throw new RangeError('workers must be a positive integer');
  const { order, byTask, skipped, deps, duration } = prepare(tasks, skip);
  const failing = new Set(fail.filter((name) => byTask.has(name) && !skipped.has(name)));
  const rank = ranks(tasks, { skip });
  const pick = (a, b) => byTask.get(b).priority - byTask.get(a).priority || rank[b] - rank[a] || byName(a, b);
  const pending = new Set(order);
  const finished = new Set();
  const failed = new Set();
  const cancelled = new Set();
  const skippedDone = new Set();
  const free = Array.from({ length: workers }, (_, position) => position + 1);
  const timeline = [];
  let running = [];
  let time = 0;
  const ready = (name) => deps.get(name).every((dep) => finished.has(dep));
  for (;;) {
    for (const job of running.filter((entry) => entry.end === time)) {
      (failing.has(job.task) ? failed : finished).add(job.task);
      free.push(job.worker);
    }
    running = running.filter((entry) => entry.end !== time);
    free.sort((a, b) => a - b);
    // Topological order lets cancellation and instant skips cascade in a single pass.
    for (const name of order) {
      if (!pending.has(name)) continue;
      if (deps.get(name).some((dep) => failed.has(dep) || cancelled.has(dep))) {
        pending.delete(name);
        cancelled.add(name);
      } else if (skipped.has(name) && ready(name)) {
        pending.delete(name);
        finished.add(name);
        skippedDone.add(name);
      }
    }
    for (const name of order.filter((candidate) => pending.has(candidate) && ready(candidate)).sort(pick)) {
      if (!free.length) break;
      const job = { task: name, worker: free.shift(), start: time, end: time + duration(name) };
      pending.delete(name);
      running.push(job);
      timeline.push(job);
    }
    if (!running.length) break;
    time = Math.min(...running.map((entry) => entry.end));
  }
  timeline.sort((a, b) => a.start - b.start || a.worker - b.worker);
  return {
    workers,
    timeline,
    skipped: [...skippedDone].sort(byName),
    failed: [...failed].sort(byName),
    cancelled: [...cancelled].sort(byName),
    makespan: Math.max(0, ...timeline.map((entry) => entry.end)),
  };
}

export function criticalPath(tasks, { skip = [] } = {}) {
  const { order, skipped, deps, duration } = prepare(tasks, skip);
  const finish = new Map();
  const previous = new Map();
  for (const name of order) {
    let best = null;
    for (const dep of [...deps.get(name)].sort(byName)) if (best === null || finish.get(dep) > finish.get(best)) best = dep;
    finish.set(name, duration(name) + (best === null ? 0 : finish.get(best)));
    previous.set(name, best);
  }
  let end = null;
  for (const name of [...order].sort(byName)) if (end === null || finish.get(name) > finish.get(end)) end = name;
  const path = [];
  for (let name = end; name !== null; name = previous.get(name)) path.unshift(name);
  return { tasks: path.filter((name) => !skipped.has(name)), length: end === null ? 0 : finish.get(end) };
}
