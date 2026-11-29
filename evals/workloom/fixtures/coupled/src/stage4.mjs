import { advance } from './packet.mjs';
export const step = (packet) => advance(packet, 4, 1);
