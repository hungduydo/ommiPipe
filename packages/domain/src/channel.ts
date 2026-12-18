import { z } from 'zod';

/**
 * Channel settings (nuoikenh#84, design #61 §4). The api validates a request here before it writes;
 * the database repeats the ranges and the tag format as checks, but only the api knows which languages
 * the product supports.
 */

/** Languages a channel may use. MVP: English only (spec v2 §2). */
export const SUPPORTED_LANGUAGES = ['en'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

/** `en` or `en-US`, the same pattern as the `channels_language_tag` check. `EN_us` is not one. */
export const LANGUAGE_TAG = /^[a-z]{2}(-[A-Z]{2})?$/;

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** An IANA time zone name. The database also refuses a zone Postgres does not know (#84). */
export const timeZoneSchema = z.string().min(1).refine(isTimeZone, 'must be an IANA time zone like Asia/Ho_Chi_Minh');

export const postingPlanSchema = z.strictObject({
  posts_per_day: z.number().int().min(0).max(3),
  shorts_per_week: z.number().int().min(0).max(7),
});
export type PostingPlan = z.infer<typeof postingPlanSchema>;

/** `PATCH /channels/:id`. Every field is optional, but at least one must be sent. */
export const channelSettingsPatchSchema = z
  .strictObject({
    niche_id: z.uuid(),
    language: z
      .string()
      .regex(LANGUAGE_TAG, 'must be a language tag like en or en-US')
      .refine((tag): tag is SupportedLanguage => (SUPPORTED_LANGUAGES as readonly string[]).includes(tag), {
        message: `must be one of: ${SUPPORTED_LANGUAGES.join(', ')}`,
        abort: true,
      }),
    timezone: timeZoneSchema,
    posting_plan: postingPlanSchema,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'send at least one setting');
export type ChannelSettingsPatch = z.infer<typeof channelSettingsPatchSchema>;

/** `POST /niches`. The name is trimmed; uniqueness ignores case (the database checks it). */
export const nicheCreateSchema = z.strictObject({
  name: z.string().trim().min(1, 'must not be empty').max(120),
});
export type NicheCreate = z.infer<typeof nicheCreateSchema>;
