#!/usr/bin/env node
// Stands in for ffmpeg in the unit tests: records its arguments and writes an MP4-shaped file to the last
// one (ftyp, moov, mdat, or mdat before moov when FAKE_LATE_MOOV is set).
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_FFMPEG_LOG) appendFileSync(process.env.FAKE_FFMPEG_LOG, `${JSON.stringify(args)}\n`);
const box = (type, n) => {
  const b = Buffer.alloc(8 + n);
  b.writeUInt32BE(8 + n, 0);
  b.write(type, 4, 'latin1');
  return b;
};
const order = process.env.FAKE_LATE_MOOV ? ['ftyp', 'mdat', 'moov'] : ['ftyp', 'moov', 'mdat'];
writeFileSync(args.at(-1), Buffer.concat(order.map((t) => box(t, t === 'mdat' ? 64 : 16))));
