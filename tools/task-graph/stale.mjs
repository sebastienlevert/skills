// Manifest and cache parsing, task digests and staleness classification with propagation.
import { createHash } from 'node:crypto';
import { expandGlobs, matchGlob, normalizePath } from './glob.mjs';
import { byName, topoOrder } from './graph.mjs';

export const REASONS = ['missing-cache', 'inputs-changed', 'outputs-missing', 'outputs-changed', 'dependency-stale'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export function parseManifest(text) {
  const files = new Map();
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const match = line.match(/^(\S+)\s+(.+)$/);
    const path = match ? normalizePath(match[2]) : '';
    if (!path) throw new Error(`manifest line ${index + 1}: expected '<hash> <path>'`);
    if (files.has(path)) throw new Error(`manifest line ${index + 1}: duplicate path '${path}'`);
    files.set(path, match[1]);
  });
  return Object.fromEntries(files);
}

export function parseCache(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('invalid cache: not JSON');
  }
  if (!isObject(data) || data.version !== 1) throw new Error('invalid cache: expected version 1');
  if (!isObject(data.tasks)) throw new Error('invalid cache: tasks must be an object');
  for (const [name, entry] of Object.entries(data.tasks)) {
    if (!isObject(entry) || typeof entry.inputs !== 'string' || typeof entry.outputs !== 'string') {
      throw new Error(`invalid cache: entry '${name}' needs string inputs and outputs`);
    }
  }
  return data;
}

export function matchFiles(task, files) {
  const paths = Object.keys(files);
  return { inputs: expandGlobs(task.inputs, paths), outputs: expandGlobs(task.outputs, paths) };
}

export function taskDigests(task, files) {
  const listing = (paths) => paths.map((path) => `${files[path]} ${path}\n`).join('');
  const matched = matchFiles(task, files);
  return { inputs: sha256(`cmd ${task.cmd}\n${listing(matched.inputs)}`), outputs: sha256(listing(matched.outputs)) };
}

export function buildCache(tasks, files) {
  const entries = [...tasks].sort((a, b) => byName(a.name, b.name)).map((task) => [task.name, taskDigests(task, files)]);
  return { version: 1, tasks: Object.fromEntries(entries) };
}

function ownReason(task, files, cache) {
  const entry = Object.hasOwn(cache.tasks, task.name) ? cache.tasks[task.name] : null;
  if (!entry) return 'missing-cache';
  const digests = taskDigests(task, files);
  if (entry.inputs !== digests.inputs) return 'inputs-changed';
  const paths = Object.keys(files);
  const missing = task.outputs.some((pattern) => !pattern.startsWith('!') &&
    !paths.some((path) => matchGlob(pattern, path)));
  if (missing) return 'outputs-missing';
  if (entry.outputs !== digests.outputs) return 'outputs-changed';
  return null;
}

export function classify(tasks, files, cache) {
  const byTask = new Map(tasks.map((task) => [task.name, task]));
  const stale = new Set();
  return topoOrder(tasks).map((name) => {
    const task = byTask.get(name);
    let reason = ownReason(task, files, cache);
    const via = reason ? [] : [...new Set(task.deps)].filter((dep) => stale.has(dep)).sort(byName);
    if (via.length) reason = 'dependency-stale';
    if (reason) stale.add(name);
    return { task: name, status: reason ? 'stale' : 'up-to-date', reason, via };
  });
}

// Tasks touched by changed files: directly through input patterns, or downstream of an affected dependency.
export function affected(tasks, changedPaths) {
  const byTask = new Map(tasks.map((task) => [task.name, task]));
  const hit = new Set();
  const results = [];
  for (const name of topoOrder(tasks)) {
    const task = byTask.get(name);
    const files = expandGlobs(task.inputs, changedPaths);
    const via = [...new Set(task.deps)].filter((dep) => hit.has(dep)).sort(byName);
    if (!files.length && !via.length) continue;
    hit.add(name);
    results.push({ task: name, files, via });
  }
  return results;
}

export function formatStatus(result) {
  if (result.status === 'up-to-date') return 'up-to-date';
  return result.via.length ? `stale ${result.reason} via ${result.via.join(', ')}` : `stale ${result.reason}`;
}

// Follows `via` links from a stale task to the stale tasks that have a reason of their own.
export function rootCauses(results, name) {
  const byTask = new Map(results.map((result) => [result.task, result]));
  const causes = new Map();
  const seen = new Set();
  const visit = (task) => {
    const result = byTask.get(task);
    if (seen.has(task) || !result || result.status !== 'stale') return;
    seen.add(task);
    if (result.reason === 'dependency-stale') for (const dep of result.via) visit(dep);
    else causes.set(task, result);
  };
  visit(name);
  return [...causes.values()].sort((a, b) => byName(a.task, b.task));
}
