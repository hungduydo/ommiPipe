import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { parseRenderStillInput, POST_IMAGE_SPEC, RenderJobError, refuse, renderStillOutputSchema, type RenderStillOutput } from './contract.js';
import { sha256 } from './hash.js';
import type { ObjectStore } from './store.js';
import { TEMPLATES, templateVersion } from './templates.js';

/** Draws one template composition to a PNG at its size. The default uses Remotion; tests may pass another. */
export type StillRenderer = (composition: string, props: Record<string, unknown>, out: string) => Promise<void>;

export interface RenderStillDeps {
  /** Scratch space for one job; cleared after it. */
  workDir: string;
  store: ObjectStore;
  renderPng: StillRenderer;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

/** A post image's key: under `drafts/` (the 30-day lifecycle) and named by its content, so a re-run lands on the same key. */
export const imageKey = (mediaItemId: string, sha: string) => `drafts/media/${mediaItemId}/${sha}.jpg`;

/** The templates bundle's renderer on Remotion: the composition at its own size, scale 1, PNG (lossless). */
export async function remotionStillRenderer(bundleDir: string): Promise<{ render: StillRenderer; close: () => Promise<void> }> {
  const { openBrowser, renderStill, selectComposition } = await import('@remotion/renderer');
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
  const render: StillRenderer = async (id, inputProps, output) => {
    browser ??= await openBrowser('chrome', { logLevel: 'error' });
    const composition = await selectComposition({ serveUrl: bundleDir, id, inputProps, puppeteerInstance: browser, logLevel: 'error' });
    await renderStill({ composition, serveUrl: bundleDir, output, inputProps, imageFormat: 'png', scale: 1, puppeteerInstance: browser, logLevel: 'error' });
  };
  return { render, close: async () => void (await browser?.close({ silent: true })) };
}

/**
 * The PNG as the platforms get it: baseline JPEG at the job's quality, 4:2:0, with the sRGB ICC profile
 * embedded (Facebook and Threads assume sRGB; a tagged file says so). libjpeg-turbo is deterministic,
 * so the same PNG always gives the same bytes.
 */
export async function toPostJpeg(png: Buffer, quality: number): Promise<Buffer> {
  return sharp(png).removeAlpha().jpeg({ quality, chromaSubsampling: '4:2:0', mozjpeg: false, progressive: false }).withIccProfile('srgb').toBuffer();
}

/** What the platforms need from the file: JPEG, the size, sRGB with the profile embedded. */
export async function postImageProblems(jpeg: Buffer, width: number, height: number): Promise<string[]> {
  const m = await sharp(jpeg).metadata();
  const iccSpace = m.icc && m.icc.length >= 20 ? m.icc.toString('latin1', 16, 20) : undefined;
  return [
    m.format !== 'jpeg' && `format ${m.format}`,
    (m.width !== width || m.height !== height) && `size ${m.width}×${m.height}`,
    m.space !== 'srgb' && `colour space ${m.space}`,
    (!m.hasProfile || iccSpace !== 'RGB ') && 'no RGB ICC profile',
  ].filter((p): p is string => typeof p === 'string');
}

/**
 * The `render.still` job (nuoikenh#100, design #37 §4): checks the payload and the template's data,
 * draws the template, encodes the post JPEG, checks it, and puts it in the store under its sha256.
 * A RenderJobError means the payload can never render: the caller fails the job without retry.
 */
export async function renderStillJob(payload: unknown, deps: RenderStillDeps): Promise<RenderStillOutput> {
  const now = deps.now ?? Date.now;
  const started = now();
  const input = parseRenderStillInput(payload);
  if (!Object.hasOwn(TEMPLATES, input.templateCodeId)) throw new RenderJobError('templateCodeId', `no template "${input.templateCodeId}"`);
  const template = templateVersion(input.templateCodeId, input.templateVersion);
  if (!template) throw new RenderJobError('templateVersion', `"${input.templateCodeId}" has no version ${input.templateVersion}`);
  if (!template.sizes.some(([w, h]) => w === input.width && h === input.height)) {
    throw new RenderJobError('width', `${input.templateCodeId} v${input.templateVersion} is not made for ${input.width}×${input.height}`);
  }
  const data = template.dataSchema.safeParse(input.data);
  if (!data.success) throw refuse('data', data.error);

  const work = join(deps.workDir, `${input.mediaItemId}-${randomUUID()}`);
  await mkdir(work, { recursive: true });
  try {
    const png = join(work, 'still.png');
    await deps.renderPng(template.composition, { data: data.data, look: input.look }, png);
    const jpeg = await toPostJpeg(await readFile(png), input.quality);
    const problems = await postImageProblems(jpeg, input.width, input.height);
    if (problems.length) throw new Error(`the post image misses the 1080×1350 JPEG sRGB spec: ${problems.join(', ')}`);
    const sha = sha256(jpeg);
    const file = join(work, 'still.jpg');
    await writeFile(file, jpeg);
    const key = imageKey(input.mediaItemId, sha);
    await deps.store.put(key, file, POST_IMAGE_SPEC.mime, sha);
    const out = renderStillOutputSchema.parse({
      r2Key: key,
      sha256: sha,
      bytes: jpeg.length,
      width: input.width,
      height: input.height,
      mime: POST_IMAGE_SPEC.mime,
      colorSpace: POST_IMAGE_SPEC.colorSpace,
      ms: now() - started,
    });
    deps.log?.('render.still done', { mediaItemId: input.mediaItemId, template: template.composition, r2Key: key, ms: out.ms });
    return out;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
