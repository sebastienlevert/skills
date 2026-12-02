// DOT, JSON plan, Gantt chart and canonical Taskfile exports with fixed, documented layouts.
import { TASK_KEYS } from './parse.mjs';
import { byName, dependentsOf, stages, topoOrder } from './graph.mjs';

export function toDot(tasks, { critical = [] } = {}) {
  const byTask = new Map(tasks.map((task) => [task.name, task]));
  const names = [...byTask.keys()].sort(byName);
  const onPath = new Set(critical);
  const pathEdges = new Set(critical.slice(1).map((name, position) => `${critical[position]}\0${name}`));
  const lines = ['digraph tasks {', '  rankdir=LR;', '  node [shape=box];'];
  for (const name of names) {
    const color = onPath.has(name) ? ', color=red' : '';
    lines.push(`  "${name}" [label="${name} (${byTask.get(name).duration})"${color}];`);
  }
  for (const name of names) {
    for (const dep of [...new Set(byTask.get(name).deps)].sort(byName)) {
      lines.push(`  "${dep}" -> "${name}"${pathEdges.has(`${dep}\0${name}`) ? ' [color=red]' : ''};`);
    }
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

export function toPlan(tasks) {
  const byTask = new Map(tasks.map((task) => [task.name, task]));
  const order = topoOrder(tasks);
  return {
    version: 1,
    order,
    stages: stages(tasks),
    tasks: order.map((name) => {
      const task = byTask.get(name);
      return {
        name,
        deps: [...task.deps],
        dependents: dependentsOf(tasks, name),
        duration: task.duration,
        priority: task.priority,
        tags: [...task.tags],
        cmd: task.cmd,
        inputs: [...task.inputs],
        outputs: [...task.outputs],
      };
    }),
  };
}

export const toJson = (tasks) => `${JSON.stringify(toPlan(tasks), null, 2)}\n`;

// One row per timeline entry: padded name, padded worker, then one character per time unit.
export function toGantt(result) {
  const failed = new Set(result.failed ?? []);
  const nameWidth = Math.max(0, ...result.timeline.map((job) => job.task.length));
  const workerWidth = Math.max(0, ...result.timeline.map((job) => `w${job.worker}`.length));
  return result.timeline.map((job) => {
    const mark = failed.has(job.task) ? 'x' : '#';
    const bar = '.'.repeat(job.start) + mark.repeat(job.end - job.start) + '.'.repeat(result.makespan - job.end);
    return `${job.task.padEnd(nameWidth)} ${`w${job.worker}`.padEnd(workerWidth)} |${bar}|\n`;
  }).join('');
}

const DEFAULTS = { cmd: '', duration: 1, priority: 0 };
const escapeValue = (value) => String(typeof value === 'number' && Number.isInteger(value)
  ? BigInt(value) : value).replace(/\$/g, () => '$$');
const entry = (key, value) => (value === '' ? `${key} =` : `${key} = ${value}`);

// Canonical Taskfile: sorted [vars], tasks in order, non-default keys in TASK_KEYS order, '$' written as '$$'.
export function toTaskfile({ vars = {}, tasks }) {
  const sections = [];
  const names = Object.keys(vars).sort(byName);
  const empty = names.find((name) => vars[name] === '');
  const serialize = (value) => {
    let escaped = escapeValue(value);
    if (empty !== undefined) {
      // An existing empty variable anchors padding without adding document state.
      const anchor = '${' + empty + '}';
      const text = String(value);
      escaped = `${text !== text.trimStart() ? anchor : ''}${escaped}${text !== text.trimEnd() ? anchor : ''}`;
    }
    return escaped;
  };
  if (names.length) sections.push(['[vars]', ...names.map((name) => entry(name, serialize(vars[name])))]);
  for (const task of tasks) {
    const lines = [`[task ${task.name}]`];
    for (const key of TASK_KEYS) {
      const value = task[key];
      if (Array.isArray(value) ? !value.length : value === DEFAULTS[key]) continue;
      lines.push(entry(key, serialize(Array.isArray(value) ? value.join(', ') : value)));
    }
    sections.push(lines);
  }
  return `${sections.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
