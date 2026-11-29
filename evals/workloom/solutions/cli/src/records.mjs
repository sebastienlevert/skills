export function parseRecords(text) {
  if (typeof text !== 'string') throw new Error('Expected JSONL text');
  return text.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => {
    const record = JSON.parse(line);
    if (record === null || typeof record !== 'object' || Array.isArray(record) ||
        Reflect.ownKeys(record).length !== 2 || typeof record.id !== 'string' ||
        !record.id || typeof record.value !== 'number' || !Number.isFinite(record.value)) {
      throw new Error('Invalid record');
    }
    return { id: record.id, value: record.value };
  });
}
