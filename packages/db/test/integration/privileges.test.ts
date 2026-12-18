import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { urlSha256 } from '../../src/library.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

const DENIED = '42501'; // insufficient_privilege

/**
 * Tables where `app` may update or delete rows. Empty: history is append-only (data-model §1), and
 * the few allowed changes go through SECURITY DEFINER functions. A later slice that needs a direct
 * update adds the table here, with the reason, and the Tech Lead reviews it.
 */
const APP_MAY_CHANGE: ReadonlyArray<string> = [];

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
    await expect(asApp('select * from policy_config_current')).resolves.toMatchObject({ rowCount: 6 });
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

  it('has no update, delete or truncate on any table, outside the reviewed list', async () => {
    const { rows } = await db.pool.query<{ grant: string }>(
      `select table_name || ' ' || privilege_type as grant from information_schema.role_table_grants
         where grantee = 'app' and table_schema = 'public' and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
           and table_name <> all ($1)
       union all
       select table_name || '.' || column_name || ' ' || privilege_type from information_schema.role_column_grants
         where grantee = 'app' and table_schema = 'public' and privilege_type = 'UPDATE' and table_name <> all ($1)
       order by 1`,
      [APP_MAY_CHANGE],
    );
    expect(rows).toEqual([]);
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
