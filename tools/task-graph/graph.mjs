// Dependency graph checks, canonical cycles, deterministic ordering and target selection.
export const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Ready-task order shared by topological ordering: priority descending, then name ascending.
export const compareTasks = (a, b) => b.priority - a.priority || byName(a.name, b.name);

const index = (tasks) => new Map(tasks.map((task) => [task.name, task]));
const knownDeps = (task, tasks) => [...new Set(task.deps)].filter((dep) => tasks.has(dep));

export function validateGraph(tasks) {
  const names = new Set(tasks.map((task) => task.name));
  const errors = [];
  for (const task of tasks) {
    const seen = new Set();
    const repeated = new Set();
    for (const dep of task.deps) {
      if (seen.has(dep)) {
        if (!repeated.has(dep)) errors.push(`task '${task.name}' lists dependency '${dep}' more than once`);
        repeated.add(dep);
        continue;
      }
      seen.add(dep);
      if (dep === task.name) errors.push(`task '${task.name}' depends on itself`);
      else if (!names.has(dep)) errors.push(`task '${task.name}' depends on unknown task '${dep}'`);
    }
  }
  return errors;
}

// Rotates a cycle so it starts at its smallest name and closes on itself.
function canonicalCycle(cycle) {
  const smallest = cycle.reduce((best, name, position) => (name < cycle[best] ? position : best), 0);
  const rotated = [...cycle.slice(smallest), ...cycle.slice(0, smallest)];
  return [...rotated, rotated[0]];
}

export function findCycle(tasks) {
  const byTask = index(tasks);
  const state = new Map();
  const path = [];
  const visit = (name) => {
    state.set(name, 'open');
    path.push(name);
    for (const dep of knownDeps(byTask.get(name), byTask).sort(byName)) {
      if (state.get(dep) === 'open') return canonicalCycle(path.slice(path.indexOf(dep)));
      if (!state.has(dep)) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    path.pop();
    state.set(name, 'done');
    return null;
  };
  for (const name of [...byTask.keys()].sort(byName)) {
    if (state.has(name)) continue;
    const found = visit(name);
    if (found) return found;
  }
  return null;
}

export function topoOrder(tasks) {
  const byTask = index(tasks);
  const waiting = new Map(tasks.map((task) => [task.name, new Set(knownDeps(task, byTask))]));
  const order = [];
  while (waiting.size) {
    const ready = [...waiting].filter(([, deps]) => deps.size === 0).map(([name]) => byTask.get(name));
    if (!ready.length) throw new Error(`dependency cycle ${findCycle(tasks).join(' -> ')}`);
    const next = ready.sort(compareTasks)[0].name;
    order.push(next);
    waiting.delete(next);
    for (const deps of waiting.values()) deps.delete(next);
  }
  return order;
}

export function selectTargets(tasks, targets = []) {
  if (!targets.length) return [...tasks];
  const byTask = index(tasks);
  const chosen = new Set();
  const add = (name) => {
    if (chosen.has(name)) return;
    chosen.add(name);
    for (const dep of knownDeps(byTask.get(name), byTask)) add(dep);
  };
  for (const target of targets) {
    if (target.startsWith('@')) {
      const tag = target.slice(1);
      const tagged = tasks.filter((task) => task.tags.includes(tag));
      if (!tagged.length) throw new Error(`no task has tag '${tag}'`);
      for (const task of tagged) add(task.name);
    } else if (byTask.has(target)) add(target);
    else throw new Error(`unknown task '${target}'`);
  }
  return tasks.filter((task) => chosen.has(task.name));
}

export function dependentsOf(tasks, name) {
  return tasks.filter((task) => task.deps.includes(name)).map((task) => task.name).sort(byName);
}

export function upstreamOf(tasks, name) {
  return selectTargets(tasks, [name]).map((task) => task.name).filter((other) => other !== name).sort(byName);
}

// Stage of a task: 0 without dependencies, otherwise one more than its deepest dependency.
export function stages(tasks) {
  const byTask = index(tasks);
  const level = new Map();
  for (const name of topoOrder(tasks)) {
    const deps = knownDeps(byTask.get(name), byTask);
    level.set(name, deps.length ? 1 + Math.max(...deps.map((dep) => level.get(dep))) : 0);
  }
  const groups = [];
  for (const [name, stage] of level) (groups[stage] ??= []).push(name);
  return groups.map((group) => group.sort(byName));
}

export function summarize(tasks) {
  const groups = stages(tasks);
  return {
    tasks: tasks.length,
    edges: tasks.reduce((total, task) => total + task.deps.length, 0),
    roots: tasks.filter((task) => !task.deps.length).length,
    leaves: tasks.filter((task) => !tasks.some((other) => other.deps.includes(task.name))).length,
    stages: groups.length,
    width: Math.max(0, ...groups.map((group) => group.length)),
  };
}
