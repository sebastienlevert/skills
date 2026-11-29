const name = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
export function validateGraph(jobs) {
  if (!Array.isArray(jobs) || !jobs.length || jobs.length > 64) throw new Error('Invalid jobs');
  const byId = new Map();
  const copyNames = (values) => {
    if (!Array.isArray(values)) throw new Error('Expected names');
    const result = [...values];
    if (result.some((value) => !name(value)) || new Set(result).size !== result.length) {
      throw new Error('Invalid/duplicate names');
    }
    return result;
  };
  const copied = jobs.map((job) => {
    if (job === null || typeof job !== 'object' || Array.isArray(job) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(job)) ||
        Reflect.ownKeys(job).length !== 3 || !name(job.id) || byId.has(job.id)) {
      throw new Error('Invalid job');
    }
    const result = { id: job.id, deps: copyNames(job.deps), resources: copyNames(job.resources) };
    byId.set(result.id, result);
    return result;
  });
  const visiting = new Set();
  const done = new Set();
  function visit(job) {
    if (done.has(job.id)) return;
    if (visiting.has(job.id)) throw new Error('Cycle');
    visiting.add(job.id);
    for (const id of job.deps) {
      if (!byId.has(id)) throw new Error('Unknown dependency');
      visit(byId.get(id));
    }
    visiting.delete(job.id);
    done.add(job.id);
  }
  copied.forEach(visit);
  return copied;
}
