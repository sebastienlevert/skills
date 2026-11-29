import { readFile } from 'node:fs/promises';
import { normalizeOptions } from './src/options.mjs';
import { parseRecords } from './src/records.mjs';
import { mergeRecords } from './src/merge.mjs';
import { commitStore } from './src/store.mjs';
import { exportRecords } from './src/output.mjs';

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'config' && args.length <= 1) {
    return normalizeOptions(args[0] ? JSON.parse(args[0]) : {});
  }
  if (action === 'preview' && args.length === 1) {
    return mergeRecords([], parseRecords(await readFile(args[0], 'utf8')));
  }
  if (action === 'import' && args.length === 3) {
    const [input, store, revision] = args;
    let previous = { records: [] };
    try { previous = JSON.parse(await readFile(store, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const records = mergeRecords(previous.records, parseRecords(await readFile(input, 'utf8')));
    return commitStore(store, records, Number(revision));
  }
  if (action === 'export' && args.length === 1) {
    const state = JSON.parse(await readFile(args[0], 'utf8'));
    process.stdout.write(exportRecords(state.records));
    return undefined;
  }
  throw new Error('Invalid CLI arguments');
}
main().then((value) => {
  if (value !== undefined) process.stdout.write(`${JSON.stringify(value)}\n`);
}).catch((error) => {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 2;
});
