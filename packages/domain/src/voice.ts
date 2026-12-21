import { z } from 'zod';

/**
 * A channel's voice profile (nuoikenh#19, design §3; slice A is nuoikenh#92). A draft may be partial;
 * approval needs the full schema. The language and the platform are not profile fields: they come from
 * `channels` (BA: "Channel language and platform come from channel setup").
 */

/** A stored profile may not be larger than this (design #19 §6: 413 above 32 KB). */
export const VOICE_PROFILE_MAX_BYTES = 32 * 1024;

const phrase = z.string().trim().min(1);

const voiceProfileFields = {
  speaker: z.string().trim().min(3),
  audience: z.string().trim().min(3),
  address: z.enum(['you', 'we', 'neutral']),
  preferred: z.array(phrase).max(50).default([]),
  avoid: z.array(phrase).max(100).default([]),
  rhythm: z.string().trim().min(3),
  emoji: z.enum(['none', 'sparing', 'free']),
  hashtags: z.strictObject({ max: z.number().int().min(0).max(5) }),
  stances: z.array(z.string().trim().min(3)).max(20).default([]),
  examples: z.strictObject({ good: z.array(z.string()).min(1), poor: z.array(z.string()).default([]) }),
};

/** Strict, so a misspelt field (`speakr`) is an error rather than silently dropped. */
const voiceProfileObject = z.strictObject(voiceProfileFields);

const sizeOk = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8') <= VOICE_PROFILE_MAX_BYTES;
const tooLarge = `the profile is larger than ${VOICE_PROFILE_MAX_BYTES} bytes`;

/** Phrases that are both preferred and avoided, compared without case. */
export const conflictingPhrases = (preferred: readonly string[] = [], avoid: readonly string[] = []): string[] =>
  preferred.filter((word) => avoid.some((a) => a.toLowerCase() === word.toLowerCase()));

/** Full validation, for approval: every field, and no phrase both preferred and avoided. */
export const voiceProfileSchema = voiceProfileObject
  .superRefine((profile, ctx) => {
    const clash = conflictingPhrases(profile.preferred, profile.avoid);
    if (clash.length > 0) ctx.addIssue({ code: 'custom', path: ['preferred'], message: `in both preferred and avoid: ${clash.join(', ')}` });
  })
  .refine(sizeOk, tooLarge);
export type VoiceProfile = z.infer<typeof voiceProfileSchema>;

/** Partial validation, for saving a draft: any subset of the fields, each one valid if present. */
export const voiceProfileDraftSchema = voiceProfileObject.partial().refine(sizeOk, tooLarge);
export type VoiceProfileDraft = z.infer<typeof voiceProfileDraftSchema>;

/** One problem with a profile, by field: what the owner sees when approval fails. */
export interface VoiceProfileIssue {
  field: string;
  message: string;
}

export const voiceProfileIssues = (error: z.ZodError): VoiceProfileIssue[] =>
  error.issues.map((issue) => ({ field: issue.path.length > 0 ? issue.path.join('.') : '(profile)', message: issue.message }));

/**
 * The BA's worked example (kanzo-19-channel-voice.md). It carries no owner approval: seeding it
 * creates a draft, never an approved profile (BA row 6).
 */
export const VOICE_PROFILE_EXAMPLE: VoiceProfile = {
  speaker: 'curious museum guide',
  audience: 'first-time visitors',
  address: 'you',
  preferred: ['tool', 'record', 'evidence'],
  avoid: ['timeless', 'groundbreaking'],
  rhythm: 'one concrete observation followed by a short explanation',
  emoji: 'none',
  hashtags: { max: 1 },
  stances: ['Distinguish what records show from what historians infer.'],
  examples: {
    good: ['Look at the worn edge. Repeated sharpening shortened the blade.'],
    poor: ['Delve into the timeless wonders of this groundbreaking tool.'],
  },
};

/** The categories of the English editing list (BA spec, "English editing examples"). */
export const AI_ISM_CATEGORIES = ['stock_opening', 'inflated_description', 'vague_phrasing', 'formulaic_transition'] as const;

/**
 * `ai_ism.en` in policy_config: the English editing list as versioned data (design #19 §2). Editing
 * guidance only, never a publishing gate (D33). Patterns are matched as whole phrases without case
 * (design §5), so two entries may not share a pattern.
 */
export const aiIsmListSchema = z
  .array(
    z.strictObject({
      pattern: z.string().trim().min(1, 'pattern must not be empty'),
      category: z.enum(AI_ISM_CATEGORIES),
      action: z.string().trim().min(1, 'action must not be empty'),
    }),
  )
  .min(1)
  .refine(sizeOk, `the list must be at most ${VOICE_PROFILE_MAX_BYTES / 1024} KB`)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const key = entry.pattern.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index, 'pattern'], message: `duplicate pattern: ${entry.pattern}` });
      seen.add(key);
    });
  });
export type AiIsmList = z.infer<typeof aiIsmListSchema>;
