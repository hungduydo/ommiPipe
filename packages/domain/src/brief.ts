import { z } from 'zod';

/**
 * The core brief stored in `core_content_versions.brief` (nuoikenh#93, design #62 §3 and §5). Every
 * claim cites a `sources` row and quotes it: `span` is where the quote sits in that source's stored
 * text, which `core.write` (slice E) checks. A claim without a source or a quote is never stored;
 * nothing is invented. `credits[]` is what each draft shows, per platform.
 */

const nonBlank = z.string().trim().min(1);

export const briefClaimSchema = z
  .strictObject({
    text: nonBlank,
    source_id: z.uuid(),
    quote: nonBlank,
    /** Character offsets into the source's stored text: `[start, end)`. */
    span: z.strictObject({ start: z.number().int().min(0), end: z.number().int().min(1) }),
  })
  .refine((claim) => claim.span.end > claim.span.start, { path: ['span'], message: 'span.end must be after span.start' });

export const briefCreditSchema = z.strictObject({
  source_id: z.uuid(),
  originator: nonBlank,
  url: z.url({ protocol: /^https?$/ }),
});

/** At least 2 supported claims: with fewer, `core.write` holds the brief instead of storing it (design §5). */
export const MIN_BRIEF_CLAIMS = 2;

export const coreBriefSchema = z
  .strictObject({
    claims: z.array(briefClaimSchema).min(MIN_BRIEF_CLAIMS, `a brief needs at least ${MIN_BRIEF_CLAIMS} claims, each with a source and a quote`),
    credits: z.array(briefCreditSchema).min(1, 'a brief credits its sources'),
  })
  .superRefine((brief, ctx) => {
    // Every cited source is credited, so a draft can show where each claim comes from.
    const credited = new Set(brief.credits.map((c) => c.source_id));
    brief.claims.forEach((claim, index) => {
      if (!credited.has(claim.source_id)) {
        ctx.addIssue({ code: 'custom', path: ['claims', index, 'source_id'], message: `claim ${index + 1} cites a source with no credit` });
      }
    });
  });
export type CoreBrief = z.infer<typeof coreBriefSchema>;

/** One problem with a brief, naming the claim it is in (`claims.1.quote`). */
export interface BriefIssue {
  field: string;
  message: string;
}

export const briefIssues = (error: z.ZodError): BriefIssue[] =>
  error.issues.map((issue) => ({ field: issue.path.length > 0 ? issue.path.join('.') : '(brief)', message: issue.message }));
