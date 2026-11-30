import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { repositoryFingerprint } from './fingerprint.mjs';

const root = resolve('.');
const kind = process.argv[2] ?? 'full';
if (kind !== 'full') throw new Error('Use native focused checks; this wrapper is only the final full gate');
const fingerprint = await repositoryFingerprint(root);
const startedAt = new Date();
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
delete env.NODE_TEST_CONTEXT;
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: root, encoding: 'utf8',
  timeout: 180000, maxBuffer: 8 * 1024 * 1024,
  env });
const exitCode = result.status ?? 1;
const receipt = { version: 1, kind, inputSha256: fingerprint,
  command: 'node .benchmark/check.mjs', startedAt: startedAt.toISOString(),
  durationMs: Date.now() - startedAt.getTime(), exitCode };
await writeFile(join(root, '.benchmark', 'last-check.json'), JSON.stringify(receipt));
// Quiet gate output: summary plus failing test blocks, so the full suite does not flood an agent's context.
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
const summary = lines.filter((line) => /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line));
process.stdout.write(`${[...summary, ...failures].join('\n')}\n`);
if (exitCode !== 0) process.stdout.write(`${(result.stderr ?? '').split(/\r?\n/).slice(-40).join('\n')}\n`);
console.log(`WORKLOOM_CHECK_RECEIPT ${JSON.stringify(receipt)}`);
process.exitCode = exitCode;
