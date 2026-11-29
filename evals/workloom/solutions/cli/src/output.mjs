import { mergeRecords } from './merge.mjs';

export function exportRecords(records) {
  const copied = mergeRecords([], records);
  return copied.length ? `${copied.map((record) => JSON.stringify(record)).join('\n')}\n` : '';
}
