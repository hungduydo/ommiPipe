import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RenderJobError, type TimedStory } from './contract.js';

/** Timeline items that are not motions of the library. */
const NOT_MOTIONS = new Set(['say']);

/** The library items one scene uses, each with the payload field that names it. */
export function libraryRefs(story: TimedStory): Array<{ field: string; kind: 'sets' | 'characters' | 'motions'; id: string }> {
  const refs: Array<{ field: string; kind: 'sets' | 'characters' | 'motions'; id: string }> = [];
  story.shots.forEach(({ scene }, i) => {
    const at = `story.shots.${i}.scene`;
    if (scene.set) refs.push({ field: `${at}.set`, kind: 'sets', id: scene.set });
    const actors = [...(scene.cast ?? []).map((a, j) => ({ a, f: `${at}.cast.${j}` })), ...(scene.character ? [{ a: scene.character, f: `${at}.character` }] : [])];
    for (const { a, f } of actors) {
      if (a.ref) refs.push({ field: `${f}.ref`, kind: 'characters', id: a.ref });
      if (a.action) refs.push({ field: `${f}.action`, kind: 'motions', id: a.action });
    }
    scene.timeline.forEach((item, j) => {
      if (!NOT_MOTIONS.has(item.type)) refs.push({ field: `${at}.timeline.${j}.type`, kind: 'motions', id: item.type });
    });
  });
  return refs;
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Every set, character and motion the story uses must be in the library the bundle carries. Until #65
 * serves the pinned niche library, that is the engine's own `public/library`. A missing item can never
 * render, so the job fails without retry and names the field.
 */
export function assertLibraryHas(story: TimedStory, libraryDir: string): void {
  for (const ref of libraryRefs(story)) {
    if (!SAFE_ID.test(ref.id) || !existsSync(join(libraryDir, ref.kind, `${ref.id}.json`))) {
      throw new RenderJobError(ref.field, `"${ref.id}" is not in the library (${ref.kind})`);
    }
  }
}
