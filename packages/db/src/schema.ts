/**
 * Drizzle schema for the cross-cutting tables (nuoikenh#71, data-model.md §11). drizzle-kit
 * generates the table DDL of each migration from this file; the roles, the view, the functions and
 * the seed rows are hand-written SQL at the end of the migration (see migrations/README.md).
 */
import { sql } from 'drizzle-orm';
import {
  check,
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
