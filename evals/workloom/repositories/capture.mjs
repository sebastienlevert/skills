import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = dirname(fileURLToPath(import.meta.url));
const root = resolve(home, '..', '..', '..');
const bank = JSON.parse(await readFile(join(home, 'bank.json'), 'utf8'));
const git = (args, encoding = 'utf8') => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
  { cwd: root, encoding, maxBuffer: 32 * 1024 * 1024, timeout: 30000 });
await mkdir(join(home, 'frozen'), { recursive: true });
const captured = [];
for (const item of bank.cases) {
  const modes = git(['ls-tree', '-r', item.base]);
  if (modes.split('\n').some((line) => /^(120000|160000) /.test(line))) {
    throw new Error('Repository snapshots must contain ordinary files, not links/submodules');
  }
  git(['merge-base', '--is-ancestor', item.base, item.reference]);
  const source = `${item.id}.zip`, tests = `${item.id}.tests.zip`, patch = `${item.id}.patch`;
  git(['archive', '--format=zip', '--output', join(home, 'frozen', source), item.base]);
  git(['archive', '--format=zip', '--output', join(home, 'frozen', tests), item.reference, 'tests']);
  await writeFile(join(home, 'frozen', patch),
    git(['diff', '--binary', '--full-index', item.base, item.reference], null));
  const files = Object.fromEntries(await Promise.all([source, tests, patch].map(async (name) =>
    [name, createHash('sha256').update(await readFile(join(home, 'frozen', name))).digest('hex')])));
  captured.push({ id: item.id, base: item.base, reference: item.reference,
    baseTree: git(['rev-parse', `${item.base}^{tree}`]).trim(),
    referenceTree: git(['rev-parse', `${item.reference}^{tree}`]).trim(),
    source, tests, patch, sha256: files,
    sourceFiles: modes.split('\n').filter(Boolean).length });
}
await writeFile(join(home, 'sources.json'), `${JSON.stringify({ version: 1,
  repository: bank.repository, tasks: captured }, null, 2)}\n`);
console.log(JSON.stringify({ cases: captured.length, networkRequests: 0,
  note: 'Generated from pinned public Git objects; source archives contain no Git history or reference patch.' }));
