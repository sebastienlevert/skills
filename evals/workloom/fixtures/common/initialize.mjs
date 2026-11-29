import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const root = resolve('.');
const evidence = join(root, '.check-evidence');
mkdirSync(evidence, { recursive: true });
writeFileSync('.benchmark-context.json', JSON.stringify({ root, evidence }));
writeFileSync('.gitignore', '.check-evidence/\n.tmp/\n');
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
git('init', '-b', `eval-${randomUUID()}`);
git('config', 'user.name', 'Benchmark fixture');
git('config', 'user.email', 'benchmark@localhost');
git('config', 'core.autocrlf', 'false');
git('config', 'commit.gpgsign', 'false');
git('add', '.');
git('commit', '-m', 'Pin isolated benchmark starting state');
