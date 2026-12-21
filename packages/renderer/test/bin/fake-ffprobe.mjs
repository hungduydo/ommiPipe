#!/usr/bin/env node
// Stands in for ffprobe in the unit tests: prints FAKE_PROBE (JSON), or a Short that meets the #51 spec.
const spec = {
  format: { duration: process.env.FAKE_DURATION ?? '62.185' },
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, profile: 'High', pix_fmt: 'yuv420p' },
    { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
  ],
};
process.stdout.write(process.env.FAKE_PROBE ?? JSON.stringify(spec));
