import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { TimedStory } from './contract.js';

interface Manifest {
  name: string;
  total: number;
  xfade: number;
  shots: Array<{ file: string; start: number; end: number }>;
  narration: Array<{ start: number; end: number; text: string; audio?: string }>;
}

/**
 * The timed story of a scene directory the engine's `tools/story.py build` wrote (`manifest.json` plus one
 * scene file per shot), as the `render.video` payload carries it. The voice-over files of that tool are
 * local drafts (macOS `say`), so no `audioKey` is set: the Short carries the scene sound only.
 */
export async function storyFromSceneDir(dir: string): Promise<TimedStory> {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const shots = await Promise.all(
    manifest.shots.map(async (s) => ({
      // The file is NN-<id>; the id is what the payload names the shot by.
      id: basename(s.file).replace(/^\d+-/, ''),
      start: s.start,
      end: s.end,
      scene: JSON.parse(await readFile(join(dir, `${s.file}.json`), 'utf8')) as TimedStory['shots'][number]['scene'],
    })),
  );
  return {
    name: manifest.name,
    total: manifest.total,
    xfade: manifest.xfade,
    shots,
    narration: manifest.narration.map(({ start, end, text }) => ({ start, end, text })),
  };
}
