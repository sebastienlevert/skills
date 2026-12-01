#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { TaskfileError, VAR_NAME, parseTaskfile } from './parse.mjs';
import { dependentsOf, findCycle, selectTargets, summarize, topoOrder, upstreamOf, validateGraph }
  from './graph.mjs';
import { affected, classify, formatStatus, matchFiles, parseCache, parseManifest, rootCauses } from './stale.mjs';
import { criticalPath, schedule } from './schedule.mjs';
import { toDot, toGantt, toJson, toTaskfile } from './export.mjs';

const EXIT = { ok: 0, usage: 1, invalid: 2, cycle: 3, stale: 4 };
const USAGE = 'usage: task-graph <command> <taskfile> [targets...] [options]; commands: validate, order, schedule, ' +
  'critical-path, stale, graph, explain, fmt, affected';
const STATE_FILES = { manifest: { type: 'string' }, cache: { type: 'string' } };
const COMMANDS = {
  validate: { min: 1, max: 1 },
  order: { min: 1 },
  schedule: { min: 1, options: { workers: { type: 'string' }, gantt: { type: 'boolean' }, fail: { type: 'string' },
    ...STATE_FILES } },
  'critical-path': { min: 1 },
  stale: { min: 1, options: STATE_FILES, required: ['manifest', 'cache'] },
  graph: { min: 1, options: { format: { type: 'string' } } },
  explain: { min: 2, max: 2, options: STATE_FILES },
  fmt: { min: 1, max: 1 },
  affected: { min: 1, options: { changed: { type: 'string' } }, required: ['changed'] },
};

class CliError extends Error {
  constructor(messages, code) {
    super(messages.join('\n'));
    this.messages = messages;
    this.code = code;
  }
}

const fail = (message, code = EXIT.usage) => {
  throw new CliError([message], code);
};
const list = (items) => (items.length ? items.join(', ') : '(none)');

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return fail(`error: cannot read ${path}`);
  }
}

function parseCommandLine(argv) {
  const [command, ...rest] = argv;
  const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
  if (!spec) throw new CliError([USAGE], EXIT.usage);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { var: { type: 'string', multiple: true }, ...spec.options },
      allowPositionals: true, strict: true });
  } catch {
    throw new CliError([USAGE], EXIT.usage);
  }
  const { values, positionals } = parsed;
  if (positionals.length < spec.min || positionals.length > (spec.max ?? Infinity) ||
    (spec.required ?? []).some((name) => values[name] === undefined)) {
    throw new CliError([USAGE], EXIT.usage);
  }
  const vars = {};
  for (const assignment of values.var ?? []) {
    const match = assignment.match(/^([^=]*)=([\s\S]*)$/);
    if (!match || !VAR_NAME.test(match[1])) fail(`error: invalid --var '${assignment}'`);
    vars[match[1]] = match[2];
  }
  if (values.workers !== undefined && !/^[1-9]\d*$/.test(values.workers)) {
    fail('error: --workers must be a positive integer');
  }
  if (values.format !== undefined && !['dot', 'json'].includes(values.format)) {
    fail('error: --format must be dot or json');
  }
  if ((values.manifest === undefined) !== (values.cache === undefined)) {
    fail('error: --manifest and --cache must be used together');
  }
  return { command, values, positionals, vars };
}

function loadTaskfile(path, vars) {
  let parsed;
  try {
    parsed = parseTaskfile(read(path), { vars });
  } catch (error) {
    if (!(error instanceof TaskfileError)) throw error;
    throw new CliError(error.errors.map((message) => `error: ${message}`), EXIT.invalid);
  }
  const problems = validateGraph(parsed.tasks);
  if (problems.length) throw new CliError(problems.map((message) => `error: ${message}`), EXIT.invalid);
  const cycle = findCycle(parsed.tasks);
  if (cycle) fail(`error: dependency cycle ${cycle.join(' -> ')}`, EXIT.cycle);
  return parsed;
}

function loadState(values) {
  if (values.manifest === undefined) return null;
  const manifestText = read(values.manifest);
  const cacheText = read(values.cache);
  try {
    return { files: parseManifest(manifestText), cache: parseCache(cacheText) };
  } catch (error) {
    return fail(`error: ${error.message}`);
  }
}

function select(tasks, targets) {
  try {
    return selectTargets(tasks, targets);
  } catch (error) {
    return fail(`error: ${error.message}`);
  }
}

function explain(tasks, name, values) {
  const task = tasks.find((candidate) => candidate.name === name);
  if (!task) fail(`error: unknown task '${name}'`);
  const state = loadState(values);
  const order = topoOrder(tasks);
  const lines = [
    `task: ${name}`,
    `cmd: ${task.cmd || '(none)'}`,
    `duration: ${task.duration}`,
    `priority: ${task.priority}`,
    `tags: ${list(task.tags)}`,
    `deps: ${list(task.deps)}`,
    `dependents: ${list(dependentsOf(tasks, name))}`,
    `upstream: ${list(upstreamOf(tasks, name))}`,
    `inputs: ${list(task.inputs)}`,
    `outputs: ${list(task.outputs)}`,
    `position: ${order.indexOf(name) + 1} of ${order.length}`,
  ];
  if (state) {
    const matched = matchFiles(task, state.files);
    const results = classify(selectTargets(tasks, [name]), state.files, state.cache);
    const causes = rootCauses(results, name).map((cause) => `${cause.task} (${cause.reason})`);
    lines.push(`matched inputs: ${list(matched.inputs)}`, `matched outputs: ${list(matched.outputs)}`,
      `status: ${formatStatus(results.find((entry) => entry.task === name))}`, `causes: ${list(causes)}`);
  }
  return { lines, code: EXIT.ok };
}

function scheduleLines(selected, values, state, fail) {
  const skip = state ? classify(selected, state.files, state.cache)
    .filter((entry) => entry.status === 'up-to-date').map((entry) => entry.task) : [];
  const result = schedule(selected, { workers: Number(values.workers ?? 1), skip, fail });
  const chart = toGantt(result);
  const rows = values.gantt ? (chart ? chart.slice(0, -1).split('\n') : [])
    : result.timeline.map((job) => `${job.start}-${job.end} w${job.worker} ${job.task}` +
      (result.failed.includes(job.task) ? ' failed' : ''));
  return [...result.skipped.map((name) => `skip ${name}`), ...rows,
    ...result.cancelled.map((name) => `cancel ${name}`), `makespan ${result.makespan}`];
}

function run(argv) {
  const { command, values, positionals, vars } = parseCommandLine(argv);
  const parsed = loadTaskfile(positionals[0], vars);
  const { tasks } = parsed;
  if (command === 'explain') return explain(tasks, positionals[1], values);
  const selected = select(tasks, positionals.slice(1));
  const failing = values.fail === undefined ? [] : values.fail.split(',').map((name) => name.trim()).filter(Boolean);
  for (const name of failing) if (!tasks.some((task) => task.name === name)) fail(`error: unknown task '${name}'`);
  const state = loadState(values);
  switch (command) {
    case 'validate': {
      const stats = summarize(tasks);
      return { lines: [`ok ${Object.entries(stats).map(([key, value]) => `${key}=${value}`).join(' ')}`],
        code: EXIT.ok };
    }
    case 'order':
      return { lines: topoOrder(selected), code: EXIT.ok };
    case 'schedule':
      return { lines: scheduleLines(selected, values, state, failing), code: EXIT.ok };
    case 'critical-path': {
      const path = criticalPath(selected);
      return { lines: [path.tasks.join(' -> '), `length ${path.length}`], code: EXIT.ok };
    }
    case 'stale': {
      const results = classify(selected, state.files, state.cache);
      const stale = results.filter((entry) => entry.status === 'stale').length;
      return { lines: [...results.map((entry) => `${entry.task}: ${formatStatus(entry)}`),
        `${stale} stale, ${results.length - stale} up-to-date`], code: stale ? EXIT.stale : EXIT.ok };
    }
    case 'fmt':
      return { text: toTaskfile(parsed), code: EXIT.ok };
    case 'affected': {
      const changed = values.changed.split(',').map((path) => path.trim()).filter(Boolean);
      const results = affected(selected, changed);
      const describe = ({ task, files, via }) => `${task}: ${[files.length ? `files ${files.join(', ')}` : '',
        via.length ? `via ${via.join(', ')}` : ''].filter(Boolean).join('; ')}`;
      return { lines: [...results.map(describe), `${results.length} of ${selected.length} tasks affected`],
        code: EXIT.ok };
    }
    default:
      return { text: values.format === 'json' ? toJson(selected) : toDot(selected), code: EXIT.ok };
  }
}

function main(argv) {
  try {
    const result = run(argv);
    process.stdout.write(result.text ?? `${result.lines.join('\n')}\n`);
    return result.code;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    process.stderr.write(`${error.messages.join('\n')}\n`);
    return error.code;
  }
}

process.exitCode = main(process.argv.slice(2));
