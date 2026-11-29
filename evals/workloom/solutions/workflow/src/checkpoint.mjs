function copy(event) {
  if (event === null || typeof event !== 'object' || Array.isArray(event) ||
      Reflect.ownKeys(event).length !== 3 || typeof event.id !== 'string' || !event.id ||
      typeof event.jobId !== 'string' || !event.jobId ||
      !['started', 'completed', 'conflict'].includes(event.kind)) {
    throw new Error('Invalid checkpoint event');
  }
  return { id: event.id, kind: event.kind, jobId: event.jobId };
}
export function appendEvent(log, event) {
  if (!Array.isArray(log)) throw new Error('Invalid log');
  const result = [];
  const seen = new Map();
  for (const item of [...log, event]) {
    const next = copy(item);
    if (seen.has(next.id)) {
      if (JSON.stringify(seen.get(next.id)) !== JSON.stringify(next)) {
        throw new Error('Conflicting event ID');
      }
    } else {
      seen.set(next.id, next);
      result.push(next);
    }
  }
  return result;
}
