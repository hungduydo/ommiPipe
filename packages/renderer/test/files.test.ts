import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertLibraryHas, FileStore, isFaststart, libraryRefs, parseRenderVideoInput, RenderJobError, topLevelBoxes, videoKey } from '../src/index.js';
import { ep01Payload, LIBRARY_DIR } from './fixtures.js';

/** An MP4-shaped file: boxes of the given types and payload sizes, 32-bit headers (or 64-bit for 'big'). */
type Box = readonly [type: string, payload: number] | readonly ['big', type: string, payload: number];

/** An MP4-shaped file: boxes of the given types and payload sizes, 32-bit headers (64-bit for 'big'). */
function mp4(boxes: readonly Box[]): Buffer {
  return Buffer.concat(
    boxes.map((b) => {
      const big = b.length === 3;
      const type = big ? b[1] : b[0];
      const n = big ? b[2] : b[1];
      const head = Buffer.alloc(big ? 16 : 8);
      head.writeUInt32BE(big ? 1 : 8 + n, 0);
      head.write(type, 4, 'latin1');
      if (big) head.writeBigUInt64BE(BigInt(16 + n), 8);
      return Buffer.concat([head, Buffer.alloc(n)]);
    }),
  );
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'renderer-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('faststart (moov before mdat, #51)', () => {
  it('reads the top-level boxes, 32- and 64-bit sizes', async () => {
    const file = join(dir, 'a.mp4');
    await writeFile(file, mp4([['ftyp', 16], ['moov', 40], ['big', 'mdat', 100]]));
    expect(await topLevelBoxes(file)).toEqual([
      { type: 'ftyp', offset: 0, size: 24 },
      { type: 'moov', offset: 24, size: 48 },
      { type: 'mdat', offset: 72, size: 116 },
    ]);
    expect(await isFaststart(file)).toBe(true);
  });

  it('moov after mdat, or either missing, is not faststart', async () => {
    for (const [name, boxes] of [
      ['late', [['ftyp', 16], ['mdat', 100], ['moov', 40]]],
      ['no-moov', [['ftyp', 16], ['mdat', 100]]],
      ['no-mdat', [['ftyp', 16], ['moov', 40]]],
    ] as const) {
      const file = join(dir, `${name}.mp4`);
      await writeFile(file, mp4(boxes));
      expect(await isFaststart(file), name).toBe(false);
    }
  });

  it('a broken box size is an error, not a guess', async () => {
    const file = join(dir, 'broken.mp4');
    const bad = mp4([['ftyp', 16]]);
    bad.writeUInt32BE(4, 0);
    await writeFile(file, bad);
    await expect(isFaststart(file)).rejects.toThrow(/size 4/);
  });
});

describe('the library check (until #65 serves the pinned library)', () => {
  it('lists every set, character and motion ep01 uses, with its field', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const refs = libraryRefs(story);
    expect(refs).toContainEqual({ field: 'story.shots.0.scene.set', kind: 'sets', id: 'tura-quarry-dawn' });
    expect(refs).toContainEqual({ field: 'story.shots.0.scene.cast.0.ref', kind: 'characters', id: 'ahmose' });
    expect(refs.filter((r) => r.kind === 'motions').map((r) => r.id)).toContain('hammer');
    expect(() => assertLibraryHas(story, LIBRARY_DIR)).not.toThrow();
  });

  it('an item the library does not have fails without retry and names the field', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const shot = story.shots[1]!;
    const cases: Array<[object, string]> = [
      [{ ...shot.scene, set: 'mars-base' }, 'story.shots.1.scene.set'],
      [{ ...shot.scene, cast: [{ ...shot.scene.cast![0], ref: 'nobody' }] }, 'story.shots.1.scene.cast.0.ref'],
      [{ ...shot.scene, timeline: [{ type: 'moonwalk', start: 0, end: 1 }] }, 'story.shots.1.scene.timeline.0.type'],
      [{ ...shot.scene, set: '../../package' }, 'story.shots.1.scene.set'],
    ];
    for (const [scene, field] of cases) {
      const bad = { ...story, shots: story.shots.map((s, i) => (i === 1 ? { ...s, scene } : s)) } as typeof story;
      let error: unknown;
      try {
        assertLibraryHas(bad, LIBRARY_DIR);
      } catch (e) {
        error = e;
      }
      expect(error, field).toBeInstanceOf(RenderJobError);
      expect((error as RenderJobError).field).toBe(field);
    }
  });
});

describe('FileStore', () => {
  it('puts and gets by key, under drafts/ for a render', async () => {
    const store = new FileStore(join(dir, 'store'));
    const src = join(dir, 'src.bin');
    await writeFile(src, 'video');
    const key = videoKey('8f2b6f1e-3c1a-4b8e-9d3e-2a1f0c9b7e6d');
    expect(key).toBe('drafts/media/8f2b6f1e-3c1a-4b8e-9d3e-2a1f0c9b7e6d/short.mp4');
    await store.put(key, src, 'video/mp4');
    await store.get(key, join(dir, 'back.bin'));
    expect(await readFile(join(dir, 'back.bin'), 'utf8')).toBe('video');
  });

  it('refuses a key that is empty, absolute or climbs out', async () => {
    const store = new FileStore(join(dir, 'store'));
    for (const key of ['', '/etc/passwd', '../x', 'a/../../x', 'a//b', 'a/./b', 'a b']) {
      await expect(store.get(key, join(dir, 'x')), key).rejects.toThrow(/key/);
    }
  });
});
