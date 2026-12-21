import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJson, engineIdentity, parseRenderVideoInput, sceneHash } from '../src/index.js';
import { ep01Payload, PIN } from './fixtures.js';

describe('scene hashes (the scene cache, nuoikenh#99)', () => {
  it('canonical JSON ignores key order at every level, not array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, 1] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });

  it('a scene hash changes with the scene, the engine and the pins, and only with them', async () => {
    const { story } = parseRenderVideoInput(await ep01Payload());
    const scene = story.shots[0]!.scene;
    const engine = 'e'.repeat(64);
    const h = sceneHash(scene, engine, [PIN]);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(sceneHash(JSON.parse(JSON.stringify(scene)), engine, [PIN])).toBe(h);
    expect(sceneHash({ ...scene, durationSec: scene.durationSec + 0.001 }, engine, [PIN])).not.toBe(h);
    expect(sceneHash(scene, 'f'.repeat(64), [PIN])).not.toBe(h);
    expect(sceneHash(scene, engine, [{ ...PIN, version: PIN.version + 1 }])).not.toBe(h);
    expect(sceneHash(scene, engine, [{ ...PIN, sha256: 'b'.repeat(64) }])).not.toBe(h);
    // The order of the pins in the payload does not matter.
    const other = { ...PIN, nicheId: '00000000-0000-4000-8000-000000000000' };
    expect(sceneHash(scene, engine, [PIN, other])).toBe(sceneHash(scene, engine, [other, PIN]));
    // Each ep01 scene hashes differently.
    expect(new Set(story.shots.map((s) => sceneHash(s.scene, engine, [PIN]))).size).toBe(4);
  });

  it('the engine identity covers the code, the library, the fonts and the manifest, by path and content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'engine-'));
    try {
      for (const d of ['src/canvas', 'public/library/sets', 'public/fonts', 'public/vo']) await mkdir(join(dir, d), { recursive: true });
      await writeFile(join(dir, 'package.json'), '{"dependencies":{"remotion":"4.0.548"}}');
      await writeFile(join(dir, 'src/canvas/a.ts'), 'export const a = 1;');
      await writeFile(join(dir, 'public/library/sets/s.json'), '{}');
      await writeFile(join(dir, 'public/fonts/f.ttf'), 'font');
      const base = await engineIdentity(dir);
      expect(await engineIdentity(dir)).toBe(base);
      // A draft voice file is not part of the engine.
      await writeFile(join(dir, 'public/vo/x.wav'), 'vo');
      expect(await engineIdentity(dir)).toBe(base);
      for (const [file, text] of [
        ['src/canvas/a.ts', 'export const a = 2;'],
        ['public/library/sets/s.json', '{"x":1}'],
        ['public/fonts/f.ttf', 'font2'],
        ['package.json', '{"dependencies":{"remotion":"4.0.549"}}'],
      ] as const) {
        const before = await engineIdentity(dir);
        await writeFile(join(dir, file), text);
        expect(await engineIdentity(dir), file).not.toBe(before);
      }
      const before = await engineIdentity(dir);
      await writeFile(join(dir, 'src/canvas/b.ts'), 'export const a = 2;');
      await rm(join(dir, 'src/canvas/a.ts'));
      expect(await engineIdentity(dir), 'a rename').not.toBe(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
