import { readFile } from 'node:fs/promises';
import { canRetry } from './src/delivery.mjs';
import { validateGraph } from './src/graph.mjs';
import { nextJobs } from './src/schedule.mjs';
import { appendEvent } from './src/checkpoint.mjs';
import { syncTarget } from './src/sync.mjs';

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'delivery' && args.length === 1) {
    return { canRetry: canRetry({ deliveryStatus: args[0] }) };
  }
  if (action === 'plan' && args.length === 1) {
    const input = JSON.parse(await readFile(args[0], 'utf8'));
    return nextJobs(validateGraph(input.jobs), input.receipts, input.budget);
  }
  if (action === 'checkpoint' && args.length === 2) {
    return appendEvent(JSON.parse(await readFile(args[0], 'utf8')), JSON.parse(args[1]));
  }
  if (action === 'sync' && args.length === 2) return syncTarget(args[0], args[1]);
  throw new Error('Invalid workflow command');
}
main().then((value) => process.stdout.write(`${JSON.stringify(value)}\n`)).catch((error) => {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 2;
});
