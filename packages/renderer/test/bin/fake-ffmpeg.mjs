#!/usr/bin/env node
// Stands in for ffmpeg in the unit tests. `-version` prints FAKE_FFMPEG_BUILD. Otherwise it records its
// arguments and writes an MP4-shaped file to the last one (ftyp, moov, mdat, or mdat before moov when
// FAKE_LATE_MOOV is set). The moov carries what the fake ffprobe reads back: the frames a stitch piece
// asked for (plus FAKE_FRAME_SKEW) and the encoder's parameter sets (FAKE_PARAMS).
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('-version')) {
  process.stdout.write(`ffmpeg version ${process.env.FAKE_FFMPEG_BUILD ?? 'fake-1'}\n`);
  process.exit(0);
}
if (process.env.FAKE_FFMPEG_LOG) appendFileSync(process.env.FAKE_FFMPEG_LOG, `${JSON.stringify(args)}\n`);
const graph = args.join(' ');
const trim = /trim=start_frame=(\d+):end_frame=(\d+)/.exec(graph);
const fade = /trim=end_frame=(\d+)\[v\]/.exec(graph);
const frames = (trim ? Number(trim[2]) - Number(trim[1]) : fade ? Number(fade[1]) : 1) + Number(process.env.FAKE_FRAME_SKEW ?? 0);
const box = (type, payload) => {
  const body = Buffer.from(payload, 'latin1');
  const b = Buffer.alloc(8 + body.length);
  b.writeUInt32BE(8 + body.length, 0);
  b.write(type, 4, 'latin1');
  body.copy(b, 8);
  return b;
};
const content = { ftyp: 'isom', moov: `frames=${frames};params=${process.env.FAKE_PARAMS ?? 'x264'};`, mdat: 'x'.repeat(64) };
const order = process.env.FAKE_LATE_MOOV ? ['ftyp', 'mdat', 'moov'] : ['ftyp', 'moov', 'mdat'];
writeFileSync(args.at(-1), Buffer.concat(order.map((t) => box(t, content[t]))));
