import { getDomain } from 'tldts';
import { z } from 'zod';

/**
 * Sourcing rules (nuoikenh#62 slice B, nuoikenh#103; design #62 §4, §5). Pure functions and the
 * `source.discover` job contract; the fetching lives in `@nuoikenh/adapters`, the queries in `@nuoikenh/db`.
 */

/** Why a candidate is not eligible (`source_candidates.reject_reason`, migration 0011). */
export const REJECT_REASONS = ['wrong_language', 'stale', 'fetch_failed', 'unverifiable', 'off_niche', 'duplicate'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** `source_registry.source_type` (migration 0011). */
export const SOURCE_TYPES = ['news', 'reference', 'data', 'other'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** `source_registry.kind` (migration 0011). */
export const SOURCE_KINDS = ['rss', 'sitemap', 'serp_query', 'site'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** A page counts as written in a language only at this detector confidence or above (design #62 §5). */
export const LANGUAGE_CONFIDENCE_MIN = 0.9;

/** `source.discover` input (design #62 §4). The MVP sources English only (D30). */
export const discoverInputSchema = z.strictObject({
  nicheId: z.uuid(),
  language: z.literal('en'),
  registryIds: z.array(z.uuid()).min(1).optional(),
});
export type DiscoverInput = z.infer<typeof discoverInputSchema>;

const count = z.number().int().min(0);

/** `source.discover` output. `fetched` counts new candidates, so it is `eligible` plus every rejection. */
export const discoverOutputSchema = z
  .strictObject({
    fetched: count,
    eligible: count,
    rejected: z.strictObject(Object.fromEntries(REJECT_REASONS.map((reason) => [reason, count])) as Record<RejectReason, typeof count>),
  })
  .refine(
    (out) => out.fetched === out.eligible + Object.values(out.rejected).reduce((sum, n) => sum + n, 0),
    'fetched must equal eligible plus the rejected counts',
  );
export type DiscoverOutput = z.infer<typeof discoverOutputSchema>;

/** Query parameters that only track the click, never change the page (design #62 §5). */
const isTrackingParam = (key: string): boolean => {
  const k = key.toLowerCase();
  return k.startsWith('utm_') || k.startsWith('mc_') || k === 'fbclid' || k === 'gclid' || k === 'ref';
};

/**
 * The URL a candidate is stored, hashed and compared under (design #62 §5, dedupe layer 1), or `null`
 * when there is no http(s) URL to fetch:
 * - the scheme and host lower-cased, the default port and the `#fragment` dropped;
 * - tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_*`, `ref`) removed and the other query keys sorted;
 * - a trailing `/` removed, except on the root.
 *
 * Redirects and `<link rel="canonical">` are applied by {@link pickCanonical}, which needs the fetch.
 */
export function canonicalUrl(raw: string | null | undefined): string | null {
  const input = raw?.trim();
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  url.hash = '';
  const kept = [...url.searchParams].filter(([key]) => !isTrackingParam(key));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = new URLSearchParams(kept).toString();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString();
}

/** The registered domain (eTLD+1) of a URL, e.g. `example.co.uk` for `news.example.co.uk`. */
const registeredDomain = (url: string): string | null => getDomain(url, { allowPrivateDomains: true });

/**
 * The URL to store after a fetch (design #62 §5): the page's `<link rel="canonical">` when it is on
 * the same registered domain as the final URL, otherwise the final URL after redirects; canonicalised.
 * A canonical link to another site is ignored, so a page cannot claim someone else's URL.
 */
export function pickCanonical(finalUrl: string, relCanonical?: string | null): string | null {
  const final = canonicalUrl(finalUrl);
  if (final === null) return null;
  if (relCanonical) {
    let resolved: string | null;
    try {
      resolved = canonicalUrl(new URL(relCanonical, final).toString());
    } catch {
      resolved = null;
    }
    const domain = registeredDomain(final);
    if (resolved !== null && domain !== null && registeredDomain(resolved) === domain) return resolved;
  }
  return final;
}

/** The policy key holding the freshness window, in days, for a source type (design #62 §1, BA 2026-12-03). */
export const freshnessKeyOf = (type: SourceType): 'freshness.news_days' | 'freshness.reference_days' =>
  type === 'reference' || type === 'data' ? 'freshness.reference_days' : 'freshness.news_days';

const DAY_MS = 86_400_000;
/** A date further ahead than this is not a publication date anyone can verify. */
const FUTURE_TOLERANCE_MS = 3_600_000;

/**
 * Whether a candidate is fresh (design #62 §6): `now − published_at ≤ window` is fresh, so the cutoff
 * itself still counts. A missing or unparseable date, or one more than an hour in the future, is not
 * verifiable and so is stale; `fetched_at` never stands in for it.
 */
export function isFresh(publishedAt: Date | null | undefined, now: Date, windowDays: number): boolean {
  if (!publishedAt || Number.isNaN(publishedAt.getTime())) return false;
  const age = now.getTime() - publishedAt.getTime();
  if (age < -FUTURE_TOLERANCE_MS) return false;
  return age <= windowDays * DAY_MS;
}

/** Parses a feed or page date (RFC 822 or ISO 8601), or `null` when there is none or it is not a date. */
export function parsePublishedAt(value: string | null | undefined): Date | null {
  const text = value?.trim();
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}
