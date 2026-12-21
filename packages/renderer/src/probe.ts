import { open } from 'node:fs/promises';
import { run } from './process.js';

/**
 * The top-level boxes of an MP4 file, in order, with their offsets. `+faststart` puts `moov` (the index)
 * before `mdat` (the media), so a player can start before the whole file has arrived.
 */
export async function topLevelBoxes(path: string): Promise<Array<{ type: string; offset: number; size: number }>> {
  const file = await open(path, 'r');
  try {
    const { size: length } = await file.stat();
    const boxes: Array<{ type: string; offset: number; size: number }> = [];
    const header = Buffer.alloc(16);
    let offset = 0;
    while (offset + 8 <= length) {
      await file.read(header, 0, 16, offset);
      let size = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      else if (size === 0) size = length - offset;
      if (size < 8) throw new Error(`${path}: box "${type}" at ${offset} has size ${size}`);
      boxes.push({ type, offset, size });
      offset += size;
    }
    return boxes;
  } finally {
    await file.close();
  }
}

export async function isFaststart(path: string): Promise<boolean> {
  const types = (await topLevelBoxes(path)).map((b) => b.type);
  const moov = types.indexOf('moov');
  const mdat = types.indexOf('mdat');
  return moov >= 0 && mdat >= 0 && moov < mdat;
}

export interface Probe {
  durationSec: number;
  video: { codec: string; width: number; height: number; profile: string; pixFmt: string } | undefined;
  audio: { codec: string; sampleRate: number; channels: number } | undefined;
}

interface FfprobeJson {
  format?: { duration?: string };
  streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; profile?: string; pix_fmt?: string; sample_rate?: string; channels?: number }>;
}

/** What ffprobe says about the file's first video and audio streams. */
export async function probe(path: string, ffprobe = process.env.FFPROBE ?? 'ffprobe'): Promise<Probe> {
  const out = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,profile,pix_fmt,sample_rate,channels', '-of', 'json', path]);
  const json = JSON.parse(out) as FfprobeJson;
  const v = json.streams?.find((s) => s.codec_type === 'video');
  const a = json.streams?.find((s) => s.codec_type === 'audio');
  return {
    durationSec: Number(json.format?.duration ?? NaN),
    video: v && { codec: v.codec_name ?? '', width: v.width ?? 0, height: v.height ?? 0, profile: v.profile ?? '', pixFmt: v.pix_fmt ?? '' },
    audio: a && { codec: a.codec_name ?? '', sampleRate: Number(a.sample_rate ?? NaN), channels: a.channels ?? 0 },
  };
}

/** The first video stream's frame count (from the container, no decode) and its codec parameter sets (SPS and PPS for H.264). */
export async function videoStream(path: string, ffprobe = process.env.FFPROBE ?? 'ffprobe'): Promise<{ frames: number; extradata: string }> {
  const out = await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames,extradata', '-show_data', '-of', 'json', path]);
  const s = (JSON.parse(out) as { streams?: Array<{ nb_frames?: string; extradata?: string }> }).streams?.[0];
  const frames = Number(s?.nb_frames);
  if (!s || !Number.isInteger(frames) || frames < 1) throw new Error(`${path}: no video frame count`);
  return { frames, extradata: s.extradata ?? '' };
}
