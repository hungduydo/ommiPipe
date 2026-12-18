/**
 * Drizzle schema: the cross-cutting tables (nuoikenh#71, data-model.md §11), the shared library
 * (nuoikenh#73, data-model.md §3 and §10) and channels, core content and drafts (nuoikenh#74,
 * data-model.md §10.1) and the channel niche and status periods (nuoikenh#84). drizzle-kit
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
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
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
    // Every draft sits in a real slot, and a slot that holds a draft cannot be removed (TL on #85, design #61 §5).
    foreignKey({
      name: 'channel_drafts_slot_fk',
      columns: [t.channelId, t.kind, t.slotAt],
      foreignColumns: [scheduleSlots.channelId, scheduleSlots.kind, scheduleSlots.slotAt],
    }),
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

/**
 * Which niche a channel was in, day by day (nuoikenh#84, design #61 §2). Append-only: a niche change
 * closes the open row and opens a new one, written by a trigger on `channels` so every path (the api,
 * Directus) keeps it. Days are in the channel's timezone and periods are half-open, `[from_date,
 * to_date)`; `to_date` null is the current niche. #64 attributes each channel-day through this table.
 */
export const channelNichePeriods = pgTable(
  'channel_niche_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    nicheId: uuid('niche_id')
      .notNull()
      .references(() => niches.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_niche_periods_one_open').on(t.channelId).where(sql`to_date IS NULL`),
    index('channel_niche_periods_channel_from_idx').on(t.channelId, t.fromDate),
    index('channel_niche_periods_niche_idx').on(t.nicheId),
    check('channel_niche_periods_order', sql`to_date IS NULL OR to_date >= from_date`),
  ],
);

/**
 * A channel's status over time (nuoikenh#84, design #61 §2): pause and resume history, so paused days
 * are not counted as nurtured days (#64). Append-only like the niche periods, `[from_ts, to_ts)`.
 */
export const channelStatusPeriods = pgTable(
  'channel_status_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    status: text('status').$type<'setup' | 'active' | 'paused' | 'closed'>().notNull(),
    fromTs: timestamp('from_ts', { withTimezone: true }).notNull(),
    toTs: timestamp('to_ts', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('channel_status_periods_one_open').on(t.channelId).where(sql`to_ts IS NULL`),
    index('channel_status_periods_channel_from_idx').on(t.channelId, t.fromTs),
    check('channel_status_periods_status_known', sql`status IN ('setup', 'active', 'paused', 'closed')`),
    check('channel_status_periods_order', sql`to_ts IS NULL OR to_ts >= from_ts`),
  ],
);

// ---------------------------------------------------------------------------------------------
// The schedule (nuoikenh#85, design #61 §5). `schedule.plan` creates the slots of the next 7 local
// days from the posting plan. A slot exists before any content: `draft.adapt` (#62) fills it with the
// `channel_drafts` row of the same (channel_id, kind, slot_at), and a coverage gap leaves it empty.
// ---------------------------------------------------------------------------------------------

/** One slot of a channel's schedule. The unique key makes a rerun or a second worker a no-op. */
export const scheduleSlots = pgTable(
  'schedule_slots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    kind: draftKind('kind').notNull(),
    slotAt: timestamp('slot_at', { withTimezone: true }).notNull(),
    /** The channel-local day the slot belongs to (#64 counts channel-days in the channel's zone). */
    localDay: date('local_day').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('schedule_slots_channel_kind_slot_unique').on(t.channelId, t.kind, t.slotAt),
    unique('schedule_slots_channel_id_unique').on(t.channelId, t.id),
    index('schedule_slots_slot_at_idx').on(t.slotAt),
  ],
);

/**
 * Channels whose posting plan, status or timezone changed (design #61 §5). The `channels` trigger removes the
 * channel's empty future slots and queues the channel here; the next `schedule.plan` sweep refills it
 * from the current plan if it is active, then removes the row. `queued_at` moves on every change, so
 * the sweep removes only the request it served.
 */
export const scheduleReplans = pgTable('schedule_replans', {
  channelId: uuid('channel_id')
    .primaryKey()
    .references(() => channels.id),
  queuedAt: timestamp('queued_at', { withTimezone: true }).notNull(),
});

/** One `schedule.plan` run per channel and local day: the proof it ran once, and why it failed if it did. */
export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    localDay: date('local_day').notNull(),
    outcome: text('outcome').$type<'planned' | 'failed'>().notNull(),
    /** Why the channel was not planned (`invalid_timezone`, `invalid_posting_plan`); null when planned. */
    reason: text('reason'),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: 'schedule_runs_pkey', columns: [t.channelId, t.localDay] }),
    check('schedule_runs_outcome_known', sql`outcome IN ('planned', 'failed')`),
    check('schedule_runs_reason_when_failed', sql`(outcome = 'failed') = (reason IS NOT NULL)`),
    notBlank('schedule_runs_reason_not_blank', 'reason', true),
  ],
);
