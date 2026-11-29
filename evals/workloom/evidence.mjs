import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function workspaceFingerprint(root, overrides = new Map()) {
  const files = [];
  async function collect(path, prefix) {
    const directory = await lstat(path);
    if (directory.isSymbolicLink() || !directory.isDirectory()) throw new Error('Input directory is not ordinary');
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const name = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await collect(join(path, entry.name), name);
      else if (entry.isFile()) files.push(name);
      else throw new Error('Check inputs cannot be links');
    }
  }
  await collect(join(root, 'src'), 'src');
  await collect(join(root, 'checks'), 'checks');
  for (const file of ['cli.mjs', 'index.html', 'app.mjs', 'request.json', 'checks.mjs']) {
    try {
      const info = await lstat(join(root, file));
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Check input is not an ordinary file');
      files.push(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(file).update('\0').update(overrides.has(file)
      ? overrides.get(file) : await readFile(join(root, file)));
  }
  return hash.digest('hex');
}
