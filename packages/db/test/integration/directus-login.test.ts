import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { adoptDirectusTables, foreignDirectusObjects } from '../../src/index.js';
import { migrateFromEnv } from '../../src/migrate-run.js';
import { createTestDatabase, TEST_CONNECTOR_PASSWORD, TEST_DIRECTUS_PASSWORD, TEST_RUNTIME_PASSWORD, type TestDatabase } from '../../src/testing.js';

// nuoikenh#89 (TL design, BA AC1–AC8): Directus logs in as `directus_rw`, a member of `app`. These are the
// database-level checks; ops/directus/test-directus-login.sh runs the same rules through the Directus REST
// API on a real Directus, and the backup round trip covers AC8.
const DENIED = '42501';

describe('the directus_rw login (nuoikenh#89)', () => {
  let db: TestDatabase;
  let dx: pg.Client;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    dx = new pg.Client({ connectionString: db.directusUrl });
    await dx.connect();
  });
  afterAll(async () => {
    await dx.end();
    await db.drop();
  });

  const channel = async () => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, 'facebook', $2, 'Page', 'en', 'UTC', 'setup') returning id`,
      [niche, randomUUID()],
    );
    return rows[0]!.id;
  };
  const row = async (id: string) => (await db.pool.query(`select * from channels where id = $1`, [id])).rows[0];

  it('AC1: a plain login in app; not a superuser, not the owner, not in connector or publisher', async () => {
    const { rows } = await db.pool.query(
      `select r.rolcanlogin as login, r.rolsuper as superuser, r.rolcreaterole as createrole, r.rolcreatedb as createdb, r.rolbypassrls as bypassrls,
              pg_has_role(r.oid, 'app', 'member') as app, pg_has_role(r.oid, 'connector', 'member') as connector,
              pg_has_role(r.oid, 'publisher', 'member') as publisher,
              pg_has_role(r.oid, (select nspowner from pg_namespace where nspname = 'public'), 'member') as owns_public,
              pg_has_role(r.oid, (select datdba from pg_database where datname = current_database()), 'member') as owns_database
         from pg_roles r where r.rolname = 'directus_rw'`,
    );
    expect(rows).toEqual([
      { login: true, superuser: false, createrole: false, createdb: false, bypassrls: false, app: true, connector: false, publisher: false, owns_public: false, owns_database: false },
    ]);
  });

  it("AC1: its privileges on every table, column, sequence and function of ours equal app's; the only extra is CREATE on public", async () => {
    const differences = await db.pool.query<{ difference: string }>(
      `with rels as (select c.oid, c.relname, c.relkind from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm'))
       select 'table ' || relname || ' ' || p as difference from rels,
              unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
        where has_table_privilege('app', rels.oid, p) <> has_table_privilege('directus_rw', rels.oid, p)
       union all
       select 'column ' || relname || '.' || a.attname || ' ' || p from rels
         join pg_attribute a on a.attrelid = rels.oid and a.attnum > 0 and not a.attisdropped,
              unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p
        where has_column_privilege('app', rels.oid, a.attnum, p) <> has_column_privilege('directus_rw', rels.oid, a.attnum, p)
       union all
       select 'sequence ' || c.relname || ' ' || p from pg_class c, unnest(array['USAGE', 'SELECT', 'UPDATE']) p
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
          and has_sequence_privilege('app', c.oid, p) <> has_sequence_privilege('directus_rw', c.oid, p)
       union all
       select 'function ' || f.oid::regprocedure::text from pg_proc f
        where f.pronamespace = 'public'::regnamespace
          and has_function_privilege('app', f.oid, 'EXECUTE') <> has_function_privilege('directus_rw', f.oid, 'EXECUTE')
       union all
       select 'schema public ' || p from unnest(array['USAGE', 'CREATE']) p
        where has_schema_privilege('app', 'public', p) <> has_schema_privilege('directus_rw', 'public', p)
       order by 1`,
    );
    expect(differences.rows.map((r) => r.difference)).toEqual(['schema public CREATE']);
    const [create] = (await db.pool.query(`select has_schema_privilege('directus_rw', 'public', 'CREATE') as dx, has_schema_privilege('app', 'public', 'CREATE') as app`)).rows;
    expect(create).toEqual({ dx: true, app: false });
  });

  it('AC2: it cannot set review_mode, in an update or an insert (42501), and the row is unchanged', async () => {
    const id = await channel();
    const before = await row(id);
    await expect(dx.query(`update channels set review_mode = 'auto_publish' where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(
      dx.query(
        `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, review_mode)
         values ($1, 'threads', $2, 'Page', 'en', 'UTC', 'auto_publish')`,
        [before.niche_id, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: DENIED });
    expect(await row(id)).toEqual(before);
    expect((await db.pool.query(`select 1 from channel_mode_changes where channel_id = $1`, [id])).rowCount).toBe(0);
  });

  it('AC3: it creates a niche and edits the listed channel settings; a column off the list is refused', async () => {
    await expect(dx.query(`insert into niches (name) values ($1)`, [`niche ${randomUUID()}`])).resolves.toMatchObject({ rowCount: 1 });
    const id = await channel();
    await dx.query(`update channels set display_name = 'Renamed', posting_plan = '{"posts_per_day": 2, "shorts_per_week": 1}' where id = $1`, [id]);
    expect(await row(id)).toMatchObject({ display_name: 'Renamed', posting_plan: { posts_per_day: 2, shorts_per_week: 1 } });
    const before = await row(id);
    await expect(dx.query(`update channels set platform = 'threads' where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(dx.query(`delete from channels where id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    expect(await row(id)).toEqual(before);
  });

  it('AC4: it cannot read the token secrets (42501), only the non-secret columns; nor fetch an envelope', async () => {
    await expect(dx.query(`select ciphertext from channel_tokens`)).rejects.toMatchObject({ code: DENIED });
    await expect(dx.query(`select dek_wrapped from channel_tokens`)).rejects.toMatchObject({ code: DENIED });
    await expect(dx.query(`select * from channel_tokens`)).rejects.toMatchObject({ code: DENIED });
    await expect(dx.query(`select channel_id, last_check_ok from channel_tokens`)).resolves.toBeDefined();
    await expect(dx.query(`select * from decrypt_token(gen_random_uuid())`)).rejects.toMatchObject({ code: DENIED });
  });

  it('AC5: it creates and owns its own directus_* tables, and the check finds nothing else', async () => {
    await dx.query(`create table directus_example (id serial primary key, note text)`);
    try {
      const owner = await db.pool.query(`select relname, relowner::regrole::text as owner from pg_class where relname in ('directus_example', 'directus_example_id_seq', 'directus_example_pkey') order by 1`);
      expect(owner.rows).toEqual([
        { relname: 'directus_example', owner: 'directus_rw' },
        { relname: 'directus_example_id_seq', owner: 'directus_rw' },
        { relname: 'directus_example_pkey', owner: 'directus_rw' },
      ]);
      expect(await foreignDirectusObjects(db.pool)).toEqual([]);
    } finally {
      await dx.query(`drop table directus_example`);
    }
  });

  it('TL on #89: anything else it creates in public is listed, and migrate fails until it is gone', async () => {
    await dx.query(`create function public.looks_harmless(text) returns text language sql as 'select $1'`);
    await dx.query(`create type public.not_directus as enum ('a')`);
    await dx.query(`create table public.not_directus_table (id serial primary key)`);
    await dx.query(`create sequence public.loose_sequence`);
    await dx.query(`create table directus_fine (id int)`);
    await dx.query(`create index not_directus_named_index on directus_fine (id)`); // belongs to a directus_* table: fine
    try {
      expect(await foreignDirectusObjects(db.pool)).toEqual([
        'function looks_harmless(text)',
        'index or sequence loose_sequence',
        'index or sequence not_directus_table_id_seq',
        'index or sequence not_directus_table_pkey',
        'relation not_directus_table',
        'type not_directus',
      ]);
      const lines: Array<{ level: string; msg: string; extra?: object }> = [];
      const env = {
        DATABASE_URL: db.url,
        APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD,
        CONNECTOR_DB_PASSWORD: TEST_CONNECTOR_PASSWORD,
        DIRECTUS_DB_PASSWORD: TEST_DIRECTUS_PASSWORD,
      };
      expect(await migrateFromEnv(env, (level, msg, extra) => lines.push({ level, msg, extra }))).toBe(1);
      expect(lines.at(-1)).toMatchObject({ level: 'error', msg: expect.stringMatching(/^directus_rw owns objects in public that are not directus_\*/), extra: { objects: expect.arrayContaining(['function looks_harmless(text)']) } });
    } finally {
      await dx.query(`drop function public.looks_harmless(text); drop type public.not_directus; drop table public.not_directus_table, directus_fine; drop sequence public.loose_sequence`);
    }
    expect(await foreignDirectusObjects(db.pool)).toEqual([]);
  });

  it('AC6: directus_* tables the owner made before #89 move to directus_rw with their data, sequences and views; ours stay; again changes nothing', async () => {
    await db.pool.query(`create table directus_legacy (id serial primary key, name text)`);
    await db.pool.query(`insert into directus_legacy (name) values ('kept')`);
    await db.pool.query(`create table directus_identity (id int generated always as identity primary key)`);
    await db.pool.query(`create sequence directus_loose_seq`);
    await db.pool.query(`create view directus_legacy_view as select name from directus_legacy`);
    try {
      expect(await adoptDirectusTables(db.pool)).toEqual(['directus_identity', 'directus_legacy', 'directus_legacy_view', 'directus_loose_seq']);
      const owners = await db.pool.query(
        `select relname, relowner::regrole::text as owner from pg_class where relnamespace = 'public'::regnamespace and relname like 'directus\\_%' order by 1`,
      );
      expect(new Set(owners.rows.map((r) => r.owner))).toEqual(new Set(['directus_rw']));
      expect(owners.rows.map((r) => r.relname)).toEqual(
        expect.arrayContaining(['directus_identity_id_seq', 'directus_legacy_id_seq', 'directus_legacy_pkey', 'directus_loose_seq']),
      );
      await expect(dx.query(`insert into directus_legacy (name) values ('new') returning id`)).resolves.toMatchObject({ rows: [{ id: 2 }] });
      await expect(dx.query(`select name from directus_legacy_view order by name`)).resolves.toMatchObject({ rows: [{ name: 'kept' }, { name: 'new' }] });
      expect(await adoptDirectusTables(db.pool)).toEqual([]);
      const ours = await db.pool.query(`select relowner::regrole::text as owner from pg_class where relname in ('channels', 'audit_log', 'niches')`);
      expect(ours.rows.map((r) => r.owner)).not.toContain('directus_rw');
      expect(await foreignDirectusObjects(db.pool)).toEqual([]);
    } finally {
      await db.pool.query(`drop view directus_legacy_view; drop table directus_legacy, directus_identity; drop sequence directus_loose_seq`);
    }
  });

  it('AC6, AC7 through migrate: it moves an old directus_* table, sets the password, and a new one locks out the old', async () => {
    await db.pool.query(`create table directus_before_89 (id int)`);
    const env = (password: string) => ({
      DATABASE_URL: db.url,
      APP_DB_PASSWORD: TEST_RUNTIME_PASSWORD,
      CONNECTOR_DB_PASSWORD: TEST_CONNECTOR_PASSWORD,
      DIRECTUS_DB_PASSWORD: password,
    });
    const lines: Array<{ msg: string; extra?: object }> = [];
    const log = (_level: string, msg: string, extra?: object) => lines.push({ msg, extra });
    const login = async (password: string) => {
      const url = new URL(db.directusUrl);
      url.password = password;
      const client = new pg.Client({ connectionString: url.toString() });
      try {
        await client.connect();
        return (await client.query<{ user: string }>('select current_user as user')).rows[0]!.user;
      } finally {
        await client.end().catch(() => undefined);
      }
    };
    try {
      expect(await migrateFromEnv(env('directus-rw-rotated-test-only'), log)).toBe(0);
      expect(lines).toContainEqual({ msg: 'directus tables moved to directus_rw', extra: { tables: ['directus_before_89'] } });
      expect((await db.pool.query(`select relowner::regrole::text as owner from pg_class where relname = 'directus_before_89'`)).rows).toEqual([{ owner: 'directus_rw' }]);
      expect(await login('directus-rw-rotated-test-only')).toBe('directus_rw');
      await expect(login(TEST_DIRECTUS_PASSWORD)).rejects.toMatchObject({ code: '28P01' });
    } finally {
      expect(await migrateFromEnv(env(TEST_DIRECTUS_PASSWORD), log)).toBe(0);
      await db.pool.query(`drop table directus_before_89`);
    }
    expect(await login(TEST_DIRECTUS_PASSWORD)).toBe('directus_rw');
  });

  it('AC6: a failure part-way moves nothing (one transaction)', async () => {
    await db.pool.query(`create table directus_a (id int)`);
    await db.pool.query(`create table directus_b (id int)`);
    // The second ALTER fails, as if the connection dropped: the first must be rolled back too.
    const pool = db.pool;
    const failing = Object.create(pool) as typeof pool;
    failing.connect = (async () => {
      const client = await pool.connect();
      const query = client.query;
      const release = client.release;
      const patched = client as unknown as { query: unknown; release: unknown };
      patched.query = ((text: string, values?: unknown[]) =>
        typeof text === 'string' && text.includes('"directus_b"') ? Promise.reject(new Error('lost the connection')) : (query as (t: string, v?: unknown[]) => unknown).call(client, text, values)) as typeof client.query;
      patched.release = (...args: unknown[]) => {
        patched.query = query;
        patched.release = release;
        return (release as (...a: unknown[]) => void).apply(client, args);
      };
      return client;
    }) as typeof pool.connect;
    try {
      await expect(adoptDirectusTables(failing)).rejects.toThrow('lost the connection');
      const owners = await db.pool.query(`select relowner::regrole::text as owner from pg_class where relname in ('directus_a', 'directus_b')`);
      expect(owners.rows.map((r) => r.owner)).not.toContain('directus_rw');
    } finally {
      await db.pool.query(`drop table directus_a, directus_b`);
    }
  });
});
