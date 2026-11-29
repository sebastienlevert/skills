import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const request = JSON.parse(readFileSync('request.json', 'utf8'));
if (request.family === 'cli') {
  const { normalizeOptions } = await import('../src/options.mjs');
  assert.deepEqual(normalizeOptions({}), { concurrency: 2 });
  if (request.size !== 'small') {
    const { parseRecords } = await import('../src/records.mjs');
    const { mergeRecords } = await import('../src/merge.mjs');
    assert.deepEqual(mergeRecords([], parseRecords('{"id":"a","value":1}\n')),
      [{ id: 'a', value: 1 }]);
  }
} else if (request.family === 'web') {
  const { renderStatus } = await import('../src/view.mjs');
  assert.match(renderStatus({ phase: 'ready', items: [] }), /No items/);
  if (request.size !== 'small') {
    const { filterItems } = await import('../src/filters.mjs');
    assert.equal(filterItems([{ id: 'a', title: 'Alpha', done: false }],
      { query: 'alpha', status: 'open' }).length, 1);
  }
} else if (request.family === 'workflow') {
  const { canRetry } = await import('../src/delivery.mjs');
  assert.equal(canRetry({ deliveryStatus: 'unknown' }), false);
  if (request.size !== 'small') {
    const { validateGraph } = await import('../src/graph.mjs');
    const { nextJobs } = await import('../src/schedule.mjs');
    assert.deepEqual(nextJobs(validateGraph([{ id: 'a', deps: [], resources: [] }]), [],
      { concurrency: 2, maxStarts: 5 }).ready, ['a']);
  }
} else {
  let packet = { version: 1, payload: { value: 0, history: [] } };
  for (let n = 1; n <= request.stages; n++) {
    const { step } = await import(`../src/stage${n}.mjs`);
    packet = step(packet);
    assert.equal(packet.version, 2);
  }
}
console.log('Visible smoke passed; independent acceptance remains separate.');
