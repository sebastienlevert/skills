import { readFileSync } from 'node:fs';
import { readPacket } from './src/packet.mjs';

try {
  if (process.argv.length !== 3) throw new Error('Expected packet JSON');
  const { stages } = JSON.parse(readFileSync('request.json', 'utf8'));
  let packet = JSON.parse(process.argv[2]);
  readPacket(packet);
  for (let n = 1; n <= stages; n++) {
    const { step } = await import(`./src/stage${n}.mjs`);
    packet = step(packet);
  }
  process.stdout.write(`${JSON.stringify(packet)}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 2;
}
