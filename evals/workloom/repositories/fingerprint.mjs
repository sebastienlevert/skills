import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function repositoryFingerprint(root) {
  const files = [];
  const excluded = new Set(['.git', 'node_modules', '.benchmark', '.check-evidence', '.grade-input',
    '.workloom', '__pycache__', 'test-results', 'playwright-report']);
  async function visit(path, prefix = '') {
    for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (excluded.has(entry.name)) continue;
      if (!prefix && entry.name.startsWith('workloom-benchmark-v2-')) continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full, name);
      else if (entry.isFile() && (await lstat(full)).isFile()) files.push(name);
      else throw new Error('Repository check inputs must be ordinary files');
    }
  }
  await visit(root);
  const hash = createHash('sha256');
  for (const name of files.sort()) hash.update(name).update('\0').update(await readFile(join(root, name)));
  return hash.digest('hex');
}
