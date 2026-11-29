export function readPacket(packet) {
  if (packet === null || typeof packet !== 'object' || Array.isArray(packet) ||
      ![1, 2].includes(packet.version) || Object.keys(packet).length !== 2) {
    throw new Error('Invalid packet');
  }
  const body = packet.version === 1 ? packet.payload : packet.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 2 || !Number.isSafeInteger(body.value) ||
      !Array.isArray(body.history) || body.history.some((value) => !Number.isSafeInteger(value))) {
    throw new Error('Invalid packet body');
  }
  return { value: body.value, history: [...body.history] };
}
export function advance(packet, stage, version) {
  const body = readPacket(packet);
  if (!Number.isSafeInteger(body.value + stage)) throw new Error('Value overflow');
  const next = { value: body.value + stage, history: [...body.history, stage] };
  return version === 1 ? { version: 1, payload: next } : { version: 2, body: next };
}
