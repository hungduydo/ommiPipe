import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DatabaseLoginError, runMigrations, verifyDatabaseLogin } from '../../src/index.js';
import { migrateFromEnv, type MigrateLog } from '../../src/migrate-run.js';
import { createTestDatabase, TEST_CONNECTOR_PASSWORD, TEST_DIRECTUS_PASSWORD, TEST_RUNTIME_PASSWORD, type TestDatabase } from '../../src/testing.js';

const DENIED = '42501'; // insufficient_privilege

const withUrl = (base: string, change: (url: URL) => void) => {
  const url = new URL(base);
  change(url);
  return url.toString();
};

describe('the app_rw login (nuoikenh#78)', () => {
  let db: TestDatabase;
  let rw: pg.Client;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = new pg.Client({ connectionString: db.runtimeUrl });
    await rw.connect();
  });
  afterAll(async () => {
    await rw?.end();
    await db.drop();
  });

  it('is a plain login role in app that owns only the pgboss schema', async () => {
    const role = await db.pool.query(
      `select rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit, pg_has_role('app_rw', 'app', 'member') as in_app
         from pg_roles where rolname = 'app_rw'`,
    );
    expect(role.rows).toEqual([{ rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolinherit: true, in_app: true }]);
    const owned = await db.pool.query(`select nspname from pg_namespace where nspowner = 'app_rw'::regrole order by 1`);
    expect(owned.rows).toEqual([{ nspname: 'pgboss' }]);
    const inPublic = await db.pool.query(
      `select relname from pg_class where relowner = 'app_rw'::regrole and relnamespace = 'public'::regnamespace`,
    );
    expect(inPublic.rows).toEqual([]);
  });

  it('AC2: update and delete on audit_log fail with 42501 and the row is unchanged', async () => {
    const seeded = await db.pool.query<{ id: string }>(
      `insert into audit_log (actor_kind, actor, action, subject_type) values ('owner', 'owner', 'ac2.seed', 'test') returning id`,
    );
    const id = seeded.rows[0]!.id;
    const before = await db.pool.query('select * from audit_log where id = $1', [id]);
    await expect(rw.query(`update audit_log set action = 'tampered' where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query('delete from audit_log where id = $1', [id])).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query('truncate audit_log')).rejects.toMatchObject({ code: DENIED });
    const after = await db.pool.query('select * from audit_log where id = $1', [id]);
    expect(after.rows).toEqual(before.rows);
  });

  it('AC3: inserts and the SECURITY DEFINER functions still work', async () => {
    await expect(
      rw.query(`insert into audit_log (actor_kind, actor, action, subject_type) values ('job', 'worker', 'ac3.insert', 'test')`),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(rw.query(`select set_policy('history.window_days', '60', 'owner', 'owner', 'AC3 as app_rw')`)).resolves.toMatchObject({ rowCount: 1 });
    const hold = await rw.query<{ id: string }>(`insert into legal_holds (basis, set_by) values ('AC3', 'owner') returning id`);
    await expect(rw.query(`select release_legal_hold($1, 'owner', 'AC3 done')`, [hold.rows[0]!.id])).resolves.toMatchObject({ rowCount: 1 });
    await expect(rw.query('select retention_audit_purge(now()) as deleted')).resolves.toMatchObject({ rows: [{ deleted: 0 }] });
    const logged = await db.pool.query(
      `select action from audit_log where action in ('ac3.insert', 'policy.changed', 'legal_hold.released', 'retention.audit.purged') and occurred_at > now() - interval '1 minute' order by action`,
    );
    expect(logged.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['ac3.insert', 'legal_hold.released', 'policy.changed', 'retention.audit.purged']));
  });

  it('cannot create tables or schemas outside pgboss', async () => {
    await expect(rw.query('create table public.x (id int)')).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query('create schema other')).rejects.toMatchObject({ code: DENIED });
  });

  describe('verifyDatabaseLogin', () => {
    const check = async (url: string, restricted: boolean) => {
      const client = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 3_000 });
      try {
        return await verifyDatabaseLogin(client, { restricted });
      } finally {
        await client.end();
      }
    };

    it('accepts app_rw when restricted', async () => {
      await expect(check(db.runtimeUrl, true)).resolves.toEqual({ user: 'app_rw', superuser: false, ownsPublic: false });
    });

    it('AC5: refuses the owner when restricted, and allows it otherwise (local tools)', async () => {
      await expect(check(db.url, true)).rejects.toThrow(/refusing to run as database role .*superuser/);
      await expect(check(db.url, false)).resolves.toMatchObject({ superuser: true });
    });

    it('AC5: a wrong password or a missing role is a login error, not a fallback', async () => {
      const wrong = withUrl(db.runtimeUrl, (u) => (u.password = 'wrong'));
      await expect(check(wrong, true)).rejects.toMatchObject({ name: 'DatabaseLoginError', code: '28P01' });
      const missing = withUrl(db.runtimeUrl, (u) => (u.username = 'no_such_role'));
      await expect(check(missing, true)).rejects.toBeInstanceOf(DatabaseLoginError);
    });

    it('returns null when the server cannot be reached, so the health check handles it', async () => {
      const closed = withUrl(db.runtimeUrl, (u) => (u.port = '1'));
      await expect(check(closed, true)).resolves.toBeNull();
    });
  });
});

describe('migrate (migrateFromEnv)', () => {
  const lines: Array<{ level: string; msg: string; extra?: object }> = [];
  const log: MigrateLog = (level, msg, extra) => lines.push({ level, msg, extra });

  it('exits 1 without APP_DB_PASSWORD, before touching the database', async () => {
    lines.length = 0;
    const db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
    try {
      expect(await migrateFromEnv({ DATABASE_URL: db.url }, log)).toBe(1);
      expect(await migrateFromEnv({ DATABASE_URL: db.url, APP_DB_PASSWORD: ' ' }, log)).toBe(1);
      expect(lines.map((l) => l.msg)).toEqual([expect.stringMatching(/^APP_DB_PASSWORD is not set/), expect.stringMatching(/^APP_DB_PASSWORD is not set/)]);
      const applied = await db.pool.query(`select 1 from pg_namespace where nspname = 'drizzle'`);
      expect(applied.rowCount).toBe(0);
    } finally {
      await db.drop();
    }
  });

  it('exits 1 without CONNECTOR_DB_PASSWORD, before touching the database (nuoikenh#86)', async () => {
    lines.length = 0;
    const db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
    try {
      expect(await migrateFromEnv({ DATABASE_URL: db.url, APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD }, log)).toBe(1);
      expect(await migrateFromEnv({ DATABASE_URL: db.url, APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD, CONNECTOR_DB_PASSWORD: '' }, log)).toBe(1);
      expect(lines.map((l) => l.msg)).toEqual([expect.stringMatching(/^CONNECTOR_DB_PASSWORD is not set/), expect.stringMatching(/^CONNECTOR_DB_PASSWORD is not set/)]);
      const applied = await db.pool.query(`select 1 from pg_namespace where nspname = 'drizzle'`);
      expect(applied.rowCount).toBe(0);
    } finally {
      await db.drop();
    }
  });

  it('exits 1 without DIRECTUS_DB_PASSWORD, before touching the database (nuoikenh#89 AC7)', async () => {
    lines.length = 0;
    const db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
    try {
      const base = { DATABASE_URL: db.url, APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD, CONNECTOR_DB_PASSWORD: TEST_CONNECTOR_PASSWORD };
      expect(await migrateFromEnv(base, log)).toBe(1);
      expect(await migrateFromEnv({ ...base, DIRECTUS_DB_PASSWORD: '  ' }, log)).toBe(1);
      expect(lines.map((l) => l.msg)).toEqual([expect.stringMatching(/^DIRECTUS_DB_PASSWORD is not set/), expect.stringMatching(/^DIRECTUS_DB_PASSWORD is not set/)]);
      const applied = await db.pool.query(`select 1 from pg_namespace where nspname = 'drizzle'`);
      expect(applied.rowCount).toBe(0);
    } finally {
      await db.drop();
    }
  });

  it('migrates, then sets the app_rw password so the login works', async () => {
    lines.length = 0;
    const db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
    try {
      expect(await migrateFromEnv({ DATABASE_URL: db.url, APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD, CONNECTOR_DB_PASSWORD: TEST_CONNECTOR_PASSWORD, DIRECTUS_DB_PASSWORD: TEST_DIRECTUS_PASSWORD }, log)).toBe(0);
      expect(lines.map((l) => l.msg)).toEqual(['migrations applied', 'app_rw password set', 'connector_rw password set', 'directus_rw password set']);
      expect(JSON.stringify(lines)).not.toContain(TEST_DIRECTUS_PASSWORD);
      expect(JSON.stringify(lines)).not.toContain(TEST_RUNTIME_PASSWORD);
      expect(JSON.stringify(lines)).not.toContain(TEST_CONNECTOR_PASSWORD);
      const client = new pg.Client({ connectionString: db.runtimeUrl });
      await client.connect();
      try {
        await expect(client.query('select current_user as u')).resolves.toMatchObject({ rows: [{ u: 'app_rw' }] });
      } finally {
        await client.end();
      }
    } finally {
      await db.drop();
    }
  });

  it('stops with a hint when a pgboss schema made by the owner already exists, and applies nothing', async () => {
    const db = await createTestDatabase(inject('postgresUrl'), { migrate: false });
    try {
      await db.pool.query('create schema pgboss');
      // drizzle wraps the Postgres error ("Failed query: …") and keeps it as the cause.
      await expect(runMigrations(db.pool)).rejects.toMatchObject({ cause: { code: '55006', hint: expect.stringContaining('DROP SCHEMA pgboss CASCADE') } });
      const lines: Array<{ msg: string; extra?: object }> = [];
      expect(await migrateFromEnv({ DATABASE_URL: db.url, APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD, CONNECTOR_DB_PASSWORD: TEST_CONNECTOR_PASSWORD, DIRECTUS_DB_PASSWORD: TEST_DIRECTUS_PASSWORD }, (_, msg, extra) => lines.push({ msg, extra }))).toBe(1);
      expect(lines).toEqual([{ msg: 'migration failed', extra: expect.objectContaining({ code: '55006', err: expect.stringContaining('not owned by app_rw'), hint: expect.stringContaining('DROP SCHEMA') }) }]);
      const tables = await db.pool.query(`select 1 from information_schema.tables where table_schema = 'public'`);
      expect(tables.rowCount).toBe(0);
    } finally {
      await db.drop();
    }
  });
});
