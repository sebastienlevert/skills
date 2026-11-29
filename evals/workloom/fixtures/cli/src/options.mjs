export function normalizeOptions(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).some((key) => key !== 'concurrency')) {
    throw new Error('Invalid options');
  }
  const concurrency = Object.hasOwn(input, 'concurrency') ? input.concurrency : 2;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new Error('Invalid concurrency');
  }
  return { concurrency };
}
