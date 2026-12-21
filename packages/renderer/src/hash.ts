import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { LibraryPin, Scene } from './contract.js';

/** JSON with object keys sorted at every level, so the same value always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}

/**
 * Identity of the engine a bundle is made from: every file that decides a pixel (the code, the library
 * and the fonts) and the package manifest (which pins Remotion, so Chrome). Paths are in the hash, so a
 * renamed file changes it too. Written into the bundle when it is made (`engine.sha256`).
 */
export async function engineIdentity(engineDir: string): Promise<string> {
  const files = [
    join(engineDir, 'package.json'),
    ...(await filesUnder(join(engineDir, 'src'))),
    ...(await filesUnder(join(engineDir, 'public', 'library'))),
    ...(await filesUnder(join(engineDir, 'public', 'fonts'))),
  ].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(relative(engineDir, file).split(sep).join('/'));
    hash.update('\0');
    hash.update(await readFile(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** The settings a scene file is rendered with; part of its hash, so a change re-renders every scene. */
export const SCENE_RENDER_SETTINGS = { composition: 'CanvasScene', codec: 'h264', enforceAudioTrack: true } as const;

/**
 * What decides how a scene looks: the scene itself, the engine, the pinned libraries (sorted, so their
 * order in the payload does not matter) and the render settings. Equal hash → the cached file is reused.
 */
export function sceneHash(scene: Scene, engine: string, libraries: readonly LibraryPin[]): string {
  const pins = [...libraries].map((l) => `${l.nicheId}@${l.version}:${l.sha256}`).sort();
  return sha256(canonicalJson({ v: 1, engine, libraries: pins, settings: SCENE_RENDER_SETTINGS, scene }));
}
