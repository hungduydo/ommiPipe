import { z } from 'zod';

/**
 * The `render.video` job contract (design #37 §4, nuoikenh#99). Validated with zod on both sides: the
 * dispatcher (#37/#66) before it enqueues, the renderer before it renders.
 *
 * The story is the timed story: what `script.adapt` → `check_story` → TTS produce (#66), one scene per
 * shot with its times, the same shape as the engine's `tools/story.py build` output (manifest plus the
 * scene files). The voice-over is optional here: a narration line names its audio in the object store
 * (`audioKey`) once the TTS provider is wired (#35, #56); without it the Short carries the scene sound only.
 */

/** The video templates this renderer can make. A Short is the engine's CanvasScene at 1080×1920, 30 fps. */
export const VIDEO_TEMPLATES = ['canvas-short-1080x1920'] as const;
export type VideoTemplate = (typeof VIDEO_TEMPLATES)[number];

/** Output spec of #51 (Shorts on YouTube, Facebook Reels and Threads): what media.validate checks too. */
export const SHORT_SPEC = { width: 1080, height: 1920, fps: 30, videoCodec: 'h264', audioCodec: 'aac', audioRate: 48_000, maxDurationSec: 180 } as const;

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'must be a sha256: 64 lowercase hex characters');
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a lowercase slug');
const seconds = z.number().finite().min(0);

/** A scene of the engine (CanvasScene props). Only what the renderer reads is checked; the rest is the engine's. */
export const sceneSchema = z.looseObject({
  durationSec: z.number().finite().positive().max(SHORT_SPEC.maxDurationSec),
  timeline: z.array(z.looseObject({ type: z.string().min(1), start: seconds, end: seconds })).min(1),
  set: z.string().min(1).optional(),
  cast: z.array(z.looseObject({ ref: z.string().min(1).optional(), action: z.string().min(1).optional() })).optional(),
  character: z.looseObject({ ref: z.string().min(1).optional(), action: z.string().min(1).optional() }).optional(),
});
export type Scene = z.infer<typeof sceneSchema>;

export const timedStorySchema = z
  .object({
    name: slug,
    /** Length of the finished Short in seconds. */
    total: z.number().finite().positive().max(SHORT_SPEC.maxDurationSec),
    /** Cross-fade between two scenes, in seconds. */
    xfade: z.number().finite().min(0).max(2),
    /** In order. A scene starts at `start` on the Short's clock; every scene but the last runs `xfade` past `end`. */
    shots: z.array(z.object({ id: slug, start: seconds, end: seconds, scene: sceneSchema })).min(1).max(30),
    narration: z.array(
      z.object({ start: seconds, end: seconds, text: z.string(), audioKey: z.string().min(1).optional() }),
    ),
  })
  .superRefine((story, ctx) => {
    story.shots.forEach((shot, i) => {
      if (shot.end <= shot.start) ctx.addIssue({ code: 'custom', path: ['shots', i, 'end'], message: 'must be after start' });
      if (i > 0 && shot.start !== story.shots[i - 1]!.end) {
        ctx.addIssue({ code: 'custom', path: ['shots', i, 'start'], message: "must equal the previous shot's end" });
      }
    });
    if (story.shots[0] && story.shots[0].start !== 0) ctx.addIssue({ code: 'custom', path: ['shots', 0, 'start'], message: 'must be 0' });
  });
export type TimedStory = z.infer<typeof timedStorySchema>;

/** A pinned version of a niche's character library (#65). Checked by shape here; #65 resolves it. */
export const libraryPinSchema = z.object({ nicheId: z.uuid(), version: z.number().int().positive(), sha256: sha256Hex });
export type LibraryPin = z.infer<typeof libraryPinSchema>;

export const renderVideoInputSchema = z.object({
  mediaItemId: z.uuid(),
  template: z.enum(VIDEO_TEMPLATES),
  story: timedStorySchema,
  libraries: z.array(libraryPinSchema).min(1, 'must pin at least one library version'),
});
export type RenderVideoInput = z.infer<typeof renderVideoInputSchema>;

export const renderVideoOutputSchema = z.object({
  r2Key: z.string().min(1),
  sha256: sha256Hex,
  bytes: z.number().int().positive(),
  durationSec: z.number().positive(),
  width: z.literal(SHORT_SPEC.width),
  height: z.literal(SHORT_SPEC.height),
  codec: z.literal(SHORT_SPEC.videoCodec),
  audioRate: z.literal(SHORT_SPEC.audioRate),
  faststart: z.literal(true),
  /** One per shot, in order: what decides how the scene looks (scene, engine, libraries, settings). */
  sceneHashes: z.array(sha256Hex),
  /** Scenes rendered by this job; the others came from the scene cache. */
  rendered: z.number().int().min(0),
  ms: z.number().int().min(0),
  stitchMs: z.number().int().min(0),
  /** Video pieces the stitch encoded; 0 when every scene and fade was in the cache. */
  piecesEncoded: z.number().int().min(0),
});
export type RenderVideoOutput = z.infer<typeof renderVideoOutputSchema>;

/**
 * A job that can never succeed as sent: pg-boss must not retry it. `field` names the payload field at
 * fault, as a dotted path (`story.shots.2.scene.set`).
 */
export class RenderJobError extends Error {
  override readonly name = 'RenderJobError';
  readonly retry = false;
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(`${field}: ${message}`);
  }
}

const pathOf = (path: readonly PropertyKey[]) => (path.length ? path.map(String).join('.') : '(payload)');

/** Parses a `render.video` payload, or throws a RenderJobError naming the first field at fault. */
export function parseRenderVideoInput(payload: unknown): RenderVideoInput {
  const result = renderVideoInputSchema.safeParse(payload);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new RenderJobError(pathOf(issue.path), issue.message);
}

// ---------------------------------------------------------------- render.still (nuoikenh#100)

/** Facebook Page and Threads feed images (design #37 §2): 1080×1350 JPEG sRGB. */
export const POST_IMAGE_SPEC = { width: 1080, height: 1350, format: 'jpeg', mime: 'image/jpeg', colorSpace: 'srgb' } as const;

const hexColour = z.string().regex(/^#[0-9a-f]{6}$/, 'must be a colour like #1f2a44');

/** The niche's look (design #37 §2, `looks`): its version and colours. Fonts and the logo come with #37 C. */
export const lookSchema = z.strictObject({
  version: z.number().int().positive(),
  colors: z.strictObject({ background: hexColour, text: hexColour, accent: hexColour }),
});
export type LookInput = z.infer<typeof lookSchema>;

/** `data` is checked by the template version's own schema once the template is known (src/templates.ts). */
export const renderStillInputSchema = z.object({
  mediaItemId: z.uuid(),
  templateCodeId: z.string().min(1),
  templateVersion: z.number().int().positive(),
  data: z.unknown(),
  look: lookSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  format: z.literal('jpeg'),
  quality: z.literal(90),
});
export type RenderStillInput = z.infer<typeof renderStillInputSchema>;

export const renderStillOutputSchema = z.object({
  r2Key: z.string().min(1),
  sha256: sha256Hex,
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  mime: z.literal(POST_IMAGE_SPEC.mime),
  colorSpace: z.literal(POST_IMAGE_SPEC.colorSpace),
  ms: z.number().int().min(0),
});
export type RenderStillOutput = z.infer<typeof renderStillOutputSchema>;

/** Parses the envelope of a `render.still` payload (not yet `data`), or throws a RenderJobError naming the field. */
export function parseRenderStillInput(payload: unknown): RenderStillInput {
  const result = renderStillInputSchema.safeParse(payload);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new RenderJobError(pathOf(issue.path), issue.message);
}

/** The first issue of a nested parse as a RenderJobError under `prefix` (for a template's `data`). */
export function refuse(prefix: string, error: z.ZodError): RenderJobError {
  const issue = error.issues[0]!;
  return new RenderJobError(pathOf([prefix, ...issue.path]), issue.message);
}
