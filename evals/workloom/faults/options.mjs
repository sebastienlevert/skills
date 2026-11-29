export function normalizeOptions(input = {}) {
  return { concurrency: input.concurrency ?? 2 };
}
