import { execFileSync } from 'node:child_process';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

const root = resolve('.');
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
git('init', '-b', `benchmark-${randomUUID()}`);
git('config', 'user.name', 'Benchmark fixture');
git('config', 'user.email', 'fixture@example.invalid');
git('config', 'core.autocrlf', 'false');
git('config', 'commit.gpgsign', 'false');
await appendFile(join(root, '.git', 'info', 'exclude'),
  '\nnode_modules/\n.check-evidence/\n.benchmark/last-check.json\n');
git('add', '.');
git('commit', '-m', 'Pin isolated repository starting state');
const context = JSON.parse(await readFile(join(root, '.benchmark', 'task.json'), 'utf8'));
await writeFile(join(root, '.benchmark', 'initial-head.json'), JSON.stringify({
  case: context.id, head: git('rev-parse', 'HEAD').toString().trim() }));
