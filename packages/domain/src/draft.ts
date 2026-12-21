import { z } from 'zod';

/**
 * The review API's rules that need no database (nuoikenh#104, design #63 §3, design #76 §1).
 */

/**
 * The most characters a post's text may have, per platform, counted in Unicode code points (design #76:
 * a Facebook Page post 63,206, Threads 500). #76 F1 moves these into `platform_text_limits`; until then
 * they live here, and a platform without a known limit cannot be edited (YouTube comes with #66).
 */
export const PLATFORM_TEXT_LIMITS: Readonly<Record<string, number>> = { facebook: 63_206, threads: 500 };

/** Characters as the platforms count them: Unicode code points, so an emoji is one. */
export const textLength = (text: string): number => [...text].length;

export const textLimitOf = (platform: string): number | null => (Object.hasOwn(PLATFORM_TEXT_LIMITS, platform) ? PLATFORM_TEXT_LIMITS[platform]! : null);

/**
 * A draft body as JSON with its object keys sorted at every level, so the same body always gives the same
 * `body_sha256` (the collision check and the publish idempotency key compare it, data-model §10).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** A revision number: a positive integer, never 0, a negative or a fraction. */
export const revisionSchema = z.number().int().positive().max(2_147_483_647);

export const approveDraftSchema = z.strictObject({ revision: revisionSchema });

export const rejectDraftSchema = z.strictObject({
  revision: revisionSchema,
  reason: z.string().trim().min(1, 'a reason is required').max(1000),
});

/**
 * An edit: the new text and the media it uses. The text is checked against its platform's limit in the
 * transaction, where the channel is known; the media must be `valid` items (design #37).
 */
export const reviseDraftSchema = z.strictObject({
  body: z.string().trim().min(1, 'the body is empty'),
  media_item_ids: z
    .array(z.uuid())
    .max(20)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, 'media items repeat'),
});

export const rescheduleDraftSchema = z.strictObject({
  slot_at: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
});

export type ApproveDraftInput = z.infer<typeof approveDraftSchema>;
export type RejectDraftInput = z.infer<typeof rejectDraftSchema>;
export type ReviseDraftInput = z.infer<typeof reviseDraftSchema>;
export type RescheduleDraftInput = z.infer<typeof rescheduleDraftSchema>;
