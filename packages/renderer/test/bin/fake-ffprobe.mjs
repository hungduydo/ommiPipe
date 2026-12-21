#!/usr/bin/env node
// Stands in for ffprobe in the unit tests. For a stream query (frames and parameter sets) it reads them
// from the file: a fake scene ("scene <durationSec>") has its seconds at 30 fps, a fake-ffmpeg file has
// them in its moov. Otherwise it prints FAKE_PROBE (JSON), or a Short that meets the #51 spec.
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('stream=nb_frames,extradata')) {
  const text = readFileSync(args.at(-1)).toString('latin1');
  const scene = /^scene (\S+)/.exec(text);
  const frames = scene ? Math.round(Number(scene[1]) * 30) : Number(/frames=(-?\d+);/.exec(text)?.[1]);
  const extradata = scene ? '' : (/params=([^;]*);/.exec(text)?.[1] ?? '');
  process.stdout.write(JSON.stringify({ streams: [{ nb_frames: String(frames), extradata }] }));
  process.exit(0);
}
const spec = {
  format: { duration: process.env.FAKE_DURATION ?? '62.185' },
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, profile: 'High', pix_fmt: 'yuv420p' },
    { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
  ],
};
process.stdout.write(process.env.FAKE_PROBE ?? JSON.stringify(spec));
