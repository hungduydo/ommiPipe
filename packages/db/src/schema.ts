/**
 * Drizzle schema: the cross-cutting tables (nuoikenh#71, data-model.md §11), the shared library
 * (nuoikenh#73, data-model.md §3 and §10) and channels, core content and drafts (nuoikenh#74,
 * data-model.md §10.1), the channel niche and status periods (nuoikenh#84) and the channel tokens
 * (nuoikenh#86). drizzle-kit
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
  real,
  text,
  timestamp,
  unique,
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
    /** IANA name; the channels_timezone_known trigger refuses a zone Postgres does not know (#84). */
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
    // Target of channel_tokens' (channel_id, platform) key, so a token row names its channel's platform (#86).
    unique('channels_id_platform_unique').on(t.id, t.platform),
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

// ---------------------------------------------------------------------------------------------
// Channel voice (nuoikenh#92, slice A of design #19 §2). A profile is versioned per channel; at most one
// version is approved and at most one is a draft. Approving supersedes the approved one in the same
// transaction (approve_voice_profile()). Rows are never deleted; decisions are append-only.
// ---------------------------------------------------------------------------------------------

export const VOICE_PROFILE_STATUSES = ['draft', 'approved', 'superseded'] as const;
export type VoiceProfileStatus = (typeof VOICE_PROFILE_STATUSES)[number];

export const voiceProfiles = pgTable(
  'voice_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id),
    version: integer('version').notNull(),
    /** The profile of design #19 §3, checked by the zod schemas in @nuoikenh/domain. */
    profile: jsonb('profile').notNull().default({}),
    status: text('status').$type<VoiceProfileStatus>().notNull().default('draft'),
    /** `system` or the owner's id. */
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    /** The owner who approved this version; set once, on approval. */
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
  },
  (t) => [
    unique('voice_profiles_channel_version_unique').on(t.channelId, t.version),
    unique('voice_profiles_channel_id_unique').on(t.channelId, t.id),
    uniqueIndex('voice_profiles_one_approved').on(t.channelId).where(sql`status = 'approved'`),
    uniqueIndex('voice_profiles_one_draft').on(t.channelId).where(sql`status = 'draft'`),
    check('voice_profiles_version_positive', sql`version > 0`),
    check('voice_profiles_status_known', sql.raw(`status IN (${VOICE_PROFILE_STATUSES.map((s) => `'${s}'`).join(', ')})`)),
    check('voice_profiles_profile_object', sql`jsonb_typeof(profile) = 'object'`),
    check('voice_profiles_profile_size', sql`octet_length(profile::text) <= 32768`),
    check('voice_profiles_approval_when_approved', sql`(status = 'draft') = (approved_by IS NULL) AND (status = 'draft') = (approved_at IS NULL)`),
    notBlank('voice_profiles_created_by_not_blank', 'created_by'),
  ],
);

/** Append-only: the owner's decisions on a channel's profile versions (design #19 §6 row 6). */
export const voiceProfileDecisions = pgTable(
  'voice_profile_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    profileId: uuid('profile_id').notNull(),
    decision: text('decision').$type<'approve' | 'request_changes'>().notNull(),
    note: text('note'),
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: 'voice_profile_decisions_profile_same_channel_fk', columns: [t.channelId, t.profileId], foreignColumns: [voiceProfiles.channelId, voiceProfiles.id] }),
    check('voice_profile_decisions_decision_known', sql`decision IN ('approve', 'request_changes')`),
    check('voice_profile_decisions_note_for_changes', sql`decision <> 'request_changes' OR (note IS NOT NULL AND note ~ '\\S')`),
    notBlank('voice_profile_decisions_note_not_blank', 'note', true),
    index('voice_profile_decisions_profile_idx').on(t.profileId),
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
    // Lets a publish attempt name the exact body it sent (nuoikenh#82).
    unique('draft_revisions_draft_revision_body_unique').on(t.draftId, t.revision, t.bodySha256),
    foreignKey({ name: 'draft_revisions_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    // The pinned voice profile belongs to the draft's own channel (nuoikenh#92, design #19 §6 row 2).
    foreignKey({ name: 'draft_revisions_voice_profile_same_channel_fk', columns: [t.channelId, t.voiceProfileId], foreignColumns: [voiceProfiles.channelId, voiceProfiles.id] }),
    check('draft_revisions_revision_positive', sql`revision > 0`),
    isSha256('draft_revisions_body_sha256_length', 'body_sha256'),
    check('draft_revisions_media_item_ids_no_null', sql`array_position(media_item_ids, NULL) IS NULL`),
    notBlank('draft_revisions_created_by_not_blank', 'created_by'),
  ],
);

/**
 * The draft state machine (nuoikenh#94, design #63 §1): the only status changes a draft may make. The
 * `channel_drafts_guard` trigger refuses every other pair, for every role. `rejected` has no outgoing
 * pair, so nothing brings a rejected draft back. Seeded by the migration; the app only reads it.
 */
export const draftTransitions = pgTable(
  'draft_transitions',
  {
    fromStatus: draftStatus('from_status').notNull(),
    toStatus: draftStatus('to_status').notNull(),
  },
  (t) => [primaryKey({ name: 'draft_transitions_pkey', columns: [t.fromStatus, t.toStatus] })],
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
    /** The owner's words for a reject (required, nuoikenh#104); null for approve and edit. */
    reason: text('reason'),
  },
  (t) => [
    check('review_decisions_decision_known', sql`decision IN ('approve', 'reject', 'edit')`),
    check('review_decisions_reject_reason', sql`(decision = 'reject') = (reason IS NOT NULL AND reason ~ '\\S')`),
    foreignKey({ name: 'review_decisions_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    foreignKey({ name: 'review_decisions_revision_fk', columns: [t.draftId, t.revision], foreignColumns: [draftRevisions.draftId, draftRevisions.revision] }),
  ],
);

// ---------------------------------------------------------------------------------------------
// Rights decisions and consents (nuoikenh#81, slice B, data-model §3 and §4, mapped to §10: no
// brand, no atoms). Append-only for the app: a correction or renewal is a new row. `eligibility()`
// in the migration reads them; see src/eligibility.ts.
// ---------------------------------------------------------------------------------------------

export const RIGHTS_SUBJECT_KINDS = ['source', 'asset'] as const;
export type RightsSubjectKind = (typeof RIGHTS_SUBJECT_KINDS)[number];

/**
 * The rights history of one source or asset (BA rule 1, 5): one chain, each decision superseding the
 * one before. `eligibility()` walks back from the newest and takes the first with `effective_from <= at`.
 * `valid_until` is the first ineligible instant (exclusive, UTC); a row without it records why.
 */
export const rightsDecisions = pgTable(
  'rights_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectKind: text('subject_kind').$type<RightsSubjectKind>().notNull(),
    /** A `sources` or `assets` id; a trigger checks that it exists. */
    subjectId: uuid('subject_id').notNull(),
    classification: rightsClass('classification').notNull(),
    verdict: rightsVerdict('verdict').notNull(),
    /** Required unless the verdict is `ineligible`. */
    evidenceRef: text('evidence_ref'),
    permittedUses: text('permitted_uses').array().notNull().default(sql`'{}'::text[]`),
    permittedPlatforms: platform('permitted_platforms').array().notNull().default(sql`'{}'::platform[]`),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    noExpiryReason: noExpiryReason('no_expiry_reason'),
    reviewerId: uuid('reviewer_id').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    /** The decision this one corrects; same subject, and each decision is superseded at most once. */
    supersedesId: uuid('supersedes_id'),
    createdAt: createdAt(),
    createdBy: uuid('created_by'),
  },
  (t) => [
    check('rights_decisions_subject_kind_known', sql.raw(`subject_kind IN (${RIGHTS_SUBJECT_KINDS.map((k) => `'${k}'`).join(', ')})`)),
    check('rights_decisions_eligible_needs_evidence', sql`verdict = 'ineligible' OR evidence_ref IS NOT NULL`),
    notBlank('rights_decisions_evidence_ref_not_blank', 'evidence_ref', true),
    check('rights_decisions_expiry_or_reason', sql`(valid_until IS NULL) = (no_expiry_reason IS NOT NULL)`),
    check('rights_decisions_valid_after_effective', sql`valid_until IS NULL OR valid_until > effective_from`),
    check('rights_decisions_fact_only_on_sources', sql`classification <> 'FACT' OR subject_kind = 'source'`),
    noEmptyEntries('rights_decisions_permitted_uses_entries', 'permitted_uses'),
    check('rights_decisions_permitted_platforms_no_null', sql`array_position(permitted_platforms, NULL) IS NULL`),
    check('rights_decisions_not_self_superseding', sql`supersedes_id IS DISTINCT FROM id`),
    unique('rights_decisions_subject_id_unique').on(t.subjectKind, t.subjectId, t.id),
    unique('rights_decisions_supersedes_once').on(t.supersedesId),
    // With supersedes_once and the same-subject key, the history of a subject is one chain: every
    // later decision must supersede the newest one (TL on #81, data-model §4 rule 1).
    uniqueIndex('rights_decisions_one_root')
      .on(t.subjectKind, t.subjectId)
      .where(sql`supersedes_id IS NULL`),
    foreignKey({
      name: 'rights_decisions_supersedes_same_subject_fk',
      columns: [t.subjectKind, t.subjectId, t.supersedesId],
      foreignColumns: [t.subjectKind, t.subjectId, t.id],
    }),
    index('rights_decisions_subject_effective_idx').on(t.subjectKind, t.subjectId, t.effectiveFrom.desc()),
    index('rights_decisions_valid_until_idx')
      .on(t.validUntil)
      .where(sql`valid_until IS NOT NULL`),
  ],
);

/**
 * A person's consent for a consent-dependent asset (a recorded voice, a likeness). Insert-only for
 * the app; `revoke_consent()` sets `revoked_at` once and logs it.
 */
export const consents = pgTable(
  'consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personRef: text('person_ref').notNull(),
    /** The uses the person agreed to; `eligibility()` needs the proposed use in it. */
    scope: text('scope').array().notNull(),
    evidenceRef: text('evidence_ref').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    createdBy: uuid('created_by'),
  },
  () => [
    notBlank('consents_person_ref_not_blank', 'person_ref'),
    notBlank('consents_evidence_ref_not_blank', 'evidence_ref'),
    check('consents_scope_not_empty', sql`cardinality(scope) > 0`),
    noEmptyEntries('consents_scope_entries', 'scope'),
    check('consents_valid_after_effective', sql`valid_until IS NULL OR valid_until > effective_from`),
  ],
);

// ---------------------------------------------------------------------------------------------------
// Slice D (nuoikenh#82, data-model §3, §5, §10.1): publish attempts, publications and their events.
// ---------------------------------------------------------------------------------------------------

/**
 * One try at publishing a draft revision. It starts `pending`; a platform id makes it `succeeded`, a
 * definite error `failed`, a timeout or 5xx after send `uncertain` (§5). A trigger allows only those
 * moves and `uncertain → succeeded | failed`. The idempotency key (draft, revision, body) is unique among
 * attempts that are not `failed`, so a retry is refused while one is pending, uncertain or succeeded
 * (TL on #82). `app` inserts without the outcome columns and updates only those.
 */
export const publishAttempts = pgTable(
  'publish_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    revision: integer('revision').notNull(),
    bodySha256: bytea('body_sha256').notNull(),
    /** `draft_id:revision:body hex`, the key the adapters send (§10.1). */
    idempotencyKey: text('idempotency_key')
      .notNull()
      .generatedAlwaysAs(sql`draft_id::text || ':' || revision::text || ':' || encode(body_sha256, 'hex')`),
    attemptNo: integer('attempt_no').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    outcome: attemptOutcome('outcome').notNull().default('pending'),
    externalId: text('external_id'),
    error: jsonb('error'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** Set once when reconciliation gives up and a human must decide (§5); the outcome stays `uncertain`. */
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    /** The folded `checkEligibility()` result that allowed this attempt (§4, nuoikenh#81). */
    eligibilitySnapshot: jsonb('eligibility_snapshot').notNull(),
  },
  (t) => [
    unique('publish_attempts_channel_id_unique').on(t.channelId, t.id),
    unique('publish_attempts_draft_revision_attempt_unique').on(t.draftId, t.revision, t.attemptNo),
    // Target of publications' (attempt_id, draft_id, external_id) key: a publication names a succeeded
    // attempt of the same draft with the same post id (TL review of nuoikenh#82).
    unique('publish_attempts_id_draft_external_unique').on(t.id, t.draftId, t.externalId),
    uniqueIndex('publish_attempts_idempotency_key_live')
      .on(t.idempotencyKey)
      .where(sql`outcome <> 'failed'`),
    index('publish_attempts_open_idx')
      .on(t.outcome)
      .where(sql`outcome IN ('pending', 'uncertain')`),
    foreignKey({ name: 'publish_attempts_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    foreignKey({
      name: 'publish_attempts_revision_body_fk',
      columns: [t.draftId, t.revision, t.bodySha256],
      foreignColumns: [draftRevisions.draftId, draftRevisions.revision, draftRevisions.bodySha256],
    }),
    check('publish_attempts_attempt_no_positive', sql`attempt_no >= 1`),
    isSha256('publish_attempts_body_sha256_length', 'body_sha256'),
    check('publish_attempts_succeeded_has_external_id', sql`outcome <> 'succeeded' OR external_id IS NOT NULL`),
    check('publish_attempts_external_id_only_when_succeeded', sql`external_id IS NULL OR outcome = 'succeeded'`),
    notBlank('publish_attempts_external_id_not_blank', 'external_id', true),
    check('publish_attempts_finished_when_final', sql`(outcome IN ('succeeded', 'failed')) = (finished_at IS NOT NULL)`),
    check('publish_attempts_escalated_not_pending', sql`escalated_at IS NULL OR outcome <> 'pending'`),
    check('publish_attempts_eligibility_snapshot_object', sql`jsonb_typeof(eligibility_snapshot) = 'object'`),
  ],
);

/** A post that is live (or was). `deleted_at` is set once, after a `deletion_confirmed` event (§5). */
export const publications = pgTable(
  'publications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    /** The attempt that confirmed it. */
    attemptId: uuid('attempt_id').notNull(),
    externalId: text('external_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('publications_channel_id_unique').on(t.channelId, t.id),
    unique('publications_channel_external_id_unique').on(t.channelId, t.externalId),
    unique('publications_attempt_unique').on(t.attemptId),
    index('publications_channel_published_idx').on(t.channelId, t.publishedAt.desc()),
    foreignKey({ name: 'publications_draft_same_channel_fk', columns: [t.channelId, t.draftId], foreignColumns: [channelDrafts.channelId, channelDrafts.id] }),
    foreignKey({ name: 'publications_attempt_same_channel_fk', columns: [t.channelId, t.attemptId], foreignColumns: [publishAttempts.channelId, publishAttempts.id] }),
    // Only a succeeded attempt carries an external_id, so this ties a publication to one (nuoikenh#82).
    foreignKey({
      name: 'publications_attempt_succeeded_fk',
      columns: [t.attemptId, t.draftId, t.externalId],
      foreignColumns: [publishAttempts.id, publishAttempts.draftId, publishAttempts.externalId],
    }),
    notBlank('publications_external_id_not_blank', 'external_id'),
  ],
);

/** Append-only. At most one `deletion_confirmed` per publication, so a second is a no-op (§5). */
export const publicationEvents = pgTable(
  'publication_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id').notNull(),
    publicationId: uuid('publication_id').notNull(),
    kind: pubEventKind('kind').notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    /** `platform`, `reconcile`, or the owner's id. */
    actor: text('actor').notNull(),
    reason: text('reason'),
    payload: jsonb('payload'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('publication_events_one_deletion')
      .on(t.publicationId)
      .where(sql`kind = 'deletion_confirmed'`),
    index('publication_events_publication_idx').on(t.publicationId, t.observedAt),
    foreignKey({ name: 'publication_events_publication_same_channel_fk', columns: [t.channelId, t.publicationId], foreignColumns: [publications.channelId, publications.id] }),
    notBlank('publication_events_actor_not_blank', 'actor'),
    notBlank('publication_events_reason_not_blank', 'reason', true),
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

/**
 * One platform token per channel, envelope-encrypted in Node (nuoikenh#86, design #61 §2 "Token keys
 * and roles"). The token is encrypted with a fresh data key (AES-256-GCM) and the data key is wrapped
 * with the KEK named by `key_id`; both use `channel_id || platform` as additional data, so an envelope
 * copied onto another channel's row does not decrypt. `app` never selects the envelope columns; only
 * `decrypt_token()` returns them, to the `connector` and `publisher` roles.
 */
export const channelTokens = pgTable(
  'channel_tokens',
  {
    channelId: uuid('channel_id').primaryKey(),
    platform: platform('platform').notNull(),
    keyId: text('key_id').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    tokenIv: bytea('token_iv').notNull(),
    tokenTag: bytea('token_tag').notNull(),
    dekWrapped: bytea('dek_wrapped').notNull(),
    dekIv: bytea('dek_iv').notNull(),
    dekTag: bytea('dek_tag').notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Null until `tokens.check` has run; false shows "access missing" and holds dispatch. */
    lastCheckOk: boolean('last_check_ok'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastCheckReason: text('last_check_reason'),
  },
  (t) => [
    foreignKey({ name: 'channel_tokens_channel_platform_fk', columns: [t.channelId, t.platform], foreignColumns: [channels.id, channels.platform] }),
    notBlank('channel_tokens_key_id_not_blank', 'key_id'),
    check('channel_tokens_ciphertext_not_empty', sql`length(ciphertext) > 0`),
    check('channel_tokens_iv_lengths', sql`length(token_iv) = 12 AND length(dek_iv) = 12`),
    check('channel_tokens_tag_lengths', sql`length(token_tag) = 16 AND length(dek_tag) = 16`),
    check('channel_tokens_dek_length', sql`length(dek_wrapped) = 32`),
    check('channel_tokens_scopes_no_null', sql`array_position(scopes, NULL) IS NULL`),
    check('channel_tokens_failed_check_has_reason', sql`(last_check_ok IS FALSE) = (last_check_reason IS NOT NULL)`),
    check('channel_tokens_checked_together', sql`(last_check_ok IS NULL) = (last_checked_at IS NULL)`),
  ],
);

/**
 * OAuth `state` values already used (nuoikenh#86). The state is signed and expires after minutes; this
 * table makes it single-use: the callback inserts the nonce first, so a replay hits the primary key.
 */
export const oauthStateUses = pgTable(
  'oauth_state_uses',
  {
    nonce: text('nonce').primaryKey(),
    platform: platform('platform').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  () => [check('oauth_state_uses_nonce_format', sql`nonce ~ '^[A-Za-z0-9_-]{22,64}$'`)],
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

