import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runMigrations } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// Everything a migration can create in the public schema, as one comparable list.
const SCHEMA_SNAPSHOT = `
  select 'table ' || table_name || ' ' || string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by ordinal_position)
    from information_schema.columns where table_schema = 'public' group by table_name
  union all
  select 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
    from pg_constraint where connamespace = 'public'::regnamespace
  union all
  select 'index ' || indexname || ' ' || indexdef from pg_indexes where schemaname = 'public'
  union all
  select 'function ' || p.oid::regprocedure || ' ' || md5(pg_get_functiondef(p.oid))
    from pg_proc p where p.pronamespace = 'public'::regnamespace
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  union all
  select 'grant ' || table_name || ' ' || grantee || ' ' || privilege_type
    from information_schema.role_table_grants where table_schema = 'public' and grantee = 'app'
  union all
  select 'schema ' || nspname || ' ' || pg_get_userbyid(nspowner) || ' ' || coalesce(nspacl::text, '')
    from pg_namespace where nspname in ('public', 'pgboss')
  union all
  select 'role app_rw ' || rolcanlogin || ' ' || pg_has_role('app_rw', 'app', 'member') from pg_roles where rolname = 'app_rw'
  union all
  select 'type ' || t.typname || ' ' || string_agg(e.enumlabel, ',' order by e.enumsortorder)
    from pg_type t join pg_enum e on e.enumtypid = t.oid where t.typnamespace = 'public'::regnamespace group by t.typname
  union all
  select 'trigger ' || tgrelid::regclass || ' ' || tgname || ' ' || pg_get_triggerdef(oid)
    from pg_trigger where not tgisinternal
  union all
  select 'column grant ' || table_name || '.' || column_name || ' ' || privilege_type
    from information_schema.role_column_grants where table_schema = 'public' and grantee = 'app' and privilege_type = 'UPDATE'
  union all
  select 'row policy_config ' || key || ' v' || version || ' ' || value::text from policy_config
  union all
  select 'rows audit_log ' || count(*) from audit_log
  order by 1`;

describe('migrations', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
  });
  afterAll(() => db.drop());

  it('create the 35 tables, the view and the twenty-four functions on an empty database', async () => {
    await runMigrations(db.pool);
    const tables = await db.pool.query<{ table_name: string; table_type: string }>(
      `select table_name, table_type from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(tables.rows).toEqual([
      { table_name: 'assets', table_type: 'BASE TABLE' },
      { table_name: 'audit_log', table_type: 'BASE TABLE' },
      { table_name: 'channel_drafts', table_type: 'BASE TABLE' },
      { table_name: 'channel_mode_changes', table_type: 'BASE TABLE' },
      { table_name: 'channel_niche_periods', table_type: 'BASE TABLE' },
      { table_name: 'channel_status_periods', table_type: 'BASE TABLE' },
      { table_name: 'channel_tokens', table_type: 'BASE TABLE' },
      { table_name: 'channels', table_type: 'BASE TABLE' },
      { table_name: 'consents', table_type: 'BASE TABLE' },
      { table_name: 'core_content_versions', table_type: 'BASE TABLE' },
      { table_name: 'core_contents', table_type: 'BASE TABLE' },
      { table_name: 'cost_ledger', table_type: 'BASE TABLE' },
      { table_name: 'coverage_gaps', table_type: 'BASE TABLE' },
      { table_name: 'draft_revisions', table_type: 'BASE TABLE' },
      { table_name: 'draft_transitions', table_type: 'BASE TABLE' },
      { table_name: 'legal_holds', table_type: 'BASE TABLE' },
      { table_name: 'niches', table_type: 'BASE TABLE' },
      { table_name: 'oauth_state_uses', table_type: 'BASE TABLE' },
      { table_name: 'platform_warnings', table_type: 'BASE TABLE' },
      { table_name: 'policy_config', table_type: 'BASE TABLE' },
      { table_name: 'policy_config_current', table_type: 'VIEW' },
      { table_name: 'policy_keys', table_type: 'BASE TABLE' },
      { table_name: 'publication_events', table_type: 'BASE TABLE' },
      { table_name: 'publications', table_type: 'BASE TABLE' },
      { table_name: 'publish_attempts', table_type: 'BASE TABLE' },
      { table_name: 'review_decisions', table_type: 'BASE TABLE' },
      { table_name: 'rights_decisions', table_type: 'BASE TABLE' },
      { table_name: 'schedule_replans', table_type: 'BASE TABLE' },
      { table_name: 'schedule_runs', table_type: 'BASE TABLE' },
      { table_name: 'schedule_slots', table_type: 'BASE TABLE' },
      { table_name: 'source_candidates', table_type: 'BASE TABLE' },
      { table_name: 'source_registry', table_type: 'BASE TABLE' },
      { table_name: 'sources', table_type: 'BASE TABLE' },
      { table_name: 'topics', table_type: 'BASE TABLE' },
      { table_name: 'voice_profile_decisions', table_type: 'BASE TABLE' },
      { table_name: 'voice_profiles', table_type: 'BASE TABLE' },
    ]);
    const functions = await db.pool.query<{ name: string; secdef: boolean }>(
      // pgvector's own functions (nuoikenh#93) are members of the extension, not ours.
      `select proname as name, prosecdef as secdef from pg_proc p where pronamespace = 'public'::regnamespace
         and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
       order by 1`,
    );
    const extensions = await db.pool.query(`select extname, extnamespace::regnamespace::text as schema from pg_extension where extname = 'vector'`);
    expect(extensions.rows).toEqual([{ extname: 'vector', schema: 'public' }]);
    expect(functions.rows).toEqual([
      // nuoikenh#92: the only way to approve, with the owner's rights (TL ruling).
      { name: 'approve_voice_profile', secdef: true },
      // nuoikenh#94: both read and write tables the caller may not; search_path pinned (#84).
      { name: 'channel_drafts_guard', secdef: true },
      { name: 'channel_periods_append_only', secdef: false },
      { name: 'channel_periods_follow', secdef: true },
      { name: 'channel_periods_no_truncate', secdef: false },
      { name: 'channel_periods_open', secdef: true },
      { name: 'channels_prune_slots', secdef: true },
      { name: 'channels_timezone_known', secdef: false },
      { name: 'decrypt_token', secdef: true },
      { name: 'draft_revisions_same_platform_collision', secdef: false },
      { name: 'eligibility', secdef: false },
      { name: 'niches_never_deleted', secdef: false },
      { name: 'policy_value_ok', secdef: false },
      { name: 'prune_empty_slots', secdef: true },
      { name: 'publications_deleted_once', secdef: false },
      { name: 'publish_attempts_transition', secdef: false },
      { name: 'release_legal_hold', secdef: true },
      { name: 'retention_audit_purge', secdef: true },
      { name: 'revoke_consent', secdef: true },
      { name: 'rights_decisions_subject_exists', secdef: false },
      { name: 'set_policy', secdef: true },
      { name: 'set_review_mode', secdef: true },
      { name: 'voice_profiles_guard', secdef: false },
      { name: 'voice_rows_kept', secdef: false },
    ]);
  });

  it('seed the six policy keys from data-model §11.1 and ai_ism.en (nuoikenh#92), each change logged', async () => {
    const current = await db.pool.query<{ key: string; value: number; version: number }>(
      `select key, value, version from policy_config_current where key <> 'ai_ism.en' order by key`,
    );
    expect(current.rows).toEqual([
      { key: 'collision.band_low', value: 0.6, version: 1 },
      { key: 'collision.same_platform', value: 0.84, version: 1 },
      { key: 'dedupe.source_near_duplicate', value: 0.88, version: 1 },
      { key: 'freshness.news_days', value: 3, version: 1 },
      { key: 'freshness.reference_days', value: 365, version: 1 },
      { key: 'history.channel_repeat', value: 0.84, version: 1 },
      { key: 'history.window_days', value: 90, version: 1 },
      { key: 'retention.audit_months', value: 24, version: 1 },
    ]);
    const logged = await db.pool.query(`select 1 from audit_log where action = 'policy.changed' and actor_kind = 'system'`);
    expect(logged.rowCount).toBe(9);
  });

  it('change nothing when run again', async () => {
    const before = await db.pool.query(SCHEMA_SNAPSHOT);
    await runMigrations(db.pool);
    const after = await db.pool.query(SCHEMA_SNAPSHOT);
    expect(after.rows).toEqual(before.rows);
    expect(before.rows.length).toBeGreaterThan(50);
    const applied = await db.pool.query('select count(*)::int as n from drizzle.__drizzle_migrations');
    expect(applied.rows[0]).toEqual({ n: 15 });
  });
});
