import { describe, expect, it } from 'vitest';
import { parseRenderVideoInput, stitchArgs } from '../src/index.js';
import { ep01Payload } from './fixtures.js';

const graphOf = (args: string[]) => args[args.indexOf('-filter_complex') + 1]!.split(';');

describe('stitch (as tools/story.py render joins the scenes)', () => {
  it('cross-fades each scene in at its start, mixes the voice at its times, and encodes to the #51 spec', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const scenes = ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4'];
    const args = stitchArgs(story, scenes, [{ file: 'vo-0.wav', start: 0.3 }, { file: 'vo-5.wav', start: 20.125 }], 'out.mp4');
    expect(args.filter((_, i) => args[i - 1] === '-i')).toEqual([...scenes, 'vo-0.wav', 'vo-5.wav']);
    expect(graphOf(args)).toEqual([
      `[0:v][1:v]xfade=transition=fade:duration=0.5:offset=${story.shots[1]!.start.toFixed(3)}[v1]`,
      '[0:a][1:a]acrossfade=d=0.5[a1]',
      `[v1][2:v]xfade=transition=fade:duration=0.5:offset=${story.shots[2]!.start.toFixed(3)}[v2]`,
      '[a1][2:a]acrossfade=d=0.5[a2]',
      `[v2][3:v]xfade=transition=fade:duration=0.5:offset=${story.shots[3]!.start.toFixed(3)}[v3]`,
      '[a2][3:a]acrossfade=d=0.5[a3]',
      '[4:a]adelay=300|300,volume=1.25[n0]',
      '[5:a]adelay=20125|20125,volume=1.25[n1]',
      '[a3]volume=0.5[bed]',
      '[bed][n0][n1]amix=inputs=3:duration=first:normalize=0,aresample=48000[aout]',
    ]);
    const tail = args.join(' ');
    expect(tail).toContain('-map [v3] -map [aout]');
    expect(tail).toContain('-c:v libx264');
    expect(tail).toContain('-pix_fmt yuv420p');
    expect(tail).toContain('-c:a aac');
    expect(tail).toContain('-ar 48000');
    expect(tail).toContain('-movflags +faststart');
    expect(tail.endsWith(`-t ${story.total.toFixed(3)} out.mp4`)).toBe(true);
  });

  it('one scene and no voice: the scene sound alone, no cross-fade', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const one = { ...story, shots: story.shots.slice(0, 1) };
    const args = stitchArgs(one, ['s1.mp4'], [], 'out.mp4');
    expect(graphOf(args)).toEqual(['[0:a]volume=0.5[bed]', '[bed]amix=inputs=1:duration=first:normalize=0,aresample=48000[aout]', '[0:v]null[vout]']);
    expect(args.join(' ')).toContain('-map [vout] -map [aout]');
  });

  it('refuses a scene list that does not match the shots', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    expect(() => stitchArgs(story, ['s1.mp4'], [], 'out.mp4')).toThrow(/1 scene files for 4 shots/);
  });
});
