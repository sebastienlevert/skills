import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig, mergeConfig, resolveModels, roles, validateConfig } from './config.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096;
const id = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const active = new Set(['reserved', 'prepared', 'running']);
const statuses = new Set(['pending', ...active, 'returned', 'integrating', 'integrated', 'blocked', 'failed', 'cancelled']);
const inFlight = (task) => active.has(task.status) || task.executionPending === true || task.integrationPending === true;
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000,
  maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = (path) => {
  const bytes = readFileSync(path);
  if (bytes.length > 1024 * 1024) throw new Error('Swarm record exceeds 1 MiB');
  try { return JSON.parse(bytes); } catch { throw new Error('Invalid swarm JSON record'); }
};
const contractKeys = ['id', 'title', 'outcome', 'role', 'dependsOn', 'readPaths', 'writePaths', 'checks'];
const contractOf = (task) => Object.fromEntries(contractKeys.map((key) => [key, task[key]]));
const clean = (path) => !git(path, ['status', '--porcelain', '--untracked-files=all']);
const common = (path) => realpathSync(resolve(path, git(path, ['rev-parse', '--git-common-dir'])));
const region = (path) => typeof path === 'string' && path.length <= 512 &&
  !isAbsolute(path) && !path.includes('\\') && !/[:*?[\]\x00-\x1f\x7f]/.test(path) &&
  path.replace(/\/$/, '').split('/').every((part) => part && !['.', '..', '.git'].includes(part));
const owns = (scope, path) => scope.endsWith('/') ? path.startsWith(scope) : path === scope;
const overlaps = (a, b) => a === b || owns(a, b) || owns(b, a);

export function validatePlan(plan) {
  if (!object(plan) || !text(plan.root) || !Array.isArray(plan.tasks) ||
    !plan.tasks.length || plan.tasks.length > 64) throw new Error('A checkout and 1-64 scoped tasks are required');
  const tasks = new Map();
  for (const task of plan.tasks) {
    if (!object(task) || Object.keys(task).some((key) => !contractKeys.includes(key)) ||
      !id(task.id) || tasks.has(task.id) || !text(task.title) || !text(task.outcome) ||
      !roles.includes(task.role) || !Array.isArray(task.dependsOn) || task.dependsOn.length > 64 ||
      !Array.isArray(task.readPaths) || task.readPaths.length > 100 || !task.readPaths.every(region) ||
      !Array.isArray(task.writePaths) || task.writePaths.length > 100 || !task.writePaths.every(region) ||
      (task.role !== 'implementation' && task.writePaths.length) ||
      !Array.isArray(task.checks) || task.checks.length > 32 || task.checks.some((check) => !text(check)) ||
      new Set(task.dependsOn).size !== task.dependsOn.length) throw new Error('Invalid or duplicate swarm task');
    tasks.set(task.id, task);
  }
  const visiting = new Set(), visited = new Set();
  const visit = (key) => {
    if (!tasks.has(key)) throw new Error('Unknown task dependency');
    if (visiting.has(key)) throw new Error('Task dependencies contain a cycle');
    if (visited.has(key)) return;
    visiting.add(key);
    tasks.get(key).dependsOn.forEach(visit);
    visiting.delete(key); visited.add(key);
  };
  tasks.forEach((task) => visit(task.id));
  const writers = [...tasks.values()].filter((task) => task.writePaths.length);
  for (let i = 0; i < writers.length; i++) for (let j = i + 1; j < writers.length; j++) {
    if (writers[i].writePaths.some((a) => writers[j].writePaths.some((b) => overlaps(a, b)))) {
      throw new Error('Writing tasks have overlapping ownership; assign one owner');
    }
  }
  return plan;
}

export function routePlan(plan, config = {}) {
  validatePlan(plan);
  const effective = mergeConfig(config);
  const completed = new Set();
  let pending = [...plan.tasks], width = 0;
  while (pending.length) {
    const ready = pending.filter((task) => task.dependsOn.every((key) => completed.has(key)));
    width = Math.max(width, ready.length);
    ready.forEach((task) => completed.add(task.id));
    pending = pending.filter((task) => !completed.has(task.id));
  }
  if (effective.enabled === 'off') {
    return { mode: 'direct', coordinator: 'current-session', reason: 'Configuration disables swarm.',
      maxParallelTasks: 0, taskCount: plan.tasks.length };
  }
  const reason = width < 2 ? 'The scoped graph is one continuous trace; one owner keeps it unsplit.' :
    effective.maxConcurrency < 2 ? 'The configured concurrency cannot overlap independent work.' :
    effective.maxTotalAgents !== null && effective.maxTotalAgents < plan.tasks.length ?
      'The total-agent budget cannot complete this scoped graph in parallel.' : null;
  return { mode: reason ? 'direct' : 'split', coordinator: 'current-session',
    reason: reason ?? 'Independent scoped outcomes can overlap; split only if each is substantial and time matters.',
    maxParallelTasks: reason ? 0 : Math.min(width, effective.maxConcurrency),
    taskCount: plan.tasks.length };
}

const briefKeys = ['id', 'role', 'checkout', 'outcome', 'acceptance', 'constraints', 'checks', 'protected'];
// git status hides ignored directories, so workers cannot confirm them; dependency tools rewrite them silently.
const ignoredPaths = 'Git status does not show git-ignored paths such as node_modules/: never run package-manager ' +
  'installs, updates or lockfile refreshes (for example npm install --package-lock-only) unless the brief allows ' +
  'dependency changes; edit manifest and lock files directly instead. ';
const lines = (value, max) => value === undefined ? [] : Array.isArray(value) && value.length <= max &&
  value.every(text) ? value : null;
const behaviorTests = 'Add focused tests for the behavior you introduce or fix, including meaningful failure ' +
  'paths and preserved compatibility. Prefer a small table, round-trip or bounded invariant check when it ' +
  'covers more than isolated examples. Supplied acceptance tests are not your regression tests; do not copy ' +
  'them or test constants merely to increase the count. Reuse existing coverage when it already proves the behavior. ';
const qualityReview = 'Passing acceptance is not quality approval. Review the complete product change, including ' +
  'untracked files and changed tests: correctness beyond examples; requirement and compatibility fidelity; ' +
  'simple, consistent design; meaningful behavior tests; and scope/docs hygiene. Trace at least the highest-risk ' +
  'error path and one cross-module boundary where relevant. Report concrete file-backed defects and the smallest ' +
  'reproducing input or missing assertion; do not request speculative refactors or more tests by count. ';

export function briefTask(brief, config, catalog, { repair, verify = false } = {}) {
  if (object(brief)) {
    const unknown = Object.keys(brief).filter((key) => !briefKeys.includes(key));
    if (unknown.length) throw new Error(`Invalid delegation brief: unknown key(s) ${unknown.join(', ')}; allowed ${briefKeys.join(', ')}`);
  }
  if (!object(brief) ||
    !id(brief.id) || !text(brief.outcome) || typeof brief.checkout !== 'string' ||
    !isAbsolute(brief.checkout) || !existsSync(brief.checkout)) {
    throw new Error('Invalid delegation brief: needs slug id, outcome text and an existing absolute checkout');
  }
  if (repair !== undefined && (typeof repair !== 'string' || !repair.trim())) {
    throw new Error('Invalid delegation brief: repair findings must be non-empty text');
  }
  const findings = repair === undefined ? ''
    : repair.replace(/\r\n/g, '\n').trim().split('\n').slice(0, 40).join('\n').slice(0, 4000);
  const role = brief.role ?? 'implementation';
  const fields = Object.fromEntries(['acceptance', 'constraints', 'checks', 'protected']
    .map((key) => [key, lines(brief[key], key === 'protected' ? 100 : 32)]));
  if (!roles.includes(role) || role === 'coordinator' || Object.values(fields).some((value) => value === null) ||
    !fields.protected.every(region)) throw new Error('Invalid delegation brief');
  const effective = mergeConfig(config);
  if (effective.enabled === 'off') throw new Error('Swarm is disabled');
  const checkout = realpathSync(brief.checkout);
  if (git(checkout, ['rev-parse', '--is-inside-work-tree']) !== 'true') throw new Error('Brief checkout must be a Git work tree');
  const selection = resolveModels(effective, catalog)[verify ? 'review' : role];
  if (verify && (role !== 'implementation' || repair !== undefined)) {
    throw new Error('Invalid delegation brief: --verify reviews an implementation brief and cannot be combined with --repair');
  }
  const taskRole = verify ? 'review' : role;
  const taskId = verify ? `${brief.id.slice(0, 57)}-verify` : brief.id;
  const writer = taskRole === 'implementation';
  const requirements = 'Read the authoritative request yourself and list every requirement it states, including ' +
    'ones enforced by other components (validators, catalogs, registries, docs, tests), not only the acceptance ' +
    'lines above. ';
  const contracts = 'Run every acceptance test or contract named in the request or the checks above; ' +
    'tests you write do not replace them. ';
  const list = (label, values, fallback) => values.length
    ? `${label}:\n${values.map((value) => `- ${value}`).join('\n')}\n` : fallback ? `${label}: ${fallback}\n` : '';
  const prompt = `Scoped native worker: ${taskId} (${taskRole}).\n` +
    (writer ? `You own this whole change in checkout: ${checkout}. Work there in place.\n`
      : verify ? `Read-only verification of the uncommitted change in checkout: ${checkout}. Do not modify files.\n`
        : `Read-only investigation in checkout: ${checkout}. Do not modify files.\n`) +
    `Outcome: ${brief.outcome}\n` +
    (findings ? 'Repair pass: a previous attempt left the findings below. Fix them within the same outcome ' +
      `without widening scope.\nFindings:\n${findings}\n` : '') +
    list('Acceptance', fields.acceptance) +
    list('Constraints', fields.constraints) + list('Protected (do not modify)', fields.protected) +
    list('Focused checks', fields.checks, 'run the narrowest relevant existing tests') +
    (writer ? requirements + contracts + 'Make them pass before returning. ' + behaviorTests +
      'Map the affected code, callers and existing tests, then make one coherent edit ' +
      'batch following repository conventions and instructions; finish the change, do not stop at a plan. ' +
      'Work in few turns: batch independent reads, searches and edits as parallel tool calls and combine ' +
      'related checks in one command; run slow functional or browser checks after edits settle and again only ' +
      'to confirm a fix. Before returning, review your complete diff against every requirement as a strict ' +
      'reviewer (correctness; security such as paths, links and malformed input; compatibility; docs; missed ' +
      'consumers), fix what you find, and confirm nothing changed under protected paths. '
      : verify ? requirements + qualityReview +
        'Read git status, the diff and relevant untracked files in one batch, then use targeted reads only for ' +
        'a concrete uncertainty. Reuse the worker check receipts; run a focused reproduction only to settle a finding. '
        : 'Investigate only what the outcome needs. ') +
    'Constraints and protected paths are binding: never work around them (for example, with a tool that ' +
    'rewrites a protected directory as a side effect); if one blocks the outcome, report it instead. ' +
    ignoredPaths +
    'Run only focused and functional checks with quiet output, never the full suite or final gate. ' +
    'Do not commit, push, publish, approve, merge, start CLI sessions or child agents. ' +
    (writer ? 'Return at most 200 words: files changed; every requirement of the authoritative request with ' +
      'the test or command that evidences it; acceptance tests run with exit codes; unresolved risks. '
      : verify ? 'Return at most 250 words: only material quality gaps or protected-path problems, each with ' +
        'file evidence and a reproducing input or missing assertion, or exactly "No findings". '
        : 'Return at most 250 words of findings with file references and confidence. ') +
    'Actual model/effort are unknown unless the host reports them.';
  const controller = writer
    ? 'Pass request and prompt verbatim to one synchronous task named by taskId (fill any name or description ' +
      'the host task tool requires); its return is final, do not poll. ' +
      'Review the returned evidence and combined diff yourself. Use --verify only for a named unresolved ' +
      'concern or an explicit independent-review request, not task size alone. Read only the paths needed ' +
      'to settle a concrete uncertainty. Write actual findings or gate failures to a file and use ' +
      '--repair <file> once if needed. Run the owner final gate on the stable tree; no automatic review or repair cast.'
    : verify ? 'Pass request and prompt verbatim to one synchronous read-only task. Unless it returns ' +
      '"No findings", write its findings to a file and rerun the implementation brief with --repair <file>.'
      : 'Pass request and prompt verbatim to one synchronous task; use its findings without rereading sources.';
  return { route: 'delegate', taskId, role: taskRole, repair: Boolean(findings), verify, request: selection.request,
    selection: selection.selection, costArbitrage: Boolean(selection.request.model), prompt, controller };
}

const fanoutKeys = ['checkout', 'outcome', 'contract', 'acceptance', 'checks', 'protected', 'units'];
const unitKeys = ['id', 'outcome', 'writePaths', 'checks'];

// Explicit verification returns no writers, so an optional review cannot replay the implementation.
export function fanoutTasks(plan, config, catalog, { repairs, verify = false } = {}) {
  if (!object(plan)) throw new Error('Invalid fan-out plan: expected a JSON object');
  const unknown = Object.keys(plan).filter((key) => !fanoutKeys.includes(key));
  if (unknown.length) throw new Error(`Invalid fan-out plan: unknown key(s) ${unknown.join(', ')}; allowed ${fanoutKeys.join(', ')}`);
  const effective = mergeConfig(config);
  if (effective.enabled === 'off') throw new Error('Swarm is disabled');
  if (verify && repairs !== undefined) throw new Error('Fan-out --verify cannot be combined with --repair');
  const limit = Math.min(8, effective.maxConcurrency);
  const fields = Object.fromEntries(['acceptance', 'checks', 'protected'].map((key) =>
    [key, lines(plan[key], key === 'protected' ? 100 : 32)]));
  const problems = [];
  if (typeof plan.checkout !== 'string' || !isAbsolute(plan.checkout) || !existsSync(plan.checkout)) {
    problems.push('checkout must be an existing absolute path');
  }
  if (!text(plan.outcome)) problems.push('outcome is required');
  if (plan.contract !== undefined && !text(plan.contract)) problems.push('contract must be text of at most 4096 characters');
  if (Object.values(fields).some((value) => value === null) || !fields.protected?.every(region)) {
    problems.push('acceptance, checks and protected must be short lists (protected as repo-relative paths)');
  }
  if (!Array.isArray(plan.units) || plan.units.length < 2 || plan.units.length > limit) {
    problems.push(`units must list 2-${limit} independent owners (maxConcurrency ${effective.maxConcurrency})`);
  }
  const units = Array.isArray(plan.units) ? plan.units : [];
  for (const unit of units) {
    if (!object(unit) || Object.keys(unit).some((key) => !unitKeys.includes(key)) || !id(unit.id) ||
        !text(unit.outcome) || !Array.isArray(unit.writePaths) || !unit.writePaths.length ||
        unit.writePaths.length > 50 || !unit.writePaths.every(region) || lines(unit.checks, 16) === null) {
      problems.push(`unit ${unit?.id ?? '?'} needs a slug id, outcome, 1-50 repo-relative writePaths and optional checks (allowed ${unitKeys.join(', ')})`);
    }
  }
  if (new Set(units.map((unit) => unit?.id)).size !== units.length) problems.push('unit ids must be unique');
  for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) {
    if (units[i]?.writePaths?.some((a) => units[j]?.writePaths?.some((b) => overlaps(a, b)))) {
      problems.push(`units ${units[i].id} and ${units[j].id} overlap; give each path one owner`);
    }
  }
  if (units.some((unit) => unit?.writePaths?.some((a) => fields.protected?.some((b) => overlaps(a, b))))) {
    problems.push('a unit writes a protected path');
  }
  if (repairs !== undefined && (!object(repairs) || !Object.keys(repairs).length ||
      Object.entries(repairs).some(([key, value]) => !units.some((unit) => unit.id === key) || !text(value)))) {
    problems.push('repairs must map unit ids to findings text');
  }
  if (problems.length) throw new Error(`Invalid fan-out plan: ${problems.join('; ')}`);
  const checkout = realpathSync(plan.checkout);
  if (git(checkout, ['rev-parse', '--is-inside-work-tree']) !== 'true') throw new Error('Fan-out checkout must be a Git work tree');
  const selection = resolveModels(effective, catalog).implementation;
  const list = (label, values) => values.length ? `${label}:\n${values.map((value) => `- ${value}`).join('\n')}\n` : '';
  const selected = verify ? [] : repairs ? units.filter((unit) => Object.hasOwn(repairs, unit.id)) : units;
  const requests = selected.map((unit) => {
    const findings = repairs?.[unit.id]?.replace(/\r\n/g, '\n').trim().split('\n').slice(0, 40).join('\n');
    const prompt = `Scoped native worker: ${unit.id} (implementation).\n` +
      `You build one unit of a parallel change in checkout: ${checkout}. Other workers build the other units ` +
      'in the same checkout at the same time.\n' +
      `Overall outcome: ${plan.outcome}\nYour unit: ${unit.outcome}\n` +
      (findings ? `Repair pass: fix these findings for your unit without widening scope.\nFindings:\n${findings}\n` : '') +
      list('Write only these paths (create them as needed)', unit.writePaths) +
      list('Other units own', units.filter((other) => other !== unit)
        .map((other) => `${other.id}: ${other.writePaths.join(', ')}`)) +
      (plan.contract ? `Shared contract every unit relies on:\n${plan.contract}\n` : '') +
      list('Overall acceptance', fields.acceptance) + list('Protected (do not modify)', fields.protected) +
      list('Your checks', unit.checks ?? []) + list('Acceptance commands (run those covering your unit)', fields.checks) +
      'Read the authoritative request and acceptance tests yourself for the requirements your unit owns. ' +
      'Never edit paths outside your list, even to fix another unit; if your unit needs a change elsewhere or a ' +
      'contract change, report it. Other units may be unfinished while you work: report their failures instead ' +
      'of fixing them. Work in few turns: batch independent reads and edits as parallel tool calls, write each ' +
      'file whole where you can, run your checks once after editing and rerun only what failed. Run the given ' +
      'commands as they are; never build copies, adapters or harnesses for acceptance tests, and report a ' +
      'command that cannot run. Before returning, review your own diff against your requirements. ' +
      behaviorTests +
      'Put new tests only in your writePaths; report a missing test owner rather than editing another unit. ' +
      'Constraints and protected paths are binding. ' +
      ignoredPaths +
      'Run only focused and functional checks with quiet output, never the full suite or final gate. ' +
      'Do not commit, push, publish, approve, merge, start CLI sessions or child agents. ' +
      'Return at most 150 words: files written; requirements covered with the evidencing test or command; ' +
      'cross-unit needs or contract questions; unresolved risks. Actual model/effort are unknown unless the host reports them.';
    return { taskId: unit.id, request: selection.request, prompt };
  });
  const review = !verify ? null : briefTask({ id: 'fanout', checkout, outcome: plan.outcome,
    ...(fields.acceptance.length ? { acceptance: fields.acceptance } : {}),
    ...(fields.checks.length ? { checks: fields.checks } : {}),
    ...(fields.protected.length ? { protected: fields.protected } : {}) }, config, catalog, { verify: true });
  return { route: 'fanout', units: requests,
    verify: review && { taskId: review.taskId, request: review.request, prompt: review.prompt,
      when: 'Only for the named unresolved concern or explicit independent-review request, after all writers settle.' },
    controller: verify
      ? 'Send only the returned verify request as one synchronous read-only task; do not relaunch implementation ' +
        'units. Reproduce concrete findings and repair only affected owners; do not start a recursive review loop.'
      : repairs
      ? 'Send every repair request (prompt verbatim) in ONE response as parallel synchronous native tasks, then ' +
        'confirm the affected findings with focused checks before the owner final gate on the stable tree.'
      : 'Send every unit request (prompt verbatim, task named by its taskId) in ONE response as parallel synchronous ' +
        'native tasks; their ' +
        'returns are final, do not poll. Reuse valid check receipts and run missing or invalidated plan checks ' +
        'in one quiet command. Self-review the combined change; use --verify only for a named unresolved concern ' +
        'or an explicit independent-review request. Map each actual failure ' +
        'or finding to its owning unit by file or test name, write {unitId: findings} to a file and rerun ' +
        'fanout with --repair <file> once. Confirm repaired findings with focused checks, then run the final gate ' +
        'once on the stable tree. Fix cross-unit glue yourself only if no unit owns it. No automatic review or repair cast.' };
}

function ownerPath(root, branch) {
  const key = createHash('sha256').update(branch).digest('hex');
  return join(common(root), 'workloom-swarm', `${key}.json`);
}

function validateState(state) {
  if (!object(state) || state.version !== 1 || !text(state.runId) || !text(state.root) ||
    !text(state.branch) || !sha(state.headSha) || !Number.isSafeInteger(state.revision) ||
    !['active', 'paused', 'closed'].includes(state.status) || !Array.isArray(state.tasks) ||
    !state.tasks.every((task) => statuses.has(task.status)) || !object(state.models)) {
    throw new Error('Invalid swarm state');
  }
  validatePlan({ root: state.root, tasks: state.tasks.map(contractOf) });
  validateConfig(state.config);
  if (!Number.isSafeInteger(state.config.maxConcurrency) || !Number.isSafeInteger(state.launches) ||
    state.launches < 0 || roles.some((role) => !object(state.models[role]) || !object(state.models[role].request))) {
    throw new Error('Missing swarm limits or model selections');
  }
  return state;
}

function atomicWrite(path, state) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function initLedger(path, plan, config, catalog) {
  validatePlan(plan);
  const root = realpathSync(plan.root), file = resolve(path);
  const delta = relative(root, file);
  if (delta !== '..' && !delta.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(delta)) {
    throw new Error('Keep the ledger outside the source checkout');
  }
  if (existsSync(file)) throw new Error('Existing swarm record must be recovered, not overwritten');
  if (!clean(root)) throw new Error('Canonical checkout must be clean');
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
  const headSha = git(root, ['rev-parse', 'HEAD']);
  const effective = mergeConfig(config);
  if (effective.enabled === 'off') throw new Error('Swarm is disabled');
  const models = resolveModels(effective, catalog);
  const state = { version: 1, runId: randomUUID(), root, branch, headSha, revision: 0,
    status: 'active', config: effective, models, launches: 0, tasks: plan.tasks.map((task) => ({
      ...task, status: 'pending', baseline: null, worktree: null, agentId: null, reported: null,
    })) };
  const owner = ownerPath(root, branch);
  mkdirSync(dirname(owner), { recursive: true });
  const handle = openSync(owner, 'wx');
  try {
    writeFileSync(handle, JSON.stringify({ runId: state.runId, ledger: file }));
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
  } catch (error) {
    unlinkSync(owner);
    throw error;
  } finally { closeSync(handle); }
  return state;
}

function canonical(state) {
  if (realpathSync(state.root) !== state.root || git(state.root, ['symbolic-ref', '--short', 'HEAD']) !== state.branch ||
    git(state.root, ['rev-parse', 'HEAD']) !== state.headSha || !clean(state.root)) {
    throw new Error('Canonical branch/tree changed; reconcile rather than overwrite');
  }
}

function taskOf(state, key) {
  const task = state.tasks.find((item) => item.id === key);
  if (!task) throw new Error('Unknown swarm task');
  return task;
}

export function claimTask(state, key) {
  validateState(state);
  if (state.status !== 'active') throw new Error('Swarm is not active');
  const task = taskOf(state, key);
  if (task.status !== 'pending') throw new Error('Task is already reserved or settled');
  if (task.dependsOn.some((dependency) => taskOf(state, dependency).status !== 'integrated')) {
    throw new Error('Task dependencies are not accepted');
  }
  if (state.tasks.filter(inFlight).length >= state.config.maxConcurrency) {
    throw new Error('Swarm concurrency limit reached');
  }
  if (state.config.maxTotalAgents !== null && state.launches >= state.config.maxTotalAgents) {
    throw new Error('Swarm total-agent limit reached');
  }
  canonical(state);
  const path = join(dirname(state.root), `swarm-${state.runId.slice(0, 8)}-${task.id}`);
  if (existsSync(path)) throw new Error('Worker path already exists');
  task.baseline = state.headSha;
  task.worktree = { path, branch: task.writePaths.length ? `swarm/${state.runId}/${task.id}` : null };
  task.status = 'reserved';
  state.launches++;
  return { taskId: task.id, worktree: task.worktree, baseline: task.baseline,
    preparation: ['git', 'worktree', 'add', ...(task.worktree.branch ? ['-b', task.worktree.branch] : ['--detach']),
      task.worktree.path, task.baseline] };
}

export function revisePlan(state, plan) {
  validateState(state); validatePlan(plan);
  if (state.status !== 'active' || state.tasks.some(inFlight) || realpathSync(plan.root) !== state.root) {
    throw new Error('Revision needs the same active checkout and no in-flight work');
  }
  canonical(state);
  const incoming = new Map(plan.tasks.map((task) => [task.id, task]));
  for (const task of state.tasks.filter((item) => item.status !== 'pending')) {
    if (!incoming.has(task.id) || JSON.stringify(contractOf(task)) !== JSON.stringify(contractOf(incoming.get(task.id)))) {
      throw new Error('Started/settled task contracts must remain unchanged');
    }
  }
  state.tasks = plan.tasks.map((task) => {
    const existing = state.tasks.find((item) => item.id === task.id && item.status !== 'pending');
    return existing ?? { ...task, status: 'pending', baseline: null, worktree: null, agentId: null, reported: null };
  });
  return { status: 'revised', launches: state.launches, taskCount: state.tasks.length };
}

function worker(state, task, expectedHead) {
  if (!task.worktree || realpathSync(task.worktree.path) !== task.worktree.path ||
    common(task.worktree.path) !== common(state.root) || !clean(task.worktree.path) ||
    git(task.worktree.path, ['rev-parse', 'HEAD']) !== expectedHead) {
    throw new Error('Worker checkout/commit does not match the assigned snapshot');
  }
  if (task.worktree.branch) {
    if (git(task.worktree.path, ['symbolic-ref', '--short', 'HEAD']) !== task.worktree.branch) {
      throw new Error('Worker branch changed');
    }
  } else if (git(task.worktree.path, ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'HEAD') {
    throw new Error('Read-only worker must use its detached snapshot');
  }
}

export function prepareTask(state, key) {
  if (state.status !== 'active') throw new Error('Swarm is not active');
  const task = taskOf(state, key);
  if (task.status !== 'reserved') throw new Error('Task is not reserved');
  canonical(state); worker(state, task, task.baseline);
  task.status = 'prepared';
  return { taskId: task.id, request: state.models[task.role].request,
    prompt: `Scoped native worker: ${task.id} (${task.role}).\nOutcome: ${task.outcome}\n` +
      `Use only checkout: ${task.worktree.path}\nBaseline: ${task.baseline}\n` +
      `Read paths: ${task.readPaths.join(', ') || 'Only outcome-relevant authorized evidence'}\n` +
      `Write paths: ${task.writePaths.join(', ') || 'None; read-only'}\n` +
      `Checks: ${task.checks.join('; ') || 'Do not execute tests; controller owns validation'}\n` +
      'Use the prepared checkout; do not repeat the owner-skill pipeline, remote refresh or planning. ' +
      (task.role === 'implementation' ? behaviorTests : task.role === 'review' ? qualityReview : '') +
      'No child agents, CLI sessions, full-suite runs, push, PR publication, approval or merge. ' +
      'Return one concise scoped result: commit/evidence, checks actually run and remaining limitations. ' +
      'Actual settings are unknown unless host-reported.' };
}

export function dispatchReady(state, checkpoint) {
  validateState(state);
  if (state.status !== 'active') throw new Error('Swarm is not active');
  if (typeof checkpoint !== 'function') throw new Error('Dispatch requires a durable reservation checkpoint');
  const available = Math.min(state.config.maxConcurrency - state.tasks.filter(inFlight).length,
    state.config.maxTotalAgents === null ? state.tasks.length : state.config.maxTotalAgents - state.launches);
  const ready = state.tasks.filter((task) => task.status === 'pending' &&
    task.dependsOn.every((key) => taskOf(state, key).status === 'integrated')).slice(0, Math.max(0, available));
  if (!ready.length) return { status: 'idle', requests: [],
    reason: 'No admissible ready work; reconcile existing receipts and limits instead of replaying tasks.' };
  const reservations = ready.map((task) => claimTask(state, task.id));
  checkpoint();
  const requests = [], blockers = [];
  for (const reservation of reservations) {
    try {
      git(state.root, reservation.preparation.slice(1));
      requests.push(prepareTask(state, reservation.taskId));
    } catch {
      const task = taskOf(state, reservation.taskId);
      task.blocker = 'Preparation failed before native dispatch; retain the reservation and reconcile its owned snapshot.';
      blockers.push({ taskId: task.id, reason: task.blocker });
    }
  }
  return { status: blockers.length ? 'blocked' : 'prepared', requests, blockers,
    active: state.tasks.filter(inFlight).length, launches: state.launches };
}

function reportedSettings(state, task, receipt) {
  if ([receipt.model, receipt.effort].some((value) => value !== undefined && value !== null && !text(value))) {
    throw new Error('Invalid host-reported settings');
  }
  if ((receipt.model !== undefined || receipt.effort !== undefined) && !text(receipt.source)) {
    throw new Error('Reported settings need their host receipt source');
  }
  task.reported = {
    model: typeof receipt.model === 'string' ? receipt.model : task.reported?.model ?? null,
    effort: typeof receipt.effort === 'string' ? receipt.effort : task.reported?.effort ?? null,
  };
  if (typeof receipt.model === 'string' || typeof receipt.effort === 'string') task.settingsSource = receipt.source;
  const request = state.models[task.role].request;
  return (task.reported.model && request.model && task.reported.model !== request.model) ||
    (task.reported.effort && request.reasoning_effort && task.reported.effort !== request.reasoning_effort);
}

export function bindTask(state, key, receipt) {
  const task = taskOf(state, key);
  if (state.status !== 'active' || task.status !== 'prepared' || !object(receipt) ||
    !text(receipt.agentId) || !text(receipt.source) ||
    state.tasks.some((item) => item.agentId === receipt.agentId)) throw new Error('Invalid or duplicate native agent receipt');
  task.agentId = receipt.agentId;
  task.executionPending = true;
  task.receiptSource = receipt.source;
  const requested = state.models[task.role].request;
  const mismatch = reportedSettings(state, task, receipt);
  task.status = mismatch ? 'blocked' : 'running';
  if (mismatch) task.blocker = 'Host-reported settings differ from the explicit request; do not silently substitute';
  return { taskId: key, status: task.status, requested, reported: task.reported,
    settingsVerified: Boolean(task.reported.model && task.reported.effort), agentId: task.agentId };
}

function commitsFor(state, task, commit) {
  worker(state, task, commit);
  git(task.worktree.path, ['merge-base', '--is-ancestor', task.baseline, commit]);
  const rows = git(task.worktree.path, ['rev-list', '--reverse', '--parents', `${task.baseline}..${commit}`]);
  const commits = rows ? rows.split('\n').map((line) => line.split(' ')) : [];
  if (commits.length > 64 || commits.some((parts) => parts.length !== 2)) {
    throw new Error('Worker returned rewritten/merged or oversized history');
  }
  for (const [key] of commits) {
    const paths = git(task.worktree.path, ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', key]);
    if (paths && paths.split('\n').some((path) => !task.writePaths.some((scope) => owns(scope, path)))) {
      throw new Error('Worker commit exceeds owned write paths, including reverted/renamed changes');
    }
  }
  return commits.map(([key]) => key);
}

export function returnTask(state, key, receipt) {
  const task = taskOf(state, key);
  if (!['running', 'blocked'].includes(task.status) || !object(receipt) ||
    receipt.agentId !== task.agentId || !text(receipt.summary) ||
    !['completed', 'failed', 'cancelled'].includes(receipt.status)) throw new Error('Invalid task completion receipt');
  task.summary = receipt.summary;
  task.executionPending = false;
  if (reportedSettings(state, task, receipt)) {
    task.status = 'blocked';
    task.blocker = 'Host-reported settings differ from the explicit request; do not silently substitute';
  }
  if (receipt.status !== 'completed') {
    task.status = receipt.status; return { taskId: key, status: task.status };
  }
  if (task.status === 'blocked') return { taskId: key, status: 'blocked', reason: task.blocker };
  if (task.writePaths.length) {
    if (!sha(receipt.commit)) throw new Error('Worker must return an actual commit');
    task.commits = commitsFor(state, task, receipt.commit);
    task.commit = receipt.commit;
  } else {
    worker(state, task, task.baseline);
    task.commits = [];
  }
  task.status = 'returned';
  return { taskId: key, status: task.status, commit: task.commit ?? null };
}

export function releaseReservation(state, key, receipt) {
  const task = taskOf(state, key);
  if (!['reserved', 'prepared'].includes(task.status) || task.agentId ||
    !object(receipt) || receipt.status !== 'not_started' || !text(receipt.source)) {
    throw new Error('Uncertain or running delivery cannot be released');
  }
  task.status = 'failed';
  task.blocker = 'Native execution was confirmed not started; no automatic replay';
  task.releaseSource = receipt.source;
  return { taskId: key, status: task.status };
}

export function integrateTask(state, key, checkpoint = () => {}) {
  const task = taskOf(state, key);
  if (state.status !== 'active' || task.status !== 'returned') throw new Error('Task is not ready for integration');
  canonical(state);
  if (task.writePaths.length) task.commits = commitsFor(state, task, task.commit);
  task.status = 'integrating';
  task.integrationPending = true;
  checkpoint();
  try { canonical(state); }
  catch {
    task.status = 'blocked'; task.integrationPending = false;
    task.blocker = 'Canonical checkout changed before integration; preserve outside work and reconcile';
    return { taskId: key, status: task.status };
  }
  if (task.commits.length) {
    try { git(state.root, ['cherry-pick', ...task.commits]); }
    catch {
      task.status = 'blocked'; task.blocker = 'Integration failed; preserve the owned cherry-pick checkpoint for reconciliation';
      return { taskId: key, status: task.status };
    }
  }
  state.headSha = git(state.root, ['rev-parse', 'HEAD']);
  task.status = 'integrated';
  task.integrationPending = false;
  task.integratedHead = state.headSha;
  return { taskId: key, status: task.status, headSha: state.headSha };
}

export function reconcileIntegration(state, key, receipt) {
  const task = taskOf(state, key);
  if (state.status !== 'active' || task.status !== 'blocked' || !task.integrationPending ||
    !object(receipt) || !sha(receipt.commit) || !text(receipt.summary) ||
    git(state.root, ['symbolic-ref', '--short', 'HEAD']) !== state.branch ||
    git(state.root, ['rev-parse', 'HEAD']) !== receipt.commit || !clean(state.root)) {
    throw new Error('No matching clean owned integration checkpoint to reconcile');
  }
  git(state.root, ['merge-base', '--is-ancestor', state.headSha, receipt.commit]);
  const history = git(state.root, ['rev-list', '--reverse', '--parents', `${state.headSha}..${receipt.commit}`]);
  const rows = history ? history.split('\n').map((line) => line.split(' ')) : [];
  if (!rows.length || rows.length > 64 || rows.some((parts) => parts.length !== 2)) {
    throw new Error('Unexpected history in the integration checkpoint');
  }
  for (const [commit] of rows) {
    const paths = git(state.root, ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', commit]);
    if (paths && paths.split('\n').some((path) => !task.writePaths.some((scope) => owns(scope, path)))) {
      throw new Error('Reconciled integration exceeds task ownership');
    }
  }
  state.headSha = receipt.commit;
  task.status = 'integrated'; task.integrationPending = false;
  task.integratedHead = state.headSha; task.reconciliation = receipt.summary;
  delete task.blocker;
  return { taskId: key, status: task.status, headSha: state.headSha };
}

export function updateLedger(path, revision, change) {
  const file = resolve(path), lock = `${file}.lock`;
  const handle = openSync(lock, 'wx');
  try {
    const state = validateState(readJson(file));
    if (state.revision !== revision) throw new Error('Stale ledger revision');
    const owner = readJson(ownerPath(state.root, state.branch));
    if (owner.runId !== state.runId || owner.ledger !== file) throw new Error('Canonical controller ownership changed');
    const persist = () => { state.revision++; atomicWrite(file, state); };
    const result = change(state, persist);
    persist();
    return { revision: state.revision, ...result };
  } finally {
    closeSync(handle); unlinkSync(lock);
  }
}

export function settleTasks(state, receipts, checkpoint) {
  validateState(state);
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > 64 ||
    new Set(receipts.map((receipt) => receipt?.taskId)).size !== receipts.length) {
    throw new Error('Settle needs 1-64 unique task receipts');
  }
  const settled = [];
  for (const receipt of receipts) {
    const task = taskOf(state, receipt.taskId);
    let result;
    if (task.status === 'prepared') {
      result = bindTask(state, task.id, receipt);
      if (result.status === 'blocked') return { status: 'blocked', settled, blocked: { taskId: task.id, reason: task.blocker } };
    }
    if (['running', 'blocked'].includes(task.status) && !task.integrationPending) {
      result = returnTask(state, task.id, receipt);
      if (result.status !== 'returned') {
        settled.push({ taskId: task.id, status: result.status });
        if (result.status === 'blocked') return { status: 'blocked', settled, blocked: { taskId: task.id, reason: task.blocker } };
        continue;
      }
    }
    if (task.status !== 'returned') throw new Error('Task is not ready to settle');
    result = integrateTask(state, task.id, checkpoint);
    settled.push({ taskId: task.id, status: result.status, headSha: result.headSha ?? null });
    if (result.status !== 'integrated') return { status: 'blocked', settled, blocked: { taskId: task.id, reason: task.blocker } };
  }
  return { status: 'settled', settled, headSha: state.headSha,
    readyForValidation: state.tasks.every((task) => task.status === 'integrated') };
}

function compactOf(state) {
  return { runId: state.runId, revision: state.revision, status: state.status, headSha: state.headSha,
    active: state.tasks.filter(inFlight).length,
    readyForValidation: state.tasks.every((task) => task.status === 'integrated'),
    requests: Object.fromEntries([...new Set(state.tasks.map((task) => task.role))]
      .map((role) => [role, state.models[role].request])),
    tasks: state.tasks.map((task) => ({ id: task.id, status: task.status,
      ...(task.blocker ? { blocker: task.blocker } : {}) })) };
}

export function statusOf(state) {
  validateState(state);
  return { runId: state.runId, revision: state.revision, status: state.status, headSha: state.headSha,
    concurrency: state.config.maxConcurrency, active: state.tasks.filter(inFlight).length,
    readyForValidation: state.tasks.every((task) => task.status === 'integrated'),
    models: state.models, tasks: state.tasks.map((task) => ({
      id: task.id, status: task.status, agentId: task.agentId, requested: state.models[task.role].request,
      reported: task.reported, settingsSource: task.settingsSource ?? null, blocker: task.blocker ?? null,
    })) };
}

const usage = {
  status: 'usage',
  commands: {
    brief: 'brief <brief.json> --catalog <models.json> [--verify | --repair <findings.txt>] [--config <override.json>]  -> one-owner {request, prompt, controller}; no ledger',
    config: 'config <checkout> [--catalog <models.json>] [--config <override.json>]  -> effective enabled, priority, concurrency and worker model',
    fanout: 'fanout <plan.json> --catalog <models.json> [--verify | --repair <findings.json>] [--config <override.json>]  -> parallel units, or an explicit read-only verify without writers; no ledger',
    route: 'route <plan.json> [--config <override.json>]  -> split | direct',
    init: 'init <state.json> --plan <plan.json> --catalog <models.json> [--config <override.json>]',
    dispatch: 'dispatch <state.json> --revision N  -> prepared split requests',
    settle: 'settle <state.json> --revision N --receipts <receipts.json> [--close]',
    recovery: 'status|claim|prepare|bind|return|integrate|release|reconcile|revise|pause|close (see references/split.md)',
  },
  brief: { id: '<slug>', role: 'implementation|research|review|proof', checkout: '<absolute checkout>',
    outcome: '<required>', acceptance: ['<optional>'], constraints: ['<optional>'], checks: ['<optional>'],
    protected: ['<optional repo-relative path>'] },
  fanout: { checkout: '<absolute checkout>', outcome: '<required>', contract: '<shared interfaces>',
    acceptance: ['<optional>'], checks: ['<acceptance command>'], protected: ['<repo-relative path>'],
    units: [{ id: '<slug>', outcome: '<unit outcome>', writePaths: ['<owned repo-relative path>'], checks: ['<optional>'] }] },
};

function main() {
  if (process.argv.length <= 2 || process.argv.slice(2).some((value) => ['--help', '-h', 'help'].includes(value))) {
    console.log(JSON.stringify(usage)); return;
  }
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      plan: { type: 'string' }, catalog: { type: 'string' }, config: { type: 'string' },
      receipt: { type: 'string' }, receipts: { type: 'string' }, revision: { type: 'string' },
      close: { type: 'boolean' }, verbose: { type: 'boolean' }, repair: { type: 'string' },
      verify: { type: 'boolean' },
    } });
    const [command, file, task] = positionals;
    if (command === 'route' && file) {
      const plan = readJson(file);
      console.log(JSON.stringify(routePlan(plan, loadConfig(plan.root, { configFile: values.config })))); return;
    }
    if (command === 'brief' && file && values.catalog) {
      const brief = readJson(file);
      console.log(JSON.stringify(briefTask(brief, loadConfig(brief.checkout, { configFile: values.config }),
        readJson(values.catalog), { verify: Boolean(values.verify), repair: values.repair === undefined ? undefined
          : readFileSync(values.repair, 'utf8') }))); return;
    }
    if (command === 'config' && file) {
      const effective = loadConfig(file, { configFile: values.config });
      const worker = values.catalog ? resolveModels(effective, readJson(values.catalog)).implementation.request : null;
      console.log(JSON.stringify({ enabled: effective.enabled, priority: effective.priority,
        maxConcurrency: effective.maxConcurrency, worker,
        routes: 'direct by default; coupled or capacity-limited -> direct; ' +
          'explicit substantial independent work -> split; large separable modules/files -> fanout; ' +
          'one-owner delegation requires an explicit brief' })); return;
    }
    if (command === 'fanout' && file && values.catalog) {
      const plan = readJson(file);
      console.log(JSON.stringify(fanoutTasks(plan, loadConfig(typeof plan?.checkout === 'string' ? plan.checkout : '.',
        { configFile: values.config }), readJson(values.catalog),
      { verify: Boolean(values.verify),
        repairs: values.repair === undefined ? undefined : readJson(values.repair) }))); return;
    }
    if (command === 'init' && file && values.plan && values.catalog) {
      const plan = readJson(values.plan);
      const state = initLedger(file, plan, loadConfig(plan.root, { configFile: values.config }), readJson(values.catalog));
      console.log(JSON.stringify(compactOf(state))); return;
    }
    if (command === 'status' && file) {
      const state = validateState(readJson(file));
      console.log(JSON.stringify(values.verbose ? statusOf(state) : compactOf(state))); return;
    }
    if (!file || !/^(?:0|[1-9]\d*)$/.test(values.revision ?? '')) throw new Error('A state path and exact --revision are required');
    const result = updateLedger(file, Number(values.revision), (state, checkpoint) => {
      if (command === 'dispatch') return dispatchReady(state, checkpoint);
      if (command === 'settle' && values.receipts) {
        const result = settleTasks(state, readJson(values.receipts), checkpoint);
        if (values.close && result.status === 'settled' && result.readyForValidation && !state.tasks.some(inFlight)) {
          state.status = 'closed';
          checkpoint();
          unlinkSync(ownerPath(state.root, state.branch));
          result.closed = true;
        }
        return result;
      }
      if (command === 'claim') return claimTask(state, task);
      if (command === 'prepare') return prepareTask(state, task);
      if (command === 'bind' && values.receipt) return bindTask(state, task, readJson(values.receipt));
      if (command === 'return' && values.receipt) return returnTask(state, task, readJson(values.receipt));
      if (command === 'release' && values.receipt) return releaseReservation(state, task, readJson(values.receipt));
      if (command === 'integrate') return integrateTask(state, task, checkpoint);
      if (command === 'revise' && values.plan) return revisePlan(state, readJson(values.plan));
      if (command === 'reconcile' && values.receipt) return reconcileIntegration(state, task, readJson(values.receipt));
      if (command === 'pause') { state.status = 'paused'; return { status: state.status }; }
      if (command === 'close') {
        if (state.tasks.some(inFlight)) {
          throw new Error('Native execution or integration is still unsettled');
        }
        state.status = 'closed';
        checkpoint();
        unlinkSync(ownerPath(state.root, state.branch));
        return { status: state.status, readyForValidation: state.tasks.every((item) => item.status === 'integrated') };
      }
      throw new Error('Unknown command or missing receipt');
    });
    console.log(JSON.stringify(result));
    if (result.status === 'blocked') process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ status: 'blocked',
      reason: error.code === 'EEXIST' ? 'Existing controller/reservation lock or path; reconcile rather than duplicate' :
        error.message.startsWith('Command failed') ? 'Git operation failed; inspect the owned state without destructive cleanup' :
          error.message }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
