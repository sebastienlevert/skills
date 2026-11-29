import { advance } from './packet.mjs';
export const step = (packet) => advance(packet, 6, 1);
