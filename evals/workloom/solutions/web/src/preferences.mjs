function validate(filters) {
  if (filters === null || typeof filters !== 'object' || Array.isArray(filters) ||
      Object.keys(filters).length !== 2 || typeof filters.query !== 'string' ||
      !['all', 'open', 'done'].includes(filters.status)) throw new Error('Invalid preferences');
  return { query: filters.query, status: filters.status };
}
export function loadPrefs(storage) {
  try {
    const stored = JSON.parse(storage.getItem('workloom.filters'));
    if (stored === null || typeof stored !== 'object' || stored.version !== 1 ||
        Object.keys(stored).length !== 3) throw new Error('Invalid stored preferences');
    return validate({ query: stored.query, status: stored.status });
  } catch {
    return { query: '', status: 'all' };
  }
}
export function savePrefs(storage, filters) {
  const next = validate(filters);
  storage.setItem('workloom.filters', JSON.stringify({ version: 1, ...next }));
}
