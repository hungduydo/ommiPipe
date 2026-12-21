import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SHORT_SPEC, type TimedStory } from './contract.js';
import { canonicalJson, sha256 } from './hash.js';
import { videoStream } from './probe.js';
import { run } from './process.js';

/**
 * The video encode of every piece of the Short (#51 spec: H.264 High, yuv420p, 30 fps). The pieces are
 * joined by stream copy, so they must share one encoder setup, down to the SPS and PPS: the piece keys
 * include these settings and the ffmpeg build, and `stitchShort` checks the parameter sets before joining.
 */
export const VIDEO_ENCODE = [
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(SHORT_SPEC.fps),
  '-video_track_timescale', '15360',
] as const;

/** The Short's audio (#51 spec): AAC 48 kHz stereo. It is mixed and encoded whole on every stitch (about a second). */
export const AUDIO_ENCODE = ['-c:a', 'aac', '-b:a', '160k', '-ar', String(SHORT_SPEC.audioRate), '-ac', '2'] as const;

/**
 * One piece of the Short's video, in frames.
 * - `middle`: frames [from, to) of a shot's own scene file, outside any cross-fade.
 * - `fade`: the cross-fade into `shot`, `frames` long: frames [from, from + frames) of the previous scene
 *   fading into the first `frames` of this one.
 */
export type Piece =
  | { kind: 'middle'; shot: number; from: number; to: number }
  | { kind: 'fade'; shot: number; from: number; frames: number };

/** The first frame at or after `seconds`: where xfade starts a cross-fade given that offset. */
export const frameAt = (seconds: number) => Math.max(0, Math.ceil(seconds * SHORT_SPEC.fps - 1e-6));

/**
 * The Short's video as pieces, as `tools/story.py render` joins the scenes: each shot starts at the frame
 * at or after its `start` and fades in over `xfade` seconds; the Short ends at `total`. The fade's blend
 * advances by frame from that first frame, as xfade's does to within less than one frame.
 *
 * @param sceneFrames the frame count of each shot's scene file
 */
export function stitchPlan(story: TimedStory, sceneFrames: readonly number[]): { pieces: Piece[]; frames: number } {
  const shots = story.shots;
  if (sceneFrames.length !== shots.length) throw new Error(`stitch: ${sceneFrames.length} scene files for ${shots.length} shots`);
  const fade = Math.round(story.xfade * SHORT_SPEC.fps);
  const first = shots.map((s) => frameAt(s.start));
  const last = shots.length - 1;
  const frames = Math.min(frameAt(story.total), first[last]! + sceneFrames[last]!);
  const pieces: Piece[] = [];
  shots.forEach((_, i) => {
    if (i > 0 && fade > 0) pieces.push({ kind: 'fade', shot: i, from: first[i]! - first[i - 1]!, frames: fade });
    const from = i > 0 ? fade : 0;
    const to = (i < last ? first[i + 1]! : frames) - first[i]!;
    if (to > from) pieces.push({ kind: 'middle', shot: i, from, to });
  });
  return { pieces, frames };
}

export const pieceFrames = (p: Piece) => (p.kind === 'middle' ? p.to - p.from : p.frames);

/** The ffmpeg arguments that encode one piece from the scene files (frame-exact: trim counts decoded frames). */
export function pieceArgs(piece: Piece, scenes: readonly string[], out: string): string[] {
  const head = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (piece.kind === 'middle') {
    return [...head, '-i', scenes[piece.shot]!, '-an', '-vf', `trim=start_frame=${piece.from}:end_frame=${piece.to},setpts=PTS-STARTPTS`, ...VIDEO_ENCODE, out];
  }
  const n = piece.frames;
  const graph = [
    // The previous scene from `from`, its last frame held if it ends inside the fade.
    `[0:v]trim=start_frame=${piece.from},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=${n},trim=end_frame=${n}[a]`,
    `[1:v]trim=end_frame=${n},setpts=PTS-STARTPTS[b]`,
    `[a][b]xfade=transition=fade:duration=${n / SHORT_SPEC.fps}:offset=0,trim=end_frame=${n}[v]`,
  ];
  return [...head, '-i', scenes[piece.shot - 1]!, '-i', scenes[piece.shot]!, '-filter_complex', graph.join(';'), '-map', '[v]', '-an', ...VIDEO_ENCODE, out];
}

/** A piece's cache key: its scenes (by hash), its frames, the encode and the ffmpeg build. */
export function pieceKey(piece: Piece, hashes: readonly string[], ffmpegBuild: string): string {
  const scenes = piece.kind === 'middle' ? [hashes[piece.shot]] : [hashes[piece.shot - 1], hashes[piece.shot]];
  return sha256(canonicalJson({ v: 1, piece, scenes, encode: VIDEO_ENCODE, ffmpeg: ffmpegBuild }));
}

/**
 * The ffmpeg arguments that join the pieces (concat list, stream copy) with the audio: a cross-fade
 * (acrossfade) of the scene sound at each shot's start, then the voice-over lines mixed in at their times
 * over the scene sound at half volume, as `tools/story.py render` does.
 *
 * @param list the concat demuxer's list of piece files
 * @param scenes one encoded file per shot, in order (for their sound)
 * @param voice one audio file per narration line that has one, with its start in seconds
 */
export function muxArgs(story: TimedStory, list: string, scenes: readonly string[], voice: ReadonlyArray<{ file: string; start: number }>, out: string): string[] {
  if (scenes.length !== story.shots.length) throw new Error(`stitch: ${scenes.length} scene files for ${story.shots.length} shots`);
  const inputs = [...scenes, ...voice.map((v) => v.file)].flatMap((file) => ['-i', file]);
  const graph: string[] = [];
  let audio = '[1:a]';
  for (let i = 1; i < scenes.length; i += 1) {
    graph.push(`${audio}[${i + 1}:a]acrossfade=d=${story.xfade}[a${i}]`);
    audio = `[a${i}]`;
  }
  const lines = voice.map((v, j) => {
    const ms = Math.round(v.start * 1000);
    graph.push(`[${scenes.length + 1 + j}:a]adelay=${ms}|${ms},volume=1.25[n${j}]`);
    return `[n${j}]`;
  });
  graph.push(`${audio}volume=0.5[bed]`);
  graph.push(`[bed]${lines.join('')}amix=inputs=${lines.length + 1}:duration=first:normalize=0,aresample=${SHORT_SPEC.audioRate}[aout]`);
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'concat', '-safe', '0', '-i', list,
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', ...AUDIO_ENCODE,
    '-movflags', '+faststart',
    '-t', story.total.toFixed(3),
    out,
  ];
}

export interface StitchDeps {
  ffmpeg: string;
  ffprobe?: string;
  /** The piece cache: `<pieceDir>/<key>.mp4`. Next to the scene cache, on the same volume. */
  pieceDir: string;
  workDir: string;
}

/**
 * Joins the scene files into the Short at `out`. A piece the cache has is reused: an unchanged story
 * re-encodes nothing and only mixes the sound and copies the video, and a changed scene re-encodes its
 * own middle and the fades next to it. Returns how many pieces were encoded.
 */
export async function stitchShort(
  story: TimedStory,
  scenes: readonly string[],
  hashes: readonly string[],
  voice: ReadonlyArray<{ file: string; start: number }>,
  out: string,
  deps: StitchDeps,
): Promise<{ encoded: number; pieces: number }> {
  const build = (await run(deps.ffmpeg, ['-hide_banner', '-version'])).split('\n')[0]!.trim();
  const sceneFrames = await Promise.all(scenes.map(async (file) => (await videoStream(file, deps.ffprobe)).frames));
  const { pieces } = stitchPlan(story, sceneFrames);
  await mkdir(deps.pieceDir, { recursive: true });
  let encoded = 0;
  const files: string[] = [];
  for (const piece of pieces) {
    const file = join(deps.pieceDir, `${pieceKey(piece, hashes, build)}.mp4`);
    if (!existsSync(file)) {
      // Into the cache by rename only when complete and checked, as the scenes are.
      const part = join(deps.pieceDir, `.${randomUUID()}.mp4`);
      try {
        await run(deps.ffmpeg, pieceArgs(piece, scenes, part));
        const got = (await videoStream(part, deps.ffprobe)).frames;
        if (got !== pieceFrames(piece)) throw new Error(`stitch: ${piece.kind} of shot ${piece.shot} has ${got} frames, want ${pieceFrames(piece)}`);
        await rename(part, file);
      } finally {
        await rm(part, { force: true });
      }
      encoded += 1;
    }
    files.push(file);
  }
  // Stream copy keeps the first piece's SPS and PPS: every piece must have the same ones.
  const sets = new Set(await Promise.all(files.map(async (f) => (await videoStream(f, deps.ffprobe)).extradata)));
  if (sets.size !== 1) throw new Error(`stitch: the pieces have ${sets.size} different H.264 parameter sets`);
  const list = join(deps.workDir, 'pieces.txt');
  await writeFile(list, files.map((f) => `file '${f.replaceAll("'", "'\\''")}'\n`).join(''));
  await run(deps.ffmpeg, muxArgs(story, list, scenes, voice, out));
  return { encoded, pieces: pieces.length };
}
