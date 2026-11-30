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
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? '');
console.log(`WORKLOOM_CHECK_RECEIPT ${JSON.stringify(receipt)}`);
process.exitCode = exitCode;
