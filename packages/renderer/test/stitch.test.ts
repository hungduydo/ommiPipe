import { describe, expect, it } from 'vitest';
import { frameAt, muxArgs, parseRenderVideoInput, pieceArgs, pieceKey, stitchPlan, VIDEO_ENCODE } from '../src/index.js';
import { ep01Payload } from './fixtures.js';

const graphOf = (args: string[]) => args[args.indexOf('-filter_complex') + 1]!.split(';');
// ep01's scene files at 30 fps: round(durationSec × 30) frames each.
const EP01_FRAMES = [524, 480, 676, 231];

describe('stitch plan (as tools/story.py render joins the scenes)', () => {
  it("ep01: each shot starts at the frame at or after its start, fades in over 15 frames, and the Short ends at its total", async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    expect(story.shots.map((s) => frameAt(s.start))).toEqual([0, 510, 975, 1635]);
    const { pieces, frames } = stitchPlan(story, EP01_FRAMES);
    expect(pieces).toEqual([
      { kind: 'middle', shot: 0, from: 0, to: 510 },
      { kind: 'fade', shot: 1, from: 510, frames: 15 },
      { kind: 'middle', shot: 1, from: 15, to: 465 },
      { kind: 'fade', shot: 2, from: 465, frames: 15 },
      { kind: 'middle', shot: 2, from: 15, to: 660 },
      { kind: 'fade', shot: 3, from: 660, frames: 15 },
      { kind: 'middle', shot: 3, from: 15, to: 231 },
    ]);
    // 62.185 s: frames 0…1865, the last at 62.167 s.
    expect(frames).toBe(1866);
    expect(pieces.reduce((n, p) => n + (p.kind === 'middle' ? p.to - p.from : p.frames), 0)).toBe(frames);
  });

  it('a short last scene ends the Short early; no cross-fade means no fade pieces; one shot is one piece', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    expect(stitchPlan(story, [524, 480, 676, 200]).frames).toBe(1835);
    expect(stitchPlan({ ...story, xfade: 0 }, EP01_FRAMES).pieces.map((p) => [p.kind, p.shot, p.kind === 'middle' ? p.from : -1])).toEqual([
      ['middle', 0, 0], ['middle', 1, 0], ['middle', 2, 0], ['middle', 3, 0],
    ]);
    const one = { ...story, total: 10, shots: story.shots.slice(0, 1) };
    expect(stitchPlan(one, [524]).pieces).toEqual([{ kind: 'middle', shot: 0, from: 0, to: 300 }]);
    expect(() => stitchPlan(story, [524])).toThrow(/1 scene files for 4 shots/);
  });

  it('a middle trims its own scene by frame; a fade blends the previous scene from its frame into this one, holding a last frame', () => {
    const scenes = ['s0.mp4', 's1.mp4'];
    const middle = pieceArgs({ kind: 'middle', shot: 1, from: 15, to: 465 }, scenes, 'm.mp4');
    expect(middle.filter((_, i) => middle[i - 1] === '-i')).toEqual(['s1.mp4']);
    expect(middle.join(' ')).toContain('-an -vf trim=start_frame=15:end_frame=465,setpts=PTS-STARTPTS');
    expect(middle.join(' ')).toContain(`${VIDEO_ENCODE.join(' ')} m.mp4`);
    const fade = pieceArgs({ kind: 'fade', shot: 1, from: 510, frames: 15 }, scenes, 'f.mp4');
    expect(fade.filter((_, i) => fade[i - 1] === '-i')).toEqual(['s0.mp4', 's1.mp4']);
    expect(graphOf(fade)).toEqual([
      '[0:v]trim=start_frame=510,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=15,trim=end_frame=15[a]',
      '[1:v]trim=end_frame=15,setpts=PTS-STARTPTS[b]',
      '[a][b]xfade=transition=fade:duration=0.5:offset=0,trim=end_frame=15[v]',
    ]);
    expect(fade.join(' ')).toContain(`-map [v] -an ${VIDEO_ENCODE.join(' ')} f.mp4`);
  });

  it('a piece key changes with its scenes, its frames and the ffmpeg build, and with nothing else', () => {
    const hashes = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
    const fade = { kind: 'fade', shot: 1, from: 510, frames: 15 } as const;
    const key = pieceKey(fade, hashes, 'ffmpeg version 5.1.8');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(pieceKey(fade, [...hashes.slice(0, 2), 'd'.repeat(64)], 'ffmpeg version 5.1.8')).toBe(key);
    expect(pieceKey(fade, ['d'.repeat(64), ...hashes.slice(1)], 'ffmpeg version 5.1.8')).not.toBe(key);
    expect(pieceKey(fade, [hashes[0]!, 'd'.repeat(64), hashes[2]!], 'ffmpeg version 5.1.8')).not.toBe(key);
    expect(pieceKey({ ...fade, from: 511 }, hashes, 'ffmpeg version 5.1.8')).not.toBe(key);
    expect(pieceKey(fade, hashes, 'ffmpeg version 5.1.9')).not.toBe(key);
    expect(pieceKey({ kind: 'middle', shot: 1, from: 15, to: 465 }, hashes, 'b')).not.toBe(pieceKey({ kind: 'middle', shot: 2, from: 15, to: 465 }, hashes, 'b'));
  });
});

describe('stitch mux', () => {
  it('copies the pieces, cross-fades the scene sound at each start, mixes the voice at its times, and encodes the audio to the #51 spec', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const scenes = ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4'];
    const args = muxArgs(story, 'pieces.txt', scenes, [{ file: 'vo-0.wav', start: 0.3 }, { file: 'vo-5.wav', start: 20.125 }], 'out.mp4');
    expect(args.join(' ')).toContain('-f concat -safe 0 -i pieces.txt');
    expect(args.filter((_, i) => args[i - 1] === '-i')).toEqual(['pieces.txt', ...scenes, 'vo-0.wav', 'vo-5.wav']);
    expect(graphOf(args)).toEqual([
      '[1:a][2:a]acrossfade=d=0.5[a1]',
      '[a1][3:a]acrossfade=d=0.5[a2]',
      '[a2][4:a]acrossfade=d=0.5[a3]',
      '[5:a]adelay=300|300,volume=1.25[n0]',
      '[6:a]adelay=20125|20125,volume=1.25[n1]',
      '[a3]volume=0.5[bed]',
      '[bed][n0][n1]amix=inputs=3:duration=first:normalize=0,aresample=48000[aout]',
    ]);
    const tail = args.join(' ');
    expect(tail).toContain('-map 0:v -map [aout] -c:v copy -c:a aac -b:a 160k -ar 48000 -ac 2 -movflags +faststart');
    expect(tail.endsWith(`-t ${story.total.toFixed(3)} out.mp4`)).toBe(true);
  });

  it('one scene and no voice: the scene sound alone', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const one = { ...story, shots: story.shots.slice(0, 1) };
    expect(graphOf(muxArgs(one, 'p.txt', ['s1.mp4'], [], 'out.mp4'))).toEqual(['[1:a]volume=0.5[bed]', '[bed]amix=inputs=1:duration=first:normalize=0,aresample=48000[aout]']);
    expect(() => muxArgs(story, 'p.txt', ['s1.mp4'], [], 'out.mp4')).toThrow(/1 scene files for 4 shots/);
  });
});
