import { describe, expect, it } from 'vitest';
import { parseRenderVideoInput, RenderJobError, renderVideoInputSchema } from '../src/index.js';
import { ep01Payload } from './fixtures.js';

const refused = (payload: unknown) => {
  try {
    parseRenderVideoInput(payload);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderJobError);
    expect((error as RenderJobError).retry).toBe(false);
    return (error as RenderJobError).field;
  }
  throw new Error('the payload was accepted');
};

describe('render.video contract (nuoikenh#99, design #37 §4)', () => {
  it('accepts ep01 as story.py built it', async () => {
    const payload = await ep01Payload();
    const input = parseRenderVideoInput(payload);
    expect(input.story.shots.map((s) => s.id)).toEqual(['mo-da', 'tren-thuyen', 'dem-ben-song', 'toan-canh-giza']);
    expect(input.story.total).toBeCloseTo(62.185, 3);
  });

  it('AC: a missing story, an unknown template or a pin that is not a sha256 fails without retry and names the field', async () => {
    const good = await ep01Payload();
    expect(refused({ ...good, story: undefined })).toBe('story');
    expect(refused({ ...good, template: 'canvas-landscape' })).toBe('template');
    expect(refused({ ...good, template: undefined })).toBe('template');
    expect(refused({ ...good, libraries: [{ ...good.libraries[0], sha256: 'abc' }] })).toBe('libraries.0.sha256');
    expect(refused({ ...good, libraries: [{ ...good.libraries[0], sha256: 'A'.repeat(64) }] })).toBe('libraries.0.sha256');
    expect(refused({ ...good, libraries: [] })).toBe('libraries');
    expect(refused({ ...good, libraries: undefined })).toBe('libraries');
    expect(refused({ ...good, libraries: [{ ...good.libraries[0], nicheId: 'pilot' }] })).toBe('libraries.0.nicheId');
    expect(refused({ ...good, mediaItemId: 'x' })).toBe('mediaItemId');
    expect(refused(null)).toBe('(payload)');
  });

  it('names the field inside the story', async () => {
    const good = await ep01Payload();
    const shots = good.story.shots;
    const withShot = (i: number, shot: object) => ({ ...good, story: { ...good.story, shots: shots.map((s, j) => (j === i ? shot : s)) } });
    expect(refused({ ...good, story: { ...good.story, shots: [] } })).toBe('story.shots');
    expect(refused(withShot(2, { ...shots[2], scene: { ...shots[2]!.scene, durationSec: 0 } }))).toBe('story.shots.2.scene.durationSec');
    expect(refused(withShot(1, { ...shots[1], scene: { ...shots[1]!.scene, timeline: [] } }))).toBe('story.shots.1.scene.timeline');
    expect(refused(withShot(1, { ...shots[1], start: shots[1]!.start + 1 }))).toBe('story.shots.1.start');
    expect(refused(withShot(0, { ...shots[0], start: 0.5 }))).toBe('story.shots.0.start');
    expect(refused(withShot(3, { ...shots[3], end: shots[3]!.start }))).toBe('story.shots.3.end');
    expect(refused(withShot(0, { ...shots[0], id: 'Mo Da' }))).toBe('story.shots.0.id');
    expect(refused({ ...good, story: { ...good.story, total: 181 } })).toBe('story.total');
  });

  it('keeps the scene fields the engine reads but the renderer does not', async () => {
    const good = await ep01Payload();
    const parsed = renderVideoInputSchema.parse(good);
    expect(parsed.story.shots[0]!.scene).toEqual(good.story.shots[0]!.scene);
  });
});
