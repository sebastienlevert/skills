// Taskfile parsing: [vars] and [task NAME] sections, ${var} interpolation and line-numbered errors.
export const TASK_KEYS = ['deps', 'inputs', 'outputs', 'cmd', 'duration', 'priority', 'tags'];
export const TASK_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LIST_KEYS = new Set(['deps', 'inputs', 'outputs', 'tags']);
const DURATION = /^[1-9]\d*$/;
const PRIORITY = /^(0|-?[1-9]\d*)$/;

// Error kinds order messages that share a line: structure/syntax, then undefined variables, then cycles.
const STRUCTURE = 0;
const UNDEFINED = 1;
const CYCLE = 2;

export class TaskfileError extends Error {
  constructor(errors) {
    super(errors.join('\n'));
    this.name = 'TaskfileError';
    this.errors = errors;
  }
}

// Splits a raw value into literal strings and { ref } tokens, or returns the first syntax error.
export function tokenize(value) {
  const tokens = [];
  let literal = '';
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char !== '$') {
      literal += char;
      continue;
    }
    const next = value[index + 1];
    if (next === '$') {
      literal += '$';
      index += 1;
      continue;
    }
    if (next !== '{') return { error: "stray '$'" };
    const close = value.indexOf('}', index + 2);
    if (close === -1) return { error: 'unterminated variable reference' };
    const name = value.slice(index + 2, close);
    if (!VAR_NAME.test(name)) return { error: `invalid variable reference '\${${name}}'` };
    if (literal) tokens.push(literal);
    literal = '';
    tokens.push({ ref: name });
    index = close;
  }
  if (literal) tokens.push(literal);
  return { tokens };
}

// Commas split list items only outside braces, so glob alternatives like *.{c,h} stay whole.
function splitList(value) {
  const items = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '{') depth += 1;
    else if (char === '}') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      items.push(current);
      current = '';
    } else current += char;
  }
  items.push(current);
  return items.map((item) => item.trim()).filter(Boolean);
}

function readSections(text, report) {
  const vars = new Map();
  const tasks = [];
  const taskNames = new Set();
  let section = null;
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, index) => {
    const number = index + 1;
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) return;
    if (line.startsWith('[')) {
      section = { kind: 'ignored' };
      if (!line.endsWith(']')) return report(number, 'invalid section header');
      const inner = line.slice(1, -1).trim();
      if (inner === 'vars') {
        section = { kind: 'vars' };
        return;
      }
      const header = inner.match(/^task(?:\s+(.*))?$/);
      if (!header) return report(number, `unknown section '${inner}'`);
      const name = (header[1] ?? '').trim();
      if (!TASK_NAME.test(name)) return report(number, `invalid task name '${name}'`);
      if (taskNames.has(name)) return report(number, `duplicate task '${name}'`);
      taskNames.add(name);
      const task = { name, entries: new Map() };
      tasks.push(task);
      section = { kind: 'task', task };
      return;
    }
    if (!section) return report(number, 'entry outside a section');
    if (section.kind === 'ignored') return;
    const equals = line.indexOf('=');
    if (equals === -1) return report(number, "expected 'key = value'");
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    if (section.kind === 'vars') {
      if (!VAR_NAME.test(key)) return report(number, `invalid variable name '${key}'`);
      if (vars.has(key)) return report(number, `duplicate variable '${key}'`);
      vars.set(key, { raw: value, line: number });
      return;
    }
    if (!TASK_KEYS.includes(key)) return report(number, `unknown key '${key}'`);
    if (section.task.entries.has(key)) return report(number, `duplicate key '${key}'`);
    section.task.entries.set(key, { raw: value, line: number });
  });
  return { vars, tasks };
}

export function parseTaskfile(text, options = {}) {
  const collected = [];
  const report = (line, message, kind = STRUCTURE) => {
    collected.push({ line, kind, message, seq: collected.length });
  };
  const { vars: fileVars, tasks: sections } = readSections(text, report);

  // Caller overrides replace file definitions verbatim; they are never interpolated.
  const defs = new Map(fileVars);
  for (const [name, value] of Object.entries(options.vars ?? {})) defs.set(name, { value: String(value) });

  const undefinedSeen = new Set();
  const reportUndefined = (line, name) => {
    if (undefinedSeen.has(`${line}\0${name}`)) return;
    undefinedSeen.add(`${line}\0${name}`);
    report(line, `undefined variable '${name}'`, UNDEFINED);
  };

  const tokensOf = new Map();
  for (const [name, def] of defs) {
    if ('value' in def) continue;
    const { tokens, error } = tokenize(def.raw);
    if (error) report(def.line, error);
    tokensOf.set(name, tokens ?? null);
  }

  // Depth-first resolution in definition order; null marks a broken variable.
  const resolved = new Map();
  const walk = [];
  const resolveVar = (name) => {
    if (resolved.has(name)) return resolved.get(name);
    const def = defs.get(name);
    if ('value' in def) {
      resolved.set(name, def.value);
      return def.value;
    }
    const tokens = tokensOf.get(name);
    if (!tokens) {
      resolved.set(name, null);
      return null;
    }
    walk.push(name);
    let output = '';
    let broken = false;
    for (const token of tokens) {
      if (typeof token === 'string') {
        output += token;
        continue;
      }
      const onWalk = walk.indexOf(token.ref);
      if (onWalk !== -1) {
        const cycle = [...walk.slice(onWalk), token.ref].join(' -> ');
        report(defs.get(token.ref).line, `variable cycle ${cycle}`, CYCLE);
        broken = true;
      } else if (!defs.has(token.ref)) {
        reportUndefined(def.line, token.ref);
        broken = true;
      } else {
        const value = resolveVar(token.ref);
        if (value === null) broken = true;
        else output += value;
      }
    }
    walk.pop();
    resolved.set(name, broken ? null : output);
    return resolved.get(name);
  };
  for (const name of defs.keys()) resolveVar(name);

  const interpolate = ({ raw, line }) => {
    const { tokens, error } = tokenize(raw);
    if (error) {
      report(line, error);
      return null;
    }
    let output = '';
    let broken = false;
    for (const token of tokens) {
      if (typeof token === 'string') output += token;
      else if (!defs.has(token.ref)) {
        reportUndefined(line, token.ref);
        broken = true;
      } else {
        const value = resolveVar(token.ref);
        if (value === null) broken = true;
        else output += value;
      }
    }
    return broken ? null : output;
  };

  const tasks = sections.map(({ name, entries }) => {
    const task = { name, deps: [], inputs: [], outputs: [], cmd: '', duration: 1, priority: 0, tags: [] };
    for (const [key, entry] of entries) {
      const value = interpolate(entry);
      if (value === null) continue;
      if (LIST_KEYS.has(key)) task[key] = splitList(value);
      else if (key === 'cmd') task.cmd = value;
      else if (key === 'duration') {
        if (DURATION.test(value)) task.duration = Number(value);
        else report(entry.line, 'duration must be a positive integer');
      } else if (PRIORITY.test(value)) task.priority = Number(value);
      else report(entry.line, 'priority must be an integer');
    }
    return task;
  });

  const errors = collected
    .sort((a, b) => a.line - b.line || a.kind - b.kind || a.seq - b.seq)
    .map((error) => `line ${error.line}: ${error.message}`);
  if (!sections.length) errors.push('taskfile has no tasks');
  if (errors.length) throw new TaskfileError(errors);
  return { vars: Object.fromEntries([...defs.keys()].map((name) => [name, resolved.get(name)])), tasks };
}
