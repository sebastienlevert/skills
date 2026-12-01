// Runs the public acceptance tests against this checkout, the way the trusted grader does: in a temporary
// mirror of the repository whose tests/ directory is replaced by .benchmark/acceptance/tests, so the tests'
// relative imports and fixture paths resolve to the product root. Never modifies the checkout.
// Usage: node .benchmark/acceptance.mjs [--all | tests/<name>.test.mjs ...]
//   default: this task's acceptance tests from .benchmark/task.json; --all: every public test
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve('.');
const publicTests = join(root, '.benchmark', 'acceptance', 'tests');
const available = (await readdir(publicTests)).filter((name) => name.endsWith('.test.mjs')).sort();
const task = JSON.parse(await readFile(join(root, '.benchmark', 'task.json'), 'utf8').catch(() => '{}'));
const args = process.argv.slice(2);
const requested = args.filter((arg) => arg !== '--all').map((arg) => arg.replace(/\\/g, '/').replace(/^.*tests\//, ''));
const unknown = requested.filter((name) => !available.includes(name));
if (unknown.length) {
  console.error(`Unknown public acceptance test(s): ${unknown.join(', ')}; available: ${available.join(', ')}`);
  process.exit(2);
}
const defaults = (task.acceptanceTests ?? []).map((path) => path.replace(/^tests\//, '')).filter((name) => available.includes(name));
const selected = (requested.length ? requested : args.includes('--all') || !defaults.length ? available : defaults)
  .map((name) => `tests/${name}`);
const mirror = await mkdtemp(join(tmpdir(), 'workloom-acceptance-'));
try {
  const skip = new Set(['.git', 'node_modules', 'tests', '.benchmark', '.workloom']);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    await cp(join(root, entry.name), join(mirror, entry.name), { recursive: true });
  }
  await cp(publicTests, join(mirror, 'tests'), { recursive: true });
  await symlink(join(root, 'node_modules'), join(mirror, 'node_modules'), 'junction').catch(() => {});
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...selected], {
    cwd: mirror, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024, env });
  const lines = (result.stdout ?? '').split(/\r?\n/);
  const failures = [];
  for (let index = 0; index < lines.length && failures.length < 160; index++) {
    if (!/^\s*not ok \d+/.test(lines[index])) continue;
    const indent = lines[index].match(/^\s*/)[0].length;
    failures.push(lines[index]);
    for (index++; index < lines.length && failures.length < 160; index++) {
      const next = lines[index];
      if (/^\s*(?:not )?ok \d+/.test(next) && next.match(/^\s*/)[0].length <= indent) { index--; break; }
      failures.push(next);
    }
  }
  const summary = lines.filter((line) => /^# (tests|pass|fail|cancelled|skipped|duration_ms) /.test(line));
  process.stdout.write(`${[`# public acceptance: ${selected.join(' ')}`, ...summary, ...failures].join('\n')}\n`);
  if (result.status !== 0 && !failures.length) process.stdout.write(`${(result.stderr ?? '').split(/\r?\n/).slice(-30).join('\n')}\n`);
  process.exitCode = result.status ?? 1;
} finally {
  // Remove the dependency link itself first so recursive cleanup can never reach the checkout's node_modules.
  await unlink(join(mirror, 'node_modules')).catch(() => {});
  await rm(mirror, { recursive: true, force: true });
}
