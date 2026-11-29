function copy(records) {
  if (!Array.isArray(records)) throw new Error('Expected records');
  const seen = new Set();
  return records.map((record) => {
    if (record === null || typeof record !== 'object' || Array.isArray(record) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(record)) ||
        Reflect.ownKeys(record).length !== 2 || typeof record.id !== 'string' ||
        !record.id || typeof record.value !== 'number' || !Number.isFinite(record.value) ||
        seen.has(record.id)) throw new Error('Invalid or duplicate record');
    seen.add(record.id);
    return { id: record.id, value: record.value };
  });
}
export function mergeRecords(existing, incoming) {
  const result = copy(existing);
  const positions = new Map(result.map((record, index) => [record.id, index]));
  for (const record of copy(incoming)) {
    if (positions.has(record.id)) result[positions.get(record.id)] = record;
    else {
      positions.set(record.id, result.length);
      result.push(record);
    }
  }
  return result;
}
