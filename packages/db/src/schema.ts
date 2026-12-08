/**
 * Drizzle schema: the cross-cutting tables (nuoikenh#71, data-model.md §11) and the shared library
 * (nuoikenh#73, data-model.md §3 and §10). drizzle-kit
 * generates the table DDL of each migration from this file; the roles, the view, the functions and
 * the seed rows are hand-written SQL at the end of the migration (see migrations/README.md).
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const notEmpty = (name: string, column: string) => check(name, sql.raw(`${column} <> ''`));
/** A sha256 digest: exactly 32 bytes. */
const isSha256 = (name: string, column: string) => check(name, sql.raw(`octet_length(${column}) = 32`));
/** No null and no empty entry in a text[] column. */
const noEmptyEntries = (name: string, column: string) =>
  check(name, sql.raw(`array_position(${column}, NULL) IS NULL AND array_position(${column}, '') IS NULL`));

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** One human user in the MVP (D23). Add a value later with `alter type … add value`. */
export const actorKind = pgEnum('actor_kind', ['owner', 'system', 'job']);
export const costKind = pgEnum('cost_kind', ['llm', 'embedding', 'tts', 'render', 'crawl', 'publish', 'storage']);

/** Known policy keys; an unknown key fails the foreign key. Changed only by migrations. */
export const policyKeys = pgTable(
  'policy_keys',
  {
    key: text('key').primaryKey(),
    description: text('description').notNull(),
    /** Name of the zod schema in `@nuoikenh/domain` (`policyValueSchemas`). */
    valueSchema: text('value_schema').notNull(),
  },
  () => [
    check('policy_keys_key_format', sql`key ~ '^[a-z][a-z0-9_.]*$'`),
    notEmpty('policy_keys_description_not_empty', 'description'),
    notEmpty('policy_keys_value_schema_not_empty', 'value_schema'),
  ],
);

/** Append-only: the versions are the change log; the current value is the highest version. */
export const policyConfig = pgTable(
  'policy_config',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key')
      .notNull()
      .references(() => policyKeys.key),
    version: integer('version').notNull(),
    value: jsonb('value').notNull(),
    changedByKind: actorKind('changed_by_kind').notNull(),
    changedBy: text('changed_by').notNull(),
    reason: text('reason').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('policy_config_key_version_unique').on(t.key, t.version),
    check('policy_config_version_positive', sql`version > 0`),
    notEmpty('policy_config_changed_by_not_empty', 'changed_by'),
    notEmpty('policy_config_reason_not_empty', 'reason'),
  ],
);

/** The current value of each key. Defined in the migration's hand-written SQL. */
export const policyConfigCurrent = pgView('policy_config_current', {
  key: text('key').notNull(),
  version: integer('version').notNull(),
  value: jsonb('value').notNull(),
  changedByKind: actorKind('changed_by_kind').notNull(),
  changedBy: text('changed_by').notNull(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}).existing();

export const costLedger = pgTable(
  'cost_ledger',
  {
    /** The app supplies a UUID v7, so ids sort by time. */
    id: uuid('id').primaryKey().defaultRandom(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    kind: costKind('kind').notNull(),
    provider: text('provider').notNull(),
    units: numeric('units').notNull(),
    unit: text('unit').notNull(),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull(),
    /** Foreign key added by nuoikenh#74 (expand). */
    channelId: uuid('channel_id'),
    jobId: text('job_id'),
    details: jsonb('details').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    notEmpty('cost_ledger_provider_not_empty', 'provider'),
    check('cost_ledger_units_not_negative', sql`units >= 0`),
    notEmpty('cost_ledger_unit_not_empty', 'unit'),
    check('cost_ledger_cost_usd_not_negative', sql`cost_usd >= 0`),
    index('cost_ledger_occurred_at_idx').on(t.occurredAt),
    index('cost_ledger_channel_occurred_at_idx').on(t.channelId, t.occurredAt),
  ],
);

/** Holds are scoped, not stamped on rows, so `audit_log` stays insert-only. */
export const legalHolds = pgTable(
  'legal_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    basis: text('basis').notNull(),
    setBy: text('set_by').notNull(),
    /** null = every channel. */
    channelId: uuid('channel_id'),
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    coversFrom: timestamp('covers_from', { withTimezone: true }),
    coversTo: timestamp('covers_to', { withTimezone: true }),
    /** null = until released. */
    until: timestamp('until', { withTimezone: true }),
    /** Set once, by `release_legal_hold()`. */
    releasedAt: timestamp('released_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  () => [
    notEmpty('legal_holds_basis_not_empty', 'basis'),
    notEmpty('legal_holds_set_by_not_empty', 'set_by'),
    notEmpty('legal_holds_subject_type_not_empty', 'subject_type'),
    notEmpty('legal_holds_subject_id_not_empty', 'subject_id'),
    check('legal_holds_until_after_created', sql`until is null or until > created_at`),
    check('legal_holds_released_after_created', sql`released_at is null or released_at >= created_at`),
    check('legal_holds_covers_range', sql`covers_from is null or covers_to is null or covers_to > covers_from`),
    check('legal_holds_subject_id_needs_type', sql`subject_id is null or subject_type is not null`),
  ],
);

/** Insert-only for the app; only `retention_audit_purge()` deletes. */
export const auditLog = pgTable(
  'audit_log',
  {
    /** The app supplies a UUID v7, so ids sort by time. */
    id: uuid('id').primaryKey().defaultRandom(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    actorKind: actorKind('actor_kind').notNull(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: text('subject_id'),
    /** Foreign key added by nuoikenh#74 (expand). */
    channelId: uuid('channel_id'),
    details: jsonb('details').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    notEmpty('audit_log_actor_not_empty', 'actor'),
    notEmpty('audit_log_action_not_empty', 'action'),
    notEmpty('audit_log_subject_type_not_empty', 'subject_type'),
    index('audit_log_occurred_at_idx').on(t.occurredAt),
    index('audit_log_channel_occurred_at_idx').on(t.channelId, t.occurredAt),
    index('audit_log_subject_idx').on(t.subjectType, t.subjectId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Shared library (nuoikenh#73, slice A). Team-level: no scope column in the MVP (ADR-015, D25).
// Output tables of later slices carry `channel_id` and composite foreign keys
// `(channel_id, x_id) → (channel_id, id)` (data-model §10).
// ---------------------------------------------------------------------------------------------

/** Rights classification of a source or an asset (BA rule 1). Used by `rights_decisions` (slice B). */
export const rightsClass = pgEnum('rights_class', ['OWNED', 'LICENSED', 'FACT', 'THIRD_PARTY', 'UNKNOWN']);
/** Disputed, missing or revoked evidence is `ineligible`. Slice B. */
export const rightsVerdict = pgEnum('rights_verdict', ['eligible', 'ineligible']);
/** Why a decision has no `valid_until`; `unresolved` blocks reuse (BA rule 5). Slice B. */
export const noExpiryReason = pgEnum('no_expiry_reason', ['reviewed_open_ended', 'unresolved']);
/** MVP platforms only (D31); extend with `alter type … add value`. */
export const platform = pgEnum('platform', ['facebook', 'threads', 'youtube']);
/** Outcome of one publish attempt. Slice D. */
export const attemptOutcome = pgEnum('attempt_outcome', ['pending', 'succeeded', 'failed', 'uncertain']);
/** Kinds of `publication_events`. Slice D. */
export const pubEventKind = pgEnum('pub_event_kind', [
  'confirmed',
  'deletion_confirmed',
  'observed_forbidden',
  'observed_timeout',
  'reconciled',
  'rights_hold',
]);

/** data-model §10: the kinds an asset may have. */
export const ASSET_KINDS = ['image', 'video', 'audio', 'font', 'logo', 'template', 'character', 'set', 'prop'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/**
 * A source a claim can cite. Insert-only for the app. The app stores the URL in the canonical form
 * it wants deduplicated and sets `url_sha256` with `urlSha256()`; a check rejects a hash that does
 * not match the URL, so the duplicate key cannot disagree with the stored URL. (A generated column
 * is not possible: `convert_to` is not immutable.)
 */
export const sources = pgTable(
  'sources',
  {
    /** The app supplies a UUID v7, so ids sort by time. */
    id: uuid('id').primaryKey().defaultRandom(),
    url: text('url'),
    urlSha256: bytea('url_sha256'),
    contentSha256: bytea('content_sha256'),
    originator: text('originator'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
    /** Unknown evidence is recorded here, never guessed (data-model §1). Any gap blocks reuse. */
    provenanceGaps: text('provenance_gaps').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    createdBy: uuid('created_by'),
  },
  (t) => [
    unique('sources_url_sha256_unique').on(t.urlSha256),
    check('sources_url_not_blank', sql`url IS NULL OR url ~ '\\S'`),
    check('sources_url_sha256_matches_url', sql`url_sha256 IS NOT DISTINCT FROM sha256(convert_to(url, 'UTF8'))`),
    isSha256('sources_content_sha256_length', 'content_sha256'),
    check('sources_originator_not_blank', sql`originator IS NULL OR originator ~ '\\S'`),
    noEmptyEntries('sources_provenance_gaps_entries', 'provenance_gaps'),
  ],
);

/** A media file in object storage, deduplicated by content hash. Insert-only for the app. */
export const assets = pgTable(
  'assets',
  {
    /** The app supplies a UUID v7, so ids sort by time. */
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').$type<AssetKind>().notNull(),
    storageKey: text('storage_key').notNull(),
    sha256: bytea('sha256').notNull(),
    originator: text('originator'),
    c2paPresent: boolean('c2pa_present'),
    /** Unknown evidence is recorded here, never guessed (data-model §1). Any gap blocks reuse. */
    provenanceGaps: text('provenance_gaps').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    createdBy: uuid('created_by'),
  },
  (t) => [
    unique('assets_sha256_unique').on(t.sha256),
    check('assets_kind_known', sql.raw(`kind IN (${ASSET_KINDS.map((k) => `'${k}'`).join(', ')})`)),
    check('assets_storage_key_not_blank', sql`storage_key ~ '\\S'`),
    isSha256('assets_sha256_length', 'sha256'),
    check('assets_originator_not_blank', sql`originator IS NULL OR originator ~ '\\S'`),
    noEmptyEntries('assets_provenance_gaps_entries', 'provenance_gaps'),
  ],
);
