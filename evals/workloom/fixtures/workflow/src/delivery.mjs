export function canRetry(input) {
  const statuses = ['not_started', 'unknown', 'running', 'completed', 'failed', 'cancelled'];
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 1 || !statuses.includes(input.deliveryStatus)) {
    throw new Error('Invalid delivery state');
  }
  return input.deliveryStatus === 'not_started';
}
