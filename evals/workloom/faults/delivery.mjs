export function canRetry(input) {
  return input.deliveryStatus !== 'completed';
}
