import { parsePolicyValue, type RejectReason, type SourceKind, type SourceType } from '@nuoikenh/domain';
import type { SqlClient } from './sql.js';

/**
 * The queries of `source.discover` (nuoikenh#103, design #62 §2–§5). They run on the `app` login, which
 * may read and insert the sourcing tables and update only a registry row's fetch result (migration 0011).
 */

export interface RegistrySource {
  id: string;
  kind: SourceKind;
  locator: string;
  sourceType: SourceType;
}

/** Whether a niche with this id exists. */
export async function nicheExists(db: SqlClient, nicheId: string): Promise<boolean> {
  const { rows } = await db.query('select 1 from niches where id = $1', [nicheId]);
  return rows.length > 0;
}

/**
 * The enabled registry rows of a niche and language, in a stable order; only `registryIds` when it is
 * given (a disabled or foreign id in that list is skipped, never fetched).
 */
export async function listRegistrySources(
  db: SqlClient,
  input: { nicheId: string; language: string; registryIds?: readonly string[] },
): Promise<RegistrySource[]> {
  const { rows } = await db.query<{ id: string; kind: SourceKind; locator: string; source_type: SourceType }>(
    `select id, kind, locator, source_type from source_registry
      where niche_id = $1 and language = $2 and enabled
        and ($3::uuid[] is null or id = any($3::uuid[]))
      order by created_at, id`,
    [input.nicheId, input.language, input.registryIds ?? null],
  );
  return rows.map((row) => ({ id: row.id, kind: row.kind, locator: row.locator, sourceType: row.source_type }));
}

/** Every niche and language with at least one enabled registry row: what the 6-hourly sweep queues. */
export async function listDiscoverTargets(db: SqlClient): Promise<Array<{ nicheId: string; language: string }>> {
  const { rows } = await db.query<{ niche_id: string; language: string }>(
    'select distinct niche_id, language from source_registry where enabled order by niche_id, language',
  );
  return rows.map((row) => ({ nicheId: row.niche_id, language: row.language }));
}

/** Whether a candidate with this (canonical) URL is already stored. Same hash as the unique key. */
export async function candidateUrlKnown(db: SqlClient, url: string): Promise<boolean> {
  const { rows } = await db.query(`select 1 from source_candidates where url_sha256 = sha256(convert_to($1, 'UTF8'))`, [url]);
  return rows.length > 0;
}

export interface NewCandidate {
  registryId: string;
  /** The canonical URL (`canonicalUrl`/`pickCanonical`), never the raw feed URL (TL on nuoikenh#93). */
  url: string;
  title?: string | null;
  publishedAt?: Date | null;
  fetchedAt: Date;
  detectedLanguage?: string | null;
  langConfidence?: number | null;
  status: 'eligible' | 'rejected';
  rejectReason?: RejectReason | null;
}

const LANGUAGE_TAG = /^[a-z]{2}(-[A-Z]{2})?$/;
const nonBlank = (value: string | null | undefined): string | null => (value && /\S/.test(value) ? value.trim() : null);

/**
 * Stores a candidate; `false` when its URL is already stored (the unique `url_sha256`), so two forms
 * of one article that canonicalise alike give one row. A language the detector names outside the
 * column's tag format is stored as unknown (null).
 */
export async function insertCandidate(db: SqlClient, candidate: NewCandidate): Promise<boolean> {
  const language = candidate.detectedLanguage && LANGUAGE_TAG.test(candidate.detectedLanguage) ? candidate.detectedLanguage : null;
  const { rows } = await db.query<{ id: string }>(
    `insert into source_candidates
       (registry_id, url, url_sha256, title, published_at, fetched_at, detected_language, lang_confidence, status, reject_reason)
     values ($1, $2, sha256(convert_to($2, 'UTF8')), $3, $4, $5, $6, $7, $8, $9)
     on conflict (url_sha256) do nothing
     returning id`,
    [
      candidate.registryId,
      candidate.url,
      nonBlank(candidate.title)?.slice(0, 1000) ?? null,
      candidate.publishedAt ?? null,
      candidate.fetchedAt,
      language,
      candidate.langConfidence ?? null,
      candidate.status,
      candidate.status === 'rejected' ? candidate.rejectReason : null,
    ],
  );
  return rows.length > 0;
}

/** A registry row whose fetch worked: `last_ok_at` set, any earlier error cleared. */
export async function recordRegistryOk(db: SqlClient, registryId: string, at: Date): Promise<void> {
  await db.query('update source_registry set last_ok_at = $2, last_error = null where id = $1', [registryId, at]);
}

/** A registry row whose fetch failed: the reason in `last_error` (one line, at most 500 characters). */
export async function recordRegistryError(db: SqlClient, registryId: string, message: string): Promise<void> {
  const line = nonBlank(message.replace(/\s+/g, ' '))?.slice(0, 500) ?? 'unknown error';
  await db.query('update source_registry set last_error = $2 where id = $1', [registryId, line]);
}

export interface FreshnessWindows {
  'freshness.news_days': number;
  'freshness.reference_days': number;
}

/** The current freshness windows, in days (migration 0014, `policy_config`). Fails if either is missing. */
export async function getFreshnessWindows(db: SqlClient): Promise<FreshnessWindows> {
  const { rows } = await db.query<{ key: keyof FreshnessWindows; value: unknown }>(
    `select key, value from policy_config_current where key in ('freshness.news_days', 'freshness.reference_days')`,
  );
  const value = (key: keyof FreshnessWindows): number => {
    const row = rows.find((r) => r.key === key);
    if (!row) throw new Error(`policy ${key} has no value`);
    return parsePolicyValue(key, 'days', row.value) as number;
  };
  return { 'freshness.news_days': value('freshness.news_days'), 'freshness.reference_days': value('freshness.reference_days') };
}
