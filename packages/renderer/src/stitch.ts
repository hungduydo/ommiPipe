import type { TimedStory } from './contract.js';

/**
 * Encoder settings of the finished Short, to the #51 spec: H.264 High, yuv420p, AAC 48 kHz stereo, and
 * the moov atom first (+faststart). `veryfast` keeps the stitch of a 62 s Short within the 15 s budget
 * on 3 cores (the scenes themselves are already encoded once by Remotion); the platforms re-encode anyway.
 */
export const STITCH_ENCODE = [
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30',
  '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
  '-movflags', '+faststart',
] as const;

/**
 * The ffmpeg arguments that join the scene files into the Short, as the engine's `tools/story.py render`
 * does: a video cross-fade (xfade) and an audio cross-fade (acrossfade) at each shot's start, then the
 * voice-over lines mixed in at their times over the scene sound at half volume.
 *
 * @param scenes one encoded file per shot, in order
 * @param voice one audio file per narration line that has one, with its start in seconds
 */
export function stitchArgs(story: TimedStory, scenes: readonly string[], voice: ReadonlyArray<{ file: string; start: number }>, out: string): string[] {
  if (scenes.length !== story.shots.length) throw new Error(`stitch: ${scenes.length} scene files for ${story.shots.length} shots`);
  const inputs = [...scenes, ...voice.map((v) => v.file)].flatMap((file) => ['-i', file]);
  const graph: string[] = [];
  let video = '[0:v]';
  let audio = '[0:a]';
  for (let i = 1; i < scenes.length; i += 1) {
    const offset = story.shots[i]!.start.toFixed(3);
    graph.push(`${video}[${i}:v]xfade=transition=fade:duration=${story.xfade}:offset=${offset}[v${i}]`);
    graph.push(`${audio}[${i}:a]acrossfade=d=${story.xfade}[a${i}]`);
    video = `[v${i}]`;
    audio = `[a${i}]`;
  }
  const lines = voice.map((v, j) => {
    const ms = Math.round(v.start * 1000);
    graph.push(`[${scenes.length + j}:a]adelay=${ms}|${ms},volume=1.25[n${j}]`);
    return `[n${j}]`;
  });
  graph.push(`${audio}volume=0.5[bed]`);
  graph.push(`[bed]${lines.join('')}amix=inputs=${lines.length + 1}:duration=first:normalize=0,aresample=48000[aout]`);
  if (scenes.length === 1) graph.push(`${video}null[vout]`);
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-map', scenes.length === 1 ? '[vout]' : video, '-map', '[aout]',
    ...STITCH_ENCODE,
    '-t', story.total.toFixed(3),
    out,
  ];
}
