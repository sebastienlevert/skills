export function nextJobs(graph, receipts, { concurrency, maxStarts }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8 ||
      (maxStarts !== null && (!Number.isInteger(maxStarts) || maxStarts < 0 || maxStarts > 256)) ||
      !Array.isArray(receipts)) throw new Error('Invalid budget/snapshot');
  const jobs = new Map(graph.map((job) => [job.id, job]));
  const states = new Map();
  const held = new Set();
  let active = 0;
  for (const receipt of receipts) {
    if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(receipt)) ||
        Reflect.ownKeys(receipt).length !== 2 || !jobs.has(receipt.jobId) ||
        states.has(receipt.jobId) ||
        !['reserved', 'running', 'completed', 'failed', 'cancelled'].includes(receipt.status)) {
      throw new Error('Invalid receipt');
    }
    states.set(receipt.jobId, receipt.status);
    if (['reserved', 'running'].includes(receipt.status)) {
      active++;
      for (const resource of jobs.get(receipt.jobId).resources) {
        if (held.has(resource)) throw new Error('Active resource conflict');
        held.add(resource);
      }
    }
  }
  const started = states.size;
  const remainingStarts = maxStarts === null ? null : maxStarts - started;
  if (active > concurrency || (remainingStarts !== null && remainingStarts < 0)) {
    throw new Error('Budget exceeded');
  }
  const dependenciesDone = (job) => job.deps.every((id) => states.get(id) === 'completed');
  for (const id of states.keys()) if (!dependenciesDone(jobs.get(id))) throw new Error('Missing dependency');
  const ready = [];
  const capacity = Math.min(concurrency - active, remainingStarts ?? Infinity);
  for (const job of graph) {
    if (ready.length >= capacity) break;
    if (states.has(job.id) || !dependenciesDone(job) ||
        job.resources.some((resource) => held.has(resource))) continue;
    ready.push(job.id);
    job.resources.forEach((resource) => held.add(resource));
  }
  return { ready, active, started, remainingStarts };
}
