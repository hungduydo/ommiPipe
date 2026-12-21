import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { engineDir } from '../src/bundle.js';
import { storyFromSceneDir } from '../src/story.js';

/** ep01 of the pilot niche: the engine's duong-di-khoi-da, 4 scenes, 62.2 s (the timed Short of the AC). */
export const EP01_DIR = join(engineDir(), 'scenes', 'duong-di-khoi-da');
export const LIBRARY_DIR = join(engineDir(), 'public', 'library');
export const PIN = { nicheId: randomUUID(), version: 3, sha256: 'a'.repeat(64) };

export async function ep01Payload() {
  return { mediaItemId: randomUUID(), template: 'canvas-short-1080x1920', story: await storyFromSceneDir(EP01_DIR), libraries: [PIN] };
}
