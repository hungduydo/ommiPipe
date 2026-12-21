import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStore, postImageProblems, RenderJobError, renderStillJob, toPostJpeg, type RenderStillDeps } from '../src/index.js';

export const QUOTE_PAYLOAD = () => ({
  mediaItemId: randomUUID(),
  templateCodeId: 'quote-card',
  templateVersion: 1,
  data: {
    quote: 'Day 25: we loaded the limestone blocks at Tura and sailed north to Giza with the morning wind.',
    attribution: 'Merer, inspector of a boat crew',
    context: 'The oldest known papyrus diary, about 2560 BC',
    source: 'Wadi al-Jarf papyri (Papyrus Jarf A and B)',
  },
  look: { version: 1, colors: { background: '#1f2a44', text: '#f7f1e3', accent: '#e0a43a' } },
  width: 1080,
  height: 1350,
  format: 'jpeg',
  quality: 90,
});

/** Stands in for Remotion: a PNG of the right size whose pixels depend on the props, as a drawing would. */
const fakeDraw = (calls: Array<{ composition: string; props: Record<string, unknown> }>, size = { width: 1080, height: 1350 }): RenderStillDeps['renderPng'] =>
  async (composition, props, out) => {
    calls.push({ composition, props });
    const shade = createHash('sha256').update(JSON.stringify(props)).digest()[0]!;
    await sharp({ create: { ...size, channels: 4, background: { r: shade, g: 40, b: 90, alpha: 1 } } }).png().toFile(out);
  };

let root: string;
let calls: Array<{ composition: string; props: Record<string, unknown> }>;
let deps: RenderStillDeps;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'render-still-'));
  calls = [];
  deps = { workDir: join(root, 'work'), store: new FileStore(join(root, 'store')), renderPng: fakeDraw(calls) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const refusedField = async (payload: unknown) => {
  const error = await renderStillJob(payload, deps).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(RenderJobError);
  expect((error as RenderJobError).retry).toBe(false);
  return (error as RenderJobError).field;
};

describe('render.still (nuoikenh#100, design #37 §4)', () => {
  it('AC: the quote card lands as a 1080×1350 sRGB JPEG under its sha256, and the result names key, sha256 and colour space', async () => {
    const payload = QUOTE_PAYLOAD();
    const out = await renderStillJob(payload, deps);
    expect(calls).toEqual([{ composition: 'quote-card-v1', props: { data: payload.data, look: payload.look } }]);
    const stored = await readFile(join(root, 'store', out.r2Key));
    const sha = createHash('sha256').update(stored).digest('hex');
    expect(out).toMatchObject({ r2Key: `drafts/media/${payload.mediaItemId}/${sha}.jpg`, sha256: sha, bytes: stored.length, width: 1080, height: 1350, mime: 'image/jpeg', colorSpace: 'srgb' });
    const meta = await sharp(stored).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1080, height: 1350, space: 'srgb', hasProfile: true, chromaSubsampling: '4:2:0', isProgressive: false });
    expect(meta.icc!.toString('latin1', 16, 20)).toBe('RGB ');
    expect(await readdir(deps.workDir)).toEqual([]);
  });

  it('AC: the same job twice gives the same sha256 (the encode is deterministic)', async () => {
    const payload = QUOTE_PAYLOAD();
    const a = await renderStillJob(payload, deps);
    const b = await renderStillJob(payload, deps);
    expect(b.sha256).toBe(a.sha256);
    expect(b.r2Key).toBe(a.r2Key);
    const other = await renderStillJob({ ...payload, data: { ...payload.data, quote: 'Another line.' } }, deps);
    expect(other.sha256).not.toBe(a.sha256);
  });

  it('AC: an unknown template id or version, or data that fails the schema, fails without retry and names the field', async () => {
    const good = QUOTE_PAYLOAD();
    expect(await refusedField({ ...good, templateCodeId: 'carousel' })).toBe('templateCodeId');
    expect(await refusedField({ ...good, templateCodeId: 'toString' })).toBe('templateCodeId');
    expect(await refusedField({ ...good, templateVersion: 2 })).toBe('templateVersion');
    expect(await refusedField({ ...good, templateVersion: 0 })).toBe('templateVersion');
    expect(await refusedField({ ...good, data: { ...good.data, quote: '' } })).toBe('data.quote');
    expect(await refusedField({ ...good, data: { ...good.data, quote: 'q'.repeat(241) } })).toBe('data.quote');
    expect(await refusedField({ ...good, data: { ...good.data, source: undefined } })).toBe('data.source');
    expect(await refusedField({ ...good, data: { ...good.data, attribution: 'two\nlines' } })).toBe('data.attribution');
    // Text and numbers only (D18): an image URL or any other field is refused.
    expect(await refusedField({ ...good, data: { ...good.data, imageUrl: 'https://example.com/a.jpg' } })).toBe('data');
    expect(await refusedField({ ...good, data: undefined })).toBe('data');
    expect(await refusedField({ ...good, look: { ...good.look, colors: { ...good.look.colors, accent: 'orange' } } })).toBe('look.colors.accent');
    expect(await refusedField({ ...good, width: 1080, height: 1080 })).toBe('width');
    expect(await refusedField({ ...good, format: 'png' })).toBe('format');
    expect(await refusedField({ ...good, quality: 100 })).toBe('quality');
    expect(await refusedField({ ...good, mediaItemId: 'x' })).toBe('mediaItemId');
    expect(calls).toEqual([]);
  });

  it('a drawing of the wrong size is not stored', async () => {
    deps.renderPng = fakeDraw(calls, { width: 1080, height: 1080 });
    await expect(renderStillJob(QUOTE_PAYLOAD(), deps)).rejects.toThrow(/size 1080×1080/);
    await expect(readdir(join(root, 'store'))).rejects.toThrow();
  });

  it('postImageProblems names what a file misses', async () => {
    const png = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#808080' } }).png().toBuffer();
    expect(await postImageProblems(await toPostJpeg(png, 90), 1080, 1350)).toEqual([]);
    expect(await postImageProblems(png, 1080, 1350)).toContain('format png');
    const untagged = await sharp(png).jpeg({ quality: 90 }).toBuffer();
    expect(await postImageProblems(untagged, 1080, 1350)).toEqual(['no RGB ICC profile']);
    const cmyk = await sharp(png).toColourspace('cmyk').jpeg().toBuffer();
    expect(await postImageProblems(cmyk, 1080, 1350)).toContain('colour space cmyk');
  });
});

// Keep the fixture for the container check in step with the tests.
it('the container check payload is the test payload', async () => {
  const fixture = JSON.parse(await readFile(new URL('./quote-card.payload.json', import.meta.url), 'utf8')) as ReturnType<typeof QUOTE_PAYLOAD>;
  expect({ ...fixture, mediaItemId: 'any' }).toEqual({ ...QUOTE_PAYLOAD(), mediaItemId: 'any' });
});
