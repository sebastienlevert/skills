export function filterItems(items, filters) {
  if (!Array.isArray(items) || filters === null || typeof filters !== 'object' ||
      Object.keys(filters).length !== 2 || typeof filters.query !== 'string' ||
      !['all', 'open', 'done'].includes(filters.status)) throw new Error('Invalid filters');
  const query = filters.query.toLowerCase();
  return items.filter((item) => item.title.toLowerCase().includes(query) &&
    (filters.status === 'all' || item.done === (filters.status === 'done')))
    .map((item) => ({ ...item }));
}
