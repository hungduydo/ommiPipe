/**
 * Drizzle schema: the cross-cutting tables (nuoikenh#71, data-model.md §11), the shared library
 * (nuoikenh#73, data-model.md §3 and §10) and channels, core content and drafts (nuoikenh#74,
 * data-model.md §10.1). drizzle-kit
 * generates the table DDL of each migration from this file; the roles, the view, the functions and
 * the seed rows are hand-written SQL at the end of the migration (see migrations/README.md).
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  foreignKey,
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
  real,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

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
    /** Foreign key since nuoikenh#74. */
    channelId: uuid('channel_id').references((): AnyPgColumn => channels.id),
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
    /** Foreign key since nuoikenh#74. */
    channelId: uuid('channel_id').references((): AnyPgColumn => channels.id),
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

// ---------------------------------------------------------------------------------------------
// Channels, core content and drafts (nuoikenh#74, slice A2, data-model §10.1 and §10.2).
// Team level: niches and core content. Channel scope: everything else, with composite foreign keys
// `(channel_id, x_id) → (channel_id, id)` so a row of channel B can never point at channel A's row.
// ---------------------------------------------------------------------------------------------

/** One review switch per channel (D28). */
export const reviewMode = pgEnum('review_mode', ['review_first', 'auto_publish']);
export const draftKind = pgEnum('draft_kind', ['post', 'short']);
export const draftStatus = pgEnum('draft_status', [
  'drafting',
  'awaiting_review',
  'approved',
  'scheduled',
  'dispatching',
  'published',
  'rejected',
  'held',
  'missed',
  'manual_required',
  'failed',
]);

export const CHANNEL_STATUSES = ['setup', 'active', 'paused', 'closed'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
/** BCP 47 language, optionally with a region: `en`, `en-GB`. The MVP allows only `en`, at activation (D30, #61). */
export const LANGUAGE_TAG = '^[a-z]{2}(-[A-Z]{2})?$';

/** At least one character that is not white space. */
const notBlank = (name: string, column: string, nullable = false) =>
  check(name, sql.raw(nullable ? `${column} IS NULL OR ${column} ~ '\\S'` : `${column} ~ '\\S'`));
const isLanguageTag = (name: string) => check(name, sql.raw(`language ~ '${LANGUAGE_TAG}'`));
/** An integer JSON number in [low, high] at `key` of a jsonb column. CASE fixes the order of evaluation. */
const jsonIntIn = (column: string, key: string, low: number, high: number) =>
  `CASE WHEN jsonb_typeof(${column}->'${key}') = 'number' THEN (${column}->'${key}')::numeric IN (${Array.from({ length: high - low + 1 }, (_, i) => low + i).join(', ')}) ELSE false END`;

/** Never deleted (D29): a trigger refuses DELETE and TRUNCATE for every role, the owner included. */
export const niches = pgTable(
  'niches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    notes: text('notes'),
  },
  (t) => [notBlank('niches_name_not_blank', 'name'), uniqueIndex('niches_name_lower_unique').on(sql`lower(${t.name})`)],
);

export const channels = pgTable(
  'channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    platform: platform('platform').notNull(),
    externalAccountId: text('external_account_id').notNull(),
    displayName: text('display_name').notNull(),
    language: text('language').notNull(),
    /** IANA name, checked by the app (the database has no immutable test for it). */
    timezone: text('timezone').notNull(),
    reviewMode: reviewMode('review_mode').notNull().default('review_first'),
    postingPlan: jsonb('posting_plan')
      .$type<{ posts_per_day: number; shorts_per_week: number }>()
      .notNull()
      .default({ posts_per_day: 1, shorts_per_week: 3 }),
    /** Envelope-encrypted secret id (#46 row 6). */
    tokenRef: text('token_ref'),
    status: text('status').$type<ChannelStatus>().notNull(),
    /** First active day; the denominator for #64. */
    nurturedFrom: date('nurtured_from'),
    /** Later (D25). */
    brandId: uuid('brand_id'),
  },
  (t) => [
    unique('channels_platform_account_unique').on(t.platform, t.externalAccountId),
    notBlank('channels_external_account_id_not_blank', 'external_account_id'),
    notBlank('channels_display_name_not_blank', 'display_name'),
    isLanguageTag('channels_language_tag'),
    notBlank('channels_timezone_not_blank', 'timezone'),
    check(
      'channels_posting_plan_range',
      sql.raw(`jsonb_typeof(posting_plan) = 'object' AND ${jsonIntIn('posting_plan', 'posts_per_day', 0, 3)} AND ${jsonIntIn('posting_plan', 'shorts_per_week', 0, 7)}`),
    ),
    notBlank('channels_token_ref_not_blank', 'token_ref', true),
    check('channels_status_known', sql.raw(`status IN (${CHANNEL_STATUSES.map((s) => `'${s}'`).join(', ')})`)),
  ],
);

/** Append-only. A warning on an `auto_publish` channel switches it to `review_first` (#63, KPI guardrail #26). */
export const platformWarnings = pgTable(
  'platform_warnings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    source: text('source').$type<'owner_entry' | 'adapter_error'>().notNull(),
    platformMessage: text('platform_message').notNull(),
    externalRef: text('external_ref'),
    /** The owner's user id; null when an adapter recorded the warning. */
    recordedBy: uuid('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('platform_warnings_channel_id_unique').on(t.channelId, t.id),
    check('platform_warnings_source_known', sql`source IN ('owner_entry', 'adapter_error')`),
    check('platform_warnings_recorded_by_matches_source', sql`(source = 'owner_entry') = (recorded_by IS NOT NULL)`),
    notBlank('platform_warnings_platform_message_not_blank', 'platform_message'),
    notBlank('platform_warnings_external_ref_not_blank', 'external_ref', true),
  ],
);

/** Append-only log of review-switch changes. */
export const channelModeChanges = pgTable(
  'channel_mode_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    fromMode: reviewMode('from_mode').notNull(),
    toMode: reviewMode('to_mode').notNull(),
    actorKind: text('actor_kind').$type<'owner' | 'system'>().notNull(),
    /** The owner's user id; null for the system. */
    actorId: uuid('actor_id'),
    /** For example `platform_warning:<id>`. */
    reason: text('reason').notNull(),
    /** Set when a warning caused the switch; it must be a warning of the same channel. */
    warningId: uuid('warning_id'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('channel_mode_changes_actor_kind_known', sql`actor_kind IN ('owner', 'system')`),
    check('channel_mode_changes_owner_has_actor_id', sql`(actor_kind = 'owner') = (actor_id IS NOT NULL)`),
    notBlank('channel_mode_changes_reason_not_blank', 'reason'),
    check('channel_mode_changes_mode_changes', sql`from_mode <> to_mode`),
    foreignKey({
      name: 'channel_mode_changes_warning_same_channel_fk',
      columns: [t.channelId, t.warningId],
      foreignColumns: [platformWarnings.channelId, platformWarnings.id],
    }),
  ],
);

/** Channels with the same niche and language share one core content (spec v2 §2). */
export const coreContents = pgTable(
  'core_contents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    language: text('language').notNull(),
    topicId: uuid('topic_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('core_contents_niche_language_topic_unique').on(t.nicheId, t.language, t.topicId), isLanguageTag('core_contents_language_tag')],
);

export const coreContentVersions = pgTable(
  'core_content_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    coreContentId: uuid('core_content_id')
      .notNull()
      .references(() => coreContents.id),
    version: integer('version').notNull(),
    /** `claims[]`, each with `source_id` and a quote span. */
    brief: jsonb('brief').notNull(),
    policyVersion: text('policy_version').notNull(),
  },
  (t) => [
    unique('core_content_versions_core_version_unique').on(t.coreContentId, t.version),
    check('core_content_versions_version_positive', sql`version > 0`),
    check('core_content_versions_brief_object', sql`jsonb_typeof(brief) = 'object'`),
    notBlank('core_content_versions_policy_version_not_blank', 'policy_version'),
  ],
);

/** One item per channel slot. The app changes only the status and revision pointers (privileges test). */
export const channelDrafts = pgTable(
  'channel_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    coreContentVersionId: uuid('core_content_version_id')
      .notNull()
      .references(() => coreContentVersions.id),
    kind: draftKind('kind').notNull(),
    slotAt: timestamp('slot_at', { withTimezone: true }).notNull(),
    status: draftStatus('status').notNull(),
    holdReason: text('hold_reason'),
    currentRevision: integer('current_revision').notNull().default(1),
    /** Null until approved; must equal `current_revision` to dispatch in `review_first` (§10.2). */
    approvedRevision: integer('approved_revision'),
  },
  (t) => [
    unique('channel_drafts_channel_id_unique').on(t.channelId, t.id),
    unique('channel_drafts_channel_kind_slot_unique').on(t.channelId, t.kind, t.slotAt),
    index('channel_drafts_core_content_version_idx').on(t.coreContentVersionId),
    check('channel_drafts_current_revision_positive', sql`current_revision > 0`),
    check('channel_drafts_approved_revision_range', sql`approved_revision IS NULL OR approved_revision BETWEEN 1 AND current_revision`),
    notBlank('channel_drafts_hold_reason_not_blank', 'hold_reason', true),
  ],
);

/**
 * Insert-only: an edit is a new revision. A trigger rejects a body that another channel on the same
 * platform already uses for the same core content version (§10.2, `draft_revisions_same_platform_collision`).
 */
export const draftRevisions = pgTable(
  'draft_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    revision: integer('revision').notNull(),
    body: jsonb('body').notNull(),
    bodySha256: bytea('body_sha256').notNull(),
    mediaItemIds: uuid('media_item_ids').array().notNull().default(sql`'{}'::uuid[]`),
    /** Voice profile version used (design #19). */
    voiceProfileId: uuid('voice_profile_id'),
    /** `system` or the owner's id. */
    createdBy: text('created_by').notNull(),
  },
  (t) => [
    unique('draft_revisions_draft_revision_unique').on(t.draftId, t.revision),
    foreignKey({ name: 'draft_revisions_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    check('draft_revisions_revision_positive', sql`revision > 0`),
    isSha256('draft_revisions_body_sha256_length', 'body_sha256'),
    check('draft_revisions_media_item_ids_no_null', sql`array_position(media_item_ids, NULL) IS NULL`),
    notBlank('draft_revisions_created_by_not_blank', 'created_by'),
  ],
);

/** Append-only. A decision names a revision that exists, of a draft of the same channel. */
export const reviewDecisions = pgTable(
  'review_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    revision: integer('revision').notNull(),
    decision: text('decision').$type<'approve' | 'reject' | 'edit'>().notNull(),
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('review_decisions_decision_known', sql`decision IN ('approve', 'reject', 'edit')`),
    foreignKey({ name: 'review_decisions_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    foreignKey({ name: 'review_decisions_revision_fk', columns: [t.draftId, t.revision], foreignColumns: [draftRevisions.draftId, draftRevisions.revision] }),
  ],
);

// ---------------------------------------------------------------------------------------------
// Sourcing (nuoikenh#93, slice A of design #62 §3). Team level, per niche and language. Discovery,
// dedupe and topic selection (slices B–D) write these; the app never deletes a row. `sources`, the
// table a claim cites, is above (#73).
// ---------------------------------------------------------------------------------------------

/** The languages the MVP sources in: `SUPPORTED_LANGUAGES` of the channel setup (D30, design #61). */
export const SOURCING_LANGUAGES = ['en'] as const;
const isSourcingLanguage = (name: string) => check(name, sql.raw(`language IN (${SOURCING_LANGUAGES.map((l) => `'${l}'`).join(', ')})`));
const oneOf = (name: string, column: string, values: readonly string[]) =>
  check(name, sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`));

export const SOURCE_KINDS = ['rss', 'sitemap', 'serp_query', 'site'] as const;
export const SOURCE_TYPES = ['news', 'reference', 'data', 'other'] as const;
export const CANDIDATE_STATUSES = ['eligible', 'rejected'] as const;
export const REJECT_REASONS = ['wrong_language', 'stale', 'fetch_failed', 'unverifiable', 'off_niche', 'duplicate'] as const;
export const TOPIC_STATUSES = ['selected', 'skipped'] as const;
export const GAP_REASONS = ['no_candidates', 'all_stale', 'all_wrong_language', 'all_unverifiable', 'no_fresh_topic'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];
export type GapReason = (typeof GAP_REASONS)[number];

/** bge-m3 embeddings (#48). */
export const EMBEDDING_DIMENSIONS = 1024;

/** The owner's list of places to look, per niche and language; varied types, news is one of several (D26). */
export const sourceRegistry = pgTable(
  'source_registry',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    language: text('language').notNull(),
    kind: text('kind').$type<(typeof SOURCE_KINDS)[number]>().notNull(),
    /** A feed or sitemap URL, a search query or a site root. */
    locator: text('locator').notNull(),
    sourceType: text('source_type').$type<(typeof SOURCE_TYPES)[number]>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** `system` or the owner's id. */
    addedBy: text('added_by').notNull(),
    lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('source_registry_niche_language_kind_locator_unique').on(t.nicheId, t.language, t.kind, t.locator),
    isSourcingLanguage('source_registry_language_supported'),
    oneOf('source_registry_kind_known', 'kind', SOURCE_KINDS),
    oneOf('source_registry_source_type_known', 'source_type', SOURCE_TYPES),
    notBlank('source_registry_locator_not_blank', 'locator'),
    notBlank('source_registry_added_by_not_blank', 'added_by'),
    notBlank('source_registry_last_error_not_blank', 'last_error', true),
  ],
);

/**
 * A page found by discovery, eligible or rejected with its reason. The text is kept in object storage
 * for claim checking; media found on the page is never stored as an asset (D1), so nothing here points
 * at `assets`.
 */
export const sourceCandidates = pgTable(
  'source_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    registryId: uuid('registry_id')
      .notNull()
      .references(() => sourceRegistry.id),
    /** Canonical form (design #62 §5); `url_sha256` must be its hash, as on `sources`. */
    url: text('url').notNull(),
    urlSha256: bytea('url_sha256').notNull(),
    contentSha256: bytea('content_sha256'),
    title: text('title'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    detectedLanguage: text('detected_language'),
    langConfidence: real('lang_confidence'),
    /** Object storage key of the extracted text. */
    textRef: text('text_ref'),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    status: text('status').$type<(typeof CANDIDATE_STATUSES)[number]>().notNull(),
    rejectReason: text('reject_reason').$type<RejectReason>(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('source_candidates_url_sha256_unique').on(t.urlSha256),
    notBlank('source_candidates_url_not_blank', 'url'),
    check('source_candidates_url_sha256_matches_url', sql`url_sha256 = sha256(convert_to(url, 'UTF8'))`),
    isSha256('source_candidates_content_sha256_length', 'content_sha256'),
    notBlank('source_candidates_title_not_blank', 'title', true),
    check('source_candidates_detected_language_tag', sql.raw(`detected_language IS NULL OR detected_language ~ '${LANGUAGE_TAG}'`)),
    check('source_candidates_lang_confidence_range', sql`lang_confidence IS NULL OR (lang_confidence >= 0 AND lang_confidence <= 1)`),
    notBlank('source_candidates_text_ref_not_blank', 'text_ref', true),
    oneOf('source_candidates_status_known', 'status', CANDIDATE_STATUSES),
    check('source_candidates_reject_reason_known', sql.raw(`reject_reason IS NULL OR reject_reason IN (${REJECT_REASONS.map((r) => `'${r}'`).join(', ')})`)),
    check('source_candidates_reason_iff_rejected', sql`(status = 'rejected') = (reject_reason IS NOT NULL)`),
    index('source_candidates_registry_idx').on(t.registryId),
    index('source_candidates_embedding_hnsw').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

/** A cluster of candidates about one development, per niche, language and day. */
export const topics = pgTable(
  'topics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    language: text('language').notNull(),
    topicDate: date('topic_date').notNull(),
    title: text('title').notNull(),
    candidateIds: uuid('candidate_ids').array().notNull(),
    centroid: vector('centroid', { dimensions: EMBEDDING_DIMENSIONS }),
    status: text('status').$type<(typeof TOPIC_STATUSES)[number]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('topics_niche_language_date_title_unique').on(t.nicheId, t.language, t.topicDate, t.title),
    /** One selected topic per niche, language and day in the MVP (design #62 §3). */
    uniqueIndex('topics_one_selected_per_day').on(t.nicheId, t.language, t.topicDate).where(sql`status = 'selected'`),
    isSourcingLanguage('topics_language_supported'),
    notBlank('topics_title_not_blank', 'title'),
    check('topics_candidate_ids_present', sql`cardinality(candidate_ids) > 0 AND array_position(candidate_ids, NULL) IS NULL`),
    oneOf('topics_status_known', 'status', TOPIC_STATUSES),
  ],
);

/** An empty slot: no fresh, verifiable topic. Shown on the owner's queue as "no topic today". */
export const coverageGaps = pgTable(
  'coverage_gaps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    language: text('language').notNull(),
    day: date('day').notNull(),
    /** Set when the gap is one channel's (channel history, design #62 §5); null for the whole niche. */
    channelId: uuid('channel_id').references(() => channels.id),
    reason: text('reason').$type<GapReason>().notNull(),
    /** What was found, by reject reason, for the owner. */
    counts: jsonb('counts').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    isSourcingLanguage('coverage_gaps_language_supported'),
    oneOf('coverage_gaps_reason_known', 'reason', GAP_REASONS),
    check('coverage_gaps_counts_object', sql`jsonb_typeof(counts) = 'object'`),
    index('coverage_gaps_niche_day_idx').on(t.nicheId, t.language, t.day),
  ],
);

