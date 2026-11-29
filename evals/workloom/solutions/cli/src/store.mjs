import { open, readFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { mergeRecords } from './merge.mjs';

export async function commitStore(path, records, expectedRevision) {
  if (typeof path !== 'string' || !path ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('Invalid store request');
  }
  const copied = mergeRecords([], records);
  const lockPath = `${path}.lock`;
  const lock = await open(lockPath, 'wx');
  const temp = `${path}.tmp.${randomUUID()}`;
  try {
    let previous = { version: 1, revision: 0, records: [] };
    try { previous = JSON.parse(await readFile(path, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (previous === null || typeof previous !== 'object' ||
        Object.keys(previous).length !== 3 || previous.version !== 1 ||
        !Number.isSafeInteger(previous.revision) || previous.revision < 0) {
      throw new Error('Invalid stored state');
    }
    mergeRecords([], previous.records);
    if (previous.revision !== expectedRevision) throw new Error('Stale revision');
    const next = { version: 1, revision: expectedRevision + 1, records: copied };
    const handle = await open(temp, 'wx');
    try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); } finally {
      await handle.close();
    }
    await rename(temp, path);
    return next;
  } finally {
    await unlink(temp).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await lock.close();
    await unlink(lockPath);
  }
}
