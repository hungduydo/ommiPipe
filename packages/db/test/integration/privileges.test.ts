import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { urlSha256 } from '../../src/library.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

const DENIED = '42501'; // insufficient_privilege

/**
 * The only updates `app` may make, as `table.column UPDATE`. History is append-only (data-model §1),
 * and the other allowed changes go through SECURITY DEFINER functions. A slice that needs another
 * direct update adds it here, with the reason, and the Tech Lead reviews it. No DELETE or TRUNCATE.
 */
const APP_MAY_CHANGE: ReadonlyArray<string> = [
  // A draft moves through its statuses and revisions (#63, data-model §10.2).
  'channel_drafts.approved_revision UPDATE',
  'channel_drafts.current_revision UPDATE',
  'channel_drafts.hold_reason UPDATE',
  // Reschedule only (nuoikenh#104): channel_drafts_guard allows a new slot_at only for missed → awaiting_review.
  'channel_drafts.slot_at UPDATE',
  'channel_drafts.status UPDATE',
  // Channel settings and activation (#61). Not platform or account, and not review_mode: that switch
  // goes only through set_review_mode() (#63), with its channel_mode_changes row (D28, ADR-017).
  'channels.display_name UPDATE',
  'channels.language UPDATE',
  'channels.niche_id UPDATE',
  'channels.nurtured_from UPDATE',
  'channels.posting_plan UPDATE',
  'channels.status UPDATE',
  'channels.timezone UPDATE',
  'channels.token_ref UPDATE',
  // An attempt's outcome moves only as the publish_attempts_transition trigger allows (#82, §5).
  'publish_attempts.error UPDATE',
  'publish_attempts.escalated_at UPDATE',
  'publish_attempts.external_id UPDATE',
  'publish_attempts.finished_at UPDATE',
  'publish_attempts.outcome UPDATE',
  // Set once, after a deletion_confirmed event (publications_deleted_once, #82, §5).
  'publications.deleted_at UPDATE',
  // A reconnect or refresh replaces the envelope, and tokens.check records its result (#86). app never
  // reads the envelope columns (see the test below); channel_id and platform never change.
  'channel_tokens.ciphertext UPDATE',
  'channel_tokens.dek_iv UPDATE',
  'channel_tokens.dek_tag UPDATE',
  'channel_tokens.dek_wrapped UPDATE',
  'channel_tokens.expires_at UPDATE',
  'channel_tokens.key_id UPDATE',
  'channel_tokens.last_check_ok UPDATE',
  'channel_tokens.last_check_reason UPDATE',
  'channel_tokens.last_checked_at UPDATE',
  'channel_tokens.refreshed_at UPDATE',
  'channel_tokens.scopes UPDATE',
  'channel_tokens.token_iv UPDATE',
  'channel_tokens.token_tag UPDATE',
  // schedule.plan removes the re-plan requests it served (TL on #85, design #61 §5). Slots themselves are
  // removed only by prune_empty_slots(), never by app.
  'schedule_replans DELETE',
  // Sourcing (nuoikenh#93, design #62): the owner switches a registry entry and its type, discovery records
  // the last fetch (slice B), dedupe sets a candidate's status, reason and embedding (slice C), and
  // topic.select a topic's status (slice D). Niche, language, URL and hashes never change.
  'source_candidates.embedding UPDATE',
  'source_candidates.reject_reason UPDATE',
  'source_candidates.status UPDATE',
  'source_registry.enabled UPDATE',
  'source_registry.last_error UPDATE',
  'source_registry.last_ok_at UPDATE',
  'source_registry.source_type UPDATE',
  'topics.status UPDATE',
  // A draft voice profile's content; the trigger allows it only while the row is a draft. Status and
  // approval change only through approve_voice_profile() (nuoikenh#92, TL ruling).
  'voice_profiles.profile UPDATE',
];

/** The tables of nuoikenh#74 and #81: `app` reads and inserts in each. */
const SLICE_A2_TABLES = [
  'niches',
  'channels',
  'platform_warnings',
  'channel_mode_changes',
  'core_contents',
  'core_content_versions',
  'channel_drafts',
  'draft_revisions',
  'review_decisions',
  'rights_decisions', // nuoikenh#81
  'consents', // nuoikenh#81; revoked only through revoke_consent()
  'publish_attempts', // nuoikenh#82; inserted without the outcome columns
  'publications', // nuoikenh#82
  'publication_events', // nuoikenh#82
];

/** nuoikenh#85: `schedule.plan` inserts slots and run rows; nobody but the owner changes or removes them. */
const SCHEDULE_TABLES = ['schedule_slots', 'schedule_runs'];

/** nuoikenh#84: written only by the SECURITY DEFINER triggers on `channels`; `app` only reads them. */
const READ_ONLY_TABLES = ['channel_niche_periods', 'channel_status_periods'];

describe('the app role', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  // Runs `sql` as `app` in a transaction that is always rolled back.
  const asApp = async (sql: string, values: unknown[] = []) => {
    const client: pg.PoolClient = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role app');
      return await client.query(sql, values);
    } finally {
      await client.query('rollback');
      client.release();
    }
  };

  it('inserts and reads audit, ledger and hold rows', async () => {
    await expect(asApp(`insert into audit_log (actor_kind, actor, action, subject_type) values ('job', 'x', 'y', 'z')`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp(`insert into cost_ledger (occurred_at, kind, provider, units, unit, cost_usd) values (now(), 'tts', 'flite', 1, 's', 0)`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp(`insert into legal_holds (basis, set_by) values ('b', 'owner')`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp('select * from policy_config_current')).resolves.toMatchObject({ rowCount: 7 });
  });

  it.each(['audit_log', 'cost_ledger', 'legal_holds', 'policy_config', 'policy_keys', 'sources', 'assets'])('gets permission denied on update and delete of %s', async (table) => {
    await expect(asApp(`update ${table} set created_at = created_at`.replace('policy_keys set created_at = created_at', 'policy_keys set description = description'))).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`delete from ${table}`)).rejects.toMatchObject({ code: DENIED });
  });

  it('cannot write policy rows directly: changes go through set_policy', async () => {
    await expect(
      asApp(`insert into policy_config (key, version, value, changed_by_kind, changed_by, reason) values ('history.window_days', 9, '1', 'owner', 'o', 'r')`),
    ).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`insert into policy_keys (key, description, value_schema) values ('a.b', 'd', 'days')`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`select set_policy('history.window_days', '45', 'owner', 'owner', 'through the function')`)).resolves.toMatchObject({ rowCount: 1 });
  });

  it('can run the purge and release functions, nothing else in the schema', async () => {
    await expect(asApp('select retention_audit_purge()')).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp('truncate audit_log')).rejects.toMatchObject({ code: DENIED });
  });

  it('reads and inserts library rows (nuoikenh#73)', async () => {
    await expect(asApp(`insert into sources (url, url_sha256, originator) values ($1, $2, 'Example')`, ['https://example.com/app', urlSha256('https://example.com/app')])).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp(`insert into assets (kind, storage_key, sha256) values ('image', 'a/b.png', $1)`, [randomBytes(32)])).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp('select * from sources, assets')).resolves.toBeDefined();
  });

  it.each([
    ['create a table', 'create table t (id int)'],
    ['drop a table', 'drop table sources'],
    ['alter a table', 'alter table assets add column note text'],
    ['add an enum value', `alter type platform add value 'x'`],
    ['create a schema', 'create schema s'],
  ])('cannot %s', async (_, sql) => {
    await expect(asApp(sql)).rejects.toMatchObject({ code: DENIED });
  });

  it('has no update, delete or truncate on any table, except the reviewed update columns', async () => {
    const { rows } = await db.pool.query<{ grant: string }>(
      `select table_name || ' ' || privilege_type as grant from information_schema.role_table_grants
         where grantee = 'app' and table_schema = 'public' and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
       union all
       select table_name || '.' || column_name || ' ' || privilege_type from information_schema.role_column_grants
         where grantee = 'app' and table_schema = 'public' and privilege_type = 'UPDATE'
       order by 1`,
    );
    expect(rows.map((r) => r.grant)).toEqual([...APP_MAY_CHANGE].sort());
  });

  it.each(SLICE_A2_TABLES)('reads and inserts %s, but cannot update its id or delete (nuoikenh#74, #81, #82)', async (table) => {
    const { rows } = await db.pool.query<{ privilege: string }>(
      `select privilege_type as privilege from information_schema.role_table_grants where grantee = 'app' and table_name = $1 order by 1`,
      [table],
    );
    // channels and publish_attempts: insert is granted per column (without review_mode, and without the
    // outcome columns, so an attempt always starts pending).
    expect(rows.map((r) => r.privilege)).toEqual(['channels', 'publish_attempts'].includes(table) ? ['SELECT'] : ['INSERT', 'SELECT']);
    await expect(asApp(`update ${table} set id = id`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`delete from ${table}`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`truncate ${table}`)).rejects.toMatchObject({ code: DENIED });
  });

  it.each(SCHEDULE_TABLES)('reads and inserts %s, never updates, deletes or truncates (nuoikenh#85)', async (table) => {
    const { rows } = await db.pool.query<{ privilege: string }>(
      `select privilege_type as privilege from information_schema.role_table_grants where grantee = 'app' and table_name = $1 order by 1`,
      [table],
    );
    expect(rows.map((r) => r.privilege)).toEqual(['INSERT', 'SELECT']);
    await expect(asApp(`update ${table} set channel_id = channel_id`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`delete from ${table}`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`truncate ${table}`)).rejects.toMatchObject({ code: DENIED });
  });

  it('reads and deletes schedule_replans only, and cannot run prune_empty_slots() itself (nuoikenh#85)', async () => {
    const { rows } = await db.pool.query<{ privilege: string }>(
      `select privilege_type as privilege from information_schema.role_table_grants where grantee = 'app' and table_name = 'schedule_replans' order by 1`,
    );
    expect(rows.map((r) => r.privilege)).toEqual(['DELETE', 'SELECT']);
    await expect(asApp(`insert into schedule_replans (channel_id, queued_at) values (gen_random_uuid(), now())`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`update schedule_replans set queued_at = now()`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`truncate schedule_replans`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`select prune_empty_slots(gen_random_uuid())`)).rejects.toMatchObject({ code: DENIED });
    const exec = await db.pool.query<{ fn: string; app: boolean; public: boolean }>(
      `select p.oid::regprocedure::text as fn, has_function_privilege('app', p.oid, 'EXECUTE') as app,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) as public
         from pg_proc p where p.proname in ('prune_empty_slots', 'channels_prune_slots') order by 1`,
    );
    expect(exec.rows).toEqual([
      { fn: 'channels_prune_slots()', app: false, public: false },
      { fn: 'prune_empty_slots(uuid)', app: false, public: false },
    ]);
  });

  it.each(READ_ONLY_TABLES)('only reads %s (nuoikenh#84)', async (table) => {
    const { rows } = await db.pool.query<{ privilege: string }>(
      `select privilege_type as privilege from information_schema.role_table_grants where grantee = 'app' and table_name = $1 order by 1`,
      [table],
    );
    expect(rows.map((r) => r.privilege)).toEqual(['SELECT']);
    const columns = await db.pool.query(`select 1 from information_schema.column_privileges where grantee = 'app' and table_name = $1 and privilege_type <> 'SELECT'`, [table]);
    expect(columns.rowCount).toBe(0);
  });

  it('every SECURITY DEFINER function pins search_path with pg_temp last, so a caller temp table cannot shadow a table (TL on nuoikenh#84)', async () => {
    const { rows } = await db.pool.query<{ name: string; config: string[] | null }>(
      `select proname as name, proconfig as config from pg_proc where pronamespace = 'public'::regnamespace and prosecdef order by 1`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const { name, config } of rows) {
      const path = (config ?? []).find((c) => c.startsWith('search_path='));
      expect(path, name).toBeDefined();
      const entries = path!.slice('search_path='.length).split(',').map((e) => e.trim().replace(/^"|"$/g, ''));
      expect(entries.at(-1), `${name}: ${path}`).toBe('pg_temp');
      expect(entries[0], `${name}: ${path}`).toBe('pg_catalog');
    }
  });

  it('owns nothing, so it cannot drop or change any object', async () => {
    const { rows } = await db.pool.query(
      `select c.relname from pg_class c where c.relowner = 'app'::regrole
       union all select t.typname from pg_type t where t.typowner = 'app'::regrole
       union all select p.proname from pg_proc p where p.proowner = 'app'::regrole
       union all select n.nspname from pg_namespace n where n.nspowner = 'app'::regrole`,
    );
    expect(rows).toEqual([]);
  });

  describe('through app_rw, the login the api and worker use (nuoikenh#78)', () => {
    let client: pg.Client;

    beforeAll(async () => {
      client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
    });
    afterAll(async () => {
      await client?.end();
    });

    it('connects, reads and inserts in the shared tables', async () => {
      await expect(client.query('insert into sources (url, url_sha256) values ($1, $2)', ['https://example.com/login', urlSha256('https://example.com/login')])).resolves.toMatchObject({ rowCount: 1 });
      await expect(client.query(`insert into assets (kind, storage_key, sha256) values ('audio', 'a/v.wav', $1)`, [randomBytes(32)])).resolves.toMatchObject({ rowCount: 1 });
      await expect(client.query('select count(*)::int as n from sources')).resolves.toMatchObject({ rows: [{ n: 1 }] });
    });

    it('cannot create or drop tables, or change library rows', async () => {
      await expect(client.query('create table t (id int)')).rejects.toMatchObject({ code: DENIED });
      await expect(client.query('drop table assets')).rejects.toMatchObject({ code: DENIED });
      await expect(client.query(`update sources set url = 'https://example.com/other'`)).rejects.toMatchObject({ code: DENIED });
      await expect(client.query('delete from assets')).rejects.toMatchObject({ code: DENIED });
    });
  });
});
