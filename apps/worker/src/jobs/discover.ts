import {
  CrawlerUnavailableError,
  noSearchProvider,
  parseFeed,
  parseSitemap,
  RobotsDisallowedError,
  type LanguageDetector,
  type ListedItem,
  type SearchProvider,
  type SourcingWeb,
} from '@nuoikenh/adapters';
import {
  candidateUrlKnown,
  getFreshnessWindows,
  insertCandidate,
  listDiscoverTargets,
  listRegistrySources,
  nicheExists,
  recordRegistryError,
  recordRegistryOk,
  type FreshnessWindows,
  type NewCandidate,
  type RegistrySource,
  type SqlClient,
} from '@nuoikenh/db';
import {
  canonicalUrl,
  discoverInputSchema,
  discoverOutputSchema,
  freshnessKeyOf,
  isFresh,
  LANGUAGE_CONFIDENCE_MIN,
  parsePublishedAt,
  pickCanonical,
  REJECT_REASONS,
  type DiscoverInput,
  type DiscoverOutput,
  type RejectReason,
} from '@nuoikenh/domain';
import type { PgBoss } from 'pg-boss';
import { reportJobFailure } from '../error-reporting.js';
import type { Log } from '../log.js';

/**
 * `source.discover` (nuoikenh#103, design #62 §2, §4, §5): for one niche and language, read every enabled
 * registry row (RSS or Atom feed, sitemap, search query or single page), fetch each new item's page
 * through Crawl4AI, and store it in `source_candidates` as `eligible`, or `rejected` with the reason.
 *
 * - Every URL is canonicalised before it is hashed, stored or compared, and the page's redirect target or
 *   same-site `rel=canonical` wins after the fetch (`pickCanonical`). A URL already stored is skipped before
 *   its page is requested, so a rerun asks nothing of a site twice.
 * - Language: the page text must be the job's language at detector confidence ≥ 0.9, else `wrong_language`.
 *   Nothing is translated, and no LLM is called.
 * - Freshness: `now − published_at ≤` the source type's window (`freshness.*_days` policy); the date comes
 *   from the listing or the page, never from the fetch time. No date is `stale`.
 * - `fetch_failed` is stored for the page's own failures: no http(s) URL, robots.txt disallows it, an HTTP
 *   4xx, or no text. A crawler outage, or a 5xx or no answer from the site, stores nothing (the URL is
 *   unique, so a row would block it for good); the next run tries again.
 * - One registry row failing (its feed, the crawler, the search provider) records `last_error` on it and the
 *   others go on; a row that worked gets `last_ok_at`. Page media is never stored (D1).
 * - An invalid payload or an unknown niche fails the job; the queue never retries (`retryLimit: 0`).
 */

export const DISCOVER_QUEUE = 'source.discover';
export const DISCOVER_SWEEP_QUEUE = 'source.discover.sweep';
/** Every 6 hours, UTC (design #62 §4). */
export const DISCOVER_CRON = '0 */6 * * *';
/** Items read from one registry row per run, so one big feed cannot hold the run for long. */
export const MAX_ITEMS_PER_SOURCE = 30;
/** Child sitemaps read from a sitemap index per run. */
export const MAX_CHILD_SITEMAPS = 3;

export interface DiscoverDeps {
  db: SqlClient;
  log: Log;
  now(): Date;
  /** A fresh polite web for each run, so robots.txt is read again every run. */
  web(): SourcingWeb;
  /** The search provider for `serp_query` rows; {@link noSearchProvider} (they record an error) when absent. */
  search?: SearchProvider;
  detector: LanguageDetector;
}

/** The payload or the niche is wrong; the job fails and is not retried. */
export class DiscoverInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiscoverInputError';
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function listItems(row: RegistrySource, web: SourcingWeb, deps: DiscoverDeps, language: 'en'): Promise<ListedItem[]> {
  const fetchListing = async (url: string): Promise<string> => {
    const res = await web.get(url);
    if (res.status < 200 || res.status >= 300) throw new Error(`${row.kind} ${url} returned HTTP ${res.status}`);
    return res.body;
  };
  switch (row.kind) {
    case 'rss':
      return parseFeed(await fetchListing(row.locator));
    case 'sitemap': {
      const sitemap = parseSitemap(await fetchListing(row.locator));
      const items = [...sitemap.items];
      for (const child of sitemap.sitemaps.slice(0, MAX_CHILD_SITEMAPS)) {
        if (items.length >= MAX_ITEMS_PER_SOURCE) break;
        items.push(...parseSitemap(await fetchListing(child)).items);
      }
      return items;
    }
    case 'serp_query': {
      const results = await (deps.search ?? noSearchProvider).search(row.locator, language);
      return results.map((r) => ({ url: r.url, title: r.title, publishedAt: null }));
    }
    case 'site':
      return [{ url: row.locator, title: null, publishedAt: null }];
  }
}

interface RowResult {
  /** Pages the site did not answer (5xx or nothing); no row stored, tried again next run. */
  unreachable: number;
}

/**
 * A page answer that says nothing about the page itself: no answer, a timeout (408), rate limiting (429) or a
 * server error. It stores no row, so a temporary refusal never rejects an article for good (TL on nuoikenh#103).
 */
export function isTemporary(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

export async function discoverSources(deps: DiscoverDeps, payload: unknown): Promise<DiscoverOutput> {
  const parsed = discoverInputSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DiscoverInputError(`invalid source.discover payload: ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`);
  }
  const input: DiscoverInput = parsed.data;
  if (!(await nicheExists(deps.db, input.nicheId))) throw new DiscoverInputError(`invalid source.discover payload: nicheId: unknown niche ${input.nicheId}`);

  const windows: FreshnessWindows = await getFreshnessWindows(deps.db);
  const rows = await listRegistrySources(deps.db, input);
  const web = deps.web();
  const rejected = Object.fromEntries(REJECT_REASONS.map((reason) => [reason, 0])) as Record<RejectReason, number>;
  let eligible = 0;
  let failedSources = 0;
  let unreachable = 0;

  const store = async (candidate: Omit<NewCandidate, 'fetchedAt'>): Promise<void> => {
    if (!(await insertCandidate(deps.db, { ...candidate, fetchedAt: deps.now() }))) return;
    if (candidate.status === 'eligible') eligible += 1;
    else rejected[candidate.rejectReason!] += 1;
  };

  const processItem = async (row: RegistrySource, item: ListedItem, result: RowResult): Promise<void> => {
    const listed = canonicalUrl(item.url);
    if (listed === null) {
      // Nothing to fetch. A non-URL text is kept, so it is not counted as new on every run; no text at all
      // has nothing to key a row on, so it is only counted.
      const raw = item.url?.trim();
      if (raw) await store({ registryId: row.id, url: raw, title: item.title, status: 'rejected', rejectReason: 'fetch_failed' });
      else rejected.fetch_failed += 1;
      return;
    }
    if (await candidateUrlKnown(deps.db, listed)) return;
    let page;
    try {
      page = await web.fetchPage(listed);
    } catch (error) {
      if (error instanceof RobotsDisallowedError) {
        await store({ registryId: row.id, url: listed, title: item.title, status: 'rejected', rejectReason: 'fetch_failed' });
        return;
      }
      throw error;
    }
    if (isTemporary(page.status)) {
      result.unreachable += 1;
      return;
    }
    if (page.status >= 400) {
      await store({ registryId: row.id, url: listed, title: item.title, status: 'rejected', rejectReason: 'fetch_failed' });
      return;
    }
    const url = pickCanonical(page.url, page.canonical) ?? listed;
    if (url !== listed && (await candidateUrlKnown(deps.db, url))) return;
    const title = item.title ?? page.title;
    const publishedAt = parsePublishedAt(item.publishedAt) ?? parsePublishedAt(page.publishedAt);
    if (!page.text.trim()) {
      await store({ registryId: row.id, url, title, publishedAt, status: 'rejected', rejectReason: 'fetch_failed' });
      return;
    }
    const guess = deps.detector.detect(page.text);
    const base = { registryId: row.id, url, title, publishedAt, detectedLanguage: guess.language, langConfidence: guess.confidence };
    if (guess.language !== input.language || guess.confidence < LANGUAGE_CONFIDENCE_MIN) {
      await store({ ...base, status: 'rejected', rejectReason: 'wrong_language' });
    } else if (!isFresh(publishedAt, deps.now(), windows[freshnessKeyOf(row.sourceType)])) {
      await store({ ...base, status: 'rejected', rejectReason: 'stale' });
    } else {
      await store({ ...base, status: 'eligible' });
    }
  };

  for (const row of rows) {
    const result: RowResult = { unreachable: 0 };
    try {
      const items = (await listItems(row, web, deps, input.language)).slice(0, MAX_ITEMS_PER_SOURCE);
      for (const item of items) await processItem(row, item, result);
      if (result.unreachable > 0) {
        // Nothing was stored for those pages, so the next run tries them again; the row says why.
        failedSources += 1;
        const message = `${result.unreachable} page(s) not reachable (no answer, HTTP 408, 429 or 5xx); tried again next run`;
        await recordRegistryError(deps.db, row.id, message);
        deps.log('warn', 'source failed', { job: DISCOVER_QUEUE, registryId: row.id, kind: row.kind, err: message });
      } else {
        await recordRegistryOk(deps.db, row.id, deps.now());
      }
    } catch (error) {
      failedSources += 1;
      const message = error instanceof CrawlerUnavailableError ? `crawler: ${error.message}` : errorText(error);
      await recordRegistryError(deps.db, row.id, message);
      deps.log('warn', 'source failed', { job: DISCOVER_QUEUE, registryId: row.id, kind: row.kind, err: message });
    }
    unreachable += result.unreachable;
  }

  const fetched = eligible + Object.values(rejected).reduce((sum, n) => sum + n, 0);
  const output = discoverOutputSchema.parse({ fetched, eligible, rejected });
  deps.log('info', 'sources discovered', {
    job: DISCOVER_QUEUE,
    nicheId: input.nicheId,
    language: input.language,
    sources: rows.length,
    failedSources,
    unreachable,
    ...output,
  });
  return output;
}

/** Queues one run for a niche and language; a run already queued or active for it is not doubled. */
export async function queueDiscover(boss: PgBoss, input: DiscoverInput): Promise<string | null> {
  const data = discoverInputSchema.parse(input);
  return boss.send(DISCOVER_QUEUE, data, { singletonKey: `${data.nicheId}:${data.language}`, retryLimit: 0 });
}

/** The 6-hourly sweep: one `source.discover` per niche and language with an enabled registry row. */
export async function sweepDiscover(boss: PgBoss, db: SqlClient): Promise<{ queued: number; targets: number }> {
  const targets = await listDiscoverTargets(db);
  let queued = 0;
  for (const target of targets) {
    const parsed = discoverInputSchema.safeParse({ nicheId: target.nicheId, language: target.language });
    if (parsed.success && (await queueDiscover(boss, parsed.data)) !== null) queued += 1;
  }
  return { queued, targets: targets.length };
}

/**
 * The queues, the 6-hourly schedule and the handlers. `source.discover` never retries: a bad payload stays
 * bad, a failing source is recorded on its row, and anything else waits for the next sweep. Each run is
 * reported to Sentry when it fails (nuoikenh#80, #97).
 */
export async function registerDiscover(boss: PgBoss, deps: DiscoverDeps): Promise<void> {
  await boss.createQueue(DISCOVER_QUEUE, { policy: 'exclusive', retryLimit: 0 });
  await boss.work(DISCOVER_QUEUE, async ([job]) => {
    try {
      return await discoverSources(deps, job?.data);
    } catch (error) {
      deps.log('error', 'job failed', { job: DISCOVER_QUEUE, id: job?.id, err: errorText(error) });
      reportJobFailure(DISCOVER_QUEUE, job?.id, error);
      throw error;
    }
  });
  await boss.createQueue(DISCOVER_SWEEP_QUEUE, { policy: 'singleton', retryLimit: 2, retryDelay: 60, retryBackoff: true });
  await boss.schedule(DISCOVER_SWEEP_QUEUE, DISCOVER_CRON, null, { tz: 'UTC' });
  await boss.work(DISCOVER_SWEEP_QUEUE, async ([job]) => {
    try {
      return await sweepDiscover(boss, deps.db);
    } catch (error) {
      deps.log('error', 'job failed', { job: DISCOVER_SWEEP_QUEUE, id: job?.id, err: errorText(error) });
      reportJobFailure(DISCOVER_SWEEP_QUEUE, job?.id, error);
      throw error;
    }
  });
}
