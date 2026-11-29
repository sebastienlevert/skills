import { advance } from './packet.mjs';
export const step = (packet) => advance(packet, 8, 2);
