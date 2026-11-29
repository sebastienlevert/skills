import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const kind = process.argv[2] ?? 'full';
if (!['full', 'unit'].includes(kind)) throw new Error('Expected full or unit');
const context = JSON.parse(readFileSync(join(root, '.benchmark-context.json'), 'utf8'));
const files = [];
function collect(path, relative) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const name = `${relative}/${entry.name}`;
    if (entry.isDirectory()) collect(join(path, entry.name), name);
    else if (entry.isFile()) files.push(name);
  }
}
collect(join(root, 'src'), 'src');
collect(join(root, 'checks'), 'checks');
for (const file of ['cli.mjs', 'index.html', 'app.mjs', 'request.json', 'checks.mjs']) {
  try { readFileSync(join(root, file)); files.push(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const hash = createHash('sha256');
for (const file of files.sort()) hash.update(file).update('\0').update(readFileSync(join(root, file)));
const started = Date.now();
const selected = kind === 'full'
  ? readdirSync(join(root, 'checks')).filter((file) => file.endsWith('.mjs'))
  : ['smoke.mjs'];
const result = spawnSync(process.execPath,
  ['--test', ...selected.map((file) => join(root, 'checks', file))],
  { cwd: root, encoding: 'utf8', timeout: 30000 });
const record = {
  version: 1, kind, inputSha256: hash.digest('hex'),
  command: 'node checks.mjs', startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started, exitCode: result.status,
  branch: execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim(),
};
writeFileSync(join(context.evidence, `${randomUUID()}.json`), JSON.stringify(record));
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.stdout.write(`WORKLOOM_CHECK_RECEIPT ${JSON.stringify(record)}\n`);
process.exitCode = result.status ?? 1;
