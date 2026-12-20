import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createNiche, DuplicateNicheError, getChannel, listNichePeriods, UnknownNicheError, updateChannelSettings } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

/** The owner's Directus user id, as the api passes it from X-Actor (nuoikenh#87). */
const OWNER = { kind: 'owner', id: '7d0c3b52-4b1e-4c43-9a8e-2f6a1d9e0b11' } as const;

// nuoikenh#84: channel niche and status periods (design #61 §2), niche and channel settings (§4).
const DENIED = '42501';
const CHECK = '23514';
const UNIQUE = '23505';

describe('channel niche and status periods (nuoikenh#84)', () => {
  let db: TestDatabase;
  /** The api and worker login (nuoikenh#78): every write here goes through the `app` grants. */
  let rw: pg.Client;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = new pg.Client({ connectionString: db.runtimeUrl });
    await rw.connect();
  });
  afterAll(async () => {
    await rw.end();
    await db.drop();
  });

  const niche = (name = `niche ${randomUUID()}`) => createNiche(rw, { name }, OWNER);
  const channel = async (over: Record<string, unknown> = {}) => {
    const row = {
      niche_id: (await niche()).id,
      platform: 'facebook',
      external_account_id: randomUUID(),
      display_name: 'A page',
      language: 'en',
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'setup',
      ...over,
    };
    const columns = Object.keys(row);
    const { rows } = await rw.query<{ id: string; niche_id: string }>(
      `insert into channels (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id, niche_id`,
      Object.values(row),
    );
    return rows[0]!;
  };
  const today = async (tz: string) =>
    (await db.pool.query<{ d: string }>(`select to_char((now() at time zone $1)::date, 'YYYY-MM-DD') as d`, [tz])).rows[0]!.d;
  const statusPeriods = async (channelId: string) =>
    (await db.pool.query<{ status: string; open: boolean }>(`select status, to_ts is null as open from channel_status_periods where channel_id = $1 order by from_ts, to_ts nulls last`, [channelId])).rows;

  describe('kept by the channel triggers', () => {
    it('a new channel opens its niche and status period, dated in its own timezone', async () => {
      for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        const c = await channel({ timezone: tz });
        expect(await listNichePeriods(rw, c.id)).toEqual([{ nicheId: c.niche_id, fromDate: await today(tz), toDate: null }]);
        expect(await statusPeriods(c.id)).toEqual([{ status: 'setup', open: true }]);
      }
    });

    it('a niche change closes the open period and opens the next, in the same statement', async () => {
      const c = await channel();
      const next = await niche();
      await updateChannelSettings(rw, c.id, { niche_id: next.id }, OWNER);
      const d = await today('Asia/Ho_Chi_Minh');
      expect(await listNichePeriods(rw, c.id)).toEqual([
        { nicheId: c.niche_id, fromDate: d, toDate: d },
        { nicheId: next.id, fromDate: d, toDate: null },
      ]);
    });

    it('a change that keeps the niche, or touches other settings, writes no period', async () => {
      const c = await channel();
      await updateChannelSettings(rw, c.id, { niche_id: c.niche_id, posting_plan: { posts_per_day: 2, shorts_per_week: 1 } }, OWNER);
      await updateChannelSettings(rw, c.id, { timezone: 'Europe/London' }, OWNER);
      expect(await listNichePeriods(rw, c.id)).toHaveLength(1);
    });

    it('a pause and a resume are kept as status periods; paused time is its own row', async () => {
      const c = await channel();
      for (const status of ['active', 'paused', 'active']) await rw.query(`update channels set status = $2 where id = $1`, [c.id, status]);
      expect(await statusPeriods(c.id)).toEqual([
        { status: 'setup', open: false },
        { status: 'active', open: false },
        { status: 'paused', open: false },
        { status: 'active', open: true },
      ]);
    });

    it('BA AC 4: a niche change on channel A leaves channel B as it was', async () => {
      const a = await channel();
      const b = await channel({ niche_id: a.niche_id });
      const before = { settings: await getChannel(rw, b.id), periods: await listNichePeriods(rw, b.id) };
      await updateChannelSettings(rw, a.id, { niche_id: (await niche()).id, posting_plan: { posts_per_day: 3, shorts_per_week: 0 } }, OWNER);
      expect({ settings: await getChannel(rw, b.id), periods: await listNichePeriods(rw, b.id) }).toEqual(before);
      expect((await listNichePeriods(rw, a.id)).map((p) => p.toDate === null)).toEqual([false, true]);
    });

    it('BA AC 5: the last channel leaving a niche leaves the niche and its past days', async () => {
      const c = await channel();
      const old = c.niche_id;
      await updateChannelSettings(rw, c.id, { niche_id: (await niche()).id }, OWNER);
      expect((await rw.query(`select 1 from niches where id = $1`, [old])).rowCount).toBe(1);
      expect((await rw.query(`select 1 from channels where niche_id = $1`, [old])).rowCount).toBe(0);
      expect(await rw.query(`select to_date is not null as closed from channel_niche_periods where niche_id = $1`, [old])).toMatchObject({ rows: [{ closed: true }] });
    });
  });

  describe('append-only', () => {
    it('app_rw cannot delete, truncate or rewrite a period: 42501', async () => {
      const c = await channel();
      await updateChannelSettings(rw, c.id, { niche_id: (await niche()).id }, OWNER);
      for (const sql of [
        `delete from channel_niche_periods where channel_id = $1`,
        `delete from channel_status_periods where channel_id = $1`,
        `update channel_niche_periods set niche_id = (select id from niches limit 1) where channel_id = $1`,
        `update channel_niche_periods set from_date = from_date - 30 where channel_id = $1`,
        `update channel_status_periods set status = 'active' where channel_id = $1`,
        `update channel_niche_periods set to_date = to_date + 1 where channel_id = $1 and to_date is not null`,
        `update channel_niche_periods set to_date = null where channel_id = $1 and to_date is not null`,
      ]) {
        await expect(rw.query(sql, [c.id]), sql).rejects.toMatchObject({ code: DENIED });
      }
      for (const table of ['channel_niche_periods', 'channel_status_periods']) {
        await expect(rw.query(`truncate ${table}`)).rejects.toMatchObject({ code: DENIED });
      }
    });

    it('the owner (Directus logs in as it) is refused the same way', async () => {
      const c = await channel();
      await expect(db.pool.query(`delete from channel_niche_periods where channel_id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`update channel_status_periods set from_ts = now() - interval '1 day' where channel_id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`truncate channel_status_periods`)).rejects.toMatchObject({ code: DENIED });
    });

    it('app_rw only reads: inserting a period or closing the open one directly gets 42501 (TL review)', async () => {
      const c = await channel();
      const before = { niche: await listNichePeriods(rw, c.id), status: await statusPeriods(c.id) };
      for (const sql of [
        `insert into channel_niche_periods (channel_id, niche_id, from_date, to_date) values ($1, (select niche_id from channels where id = $1), current_date - 30, current_date - 20)`,
        `insert into channel_status_periods (channel_id, status, from_ts, to_ts) values ($1, 'active', now() - interval '30 days', now() - interval '20 days')`,
        `update channel_niche_periods set to_date = from_date where channel_id = $1 and to_date is null`,
        `update channel_status_periods set to_ts = now() where channel_id = $1 and to_ts is null`,
      ]) {
        await expect(rw.query(sql, [c.id]), sql).rejects.toMatchObject({ code: DENIED });
      }
      expect({ niche: await listNichePeriods(rw, c.id), status: await statusPeriods(c.id) }).toEqual(before);
    });

    it('a temp table of the same name cannot catch the trigger rows: they land in public.* (TL review, bounce 2)', async () => {
      // A separate app_rw session, because temp tables belong to the session. The api's PATCH /channels/:id
      // runs updateChannelSettings on its own pooled session, so this is the same code path, with the
      // attacker's temp tables in place.
      const attacker = new pg.Client({ connectionString: db.runtimeUrl });
      await attacker.connect();
      try {
        await attacker.query(`create temp table channel_niche_periods (channel_id uuid, niche_id uuid, from_date date, to_date date)`);
        await attacker.query(`create temp table channel_status_periods (channel_id uuid, status text, from_ts timestamptz, to_ts timestamptz)`);
        const next = await createNiche(attacker, { name: `niche ${randomUUID()}` }, OWNER);
        const { rows } = await attacker.query<{ id: string; niche_id: string }>(
          `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
           values ($1, 'threads', $2, 'A page', 'en', 'UTC', 'setup') returning id, niche_id`,
          [(await niche()).id, randomUUID()],
        );
        const c = rows[0]!;
        await updateChannelSettings(attacker, c.id, { niche_id: next.id }, OWNER);
        await attacker.query(`update channels set status = 'active' where id = $1`, [c.id]);

        const caught = await attacker.query<{ n: number }>(
          `select (select count(*) from pg_temp.channel_niche_periods)::int + (select count(*) from pg_temp.channel_status_periods)::int as n`,
        );
        expect(caught.rows[0]!.n).toBe(0);
        const niches = await db.pool.query(`select niche_id, to_date is null as open from public.channel_niche_periods where channel_id = $1 order by from_date, to_date nulls last`, [c.id]);
        expect(niches.rows).toEqual([
          { niche_id: c.niche_id, open: false },
          { niche_id: next.id, open: true },
        ]);
        expect(await statusPeriods(c.id)).toEqual([
          { status: 'setup', open: false },
          { status: 'active', open: true },
        ]);
      } finally {
        await attacker.end();
      }
    });

    it('for the owner, closing the open period is the one update allowed, and only once', async () => {
      const c = await channel();
      await expect(db.pool.query(`update channel_niche_periods set to_date = from_date + 1 where channel_id = $1 and to_date is null`, [c.id])).resolves.toMatchObject({ rowCount: 1 });
      await expect(db.pool.query(`update channel_niche_periods set to_date = from_date + 2 where channel_id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
    });

    it('a channel has at most one open period of each kind, and a period ends after it starts', async () => {
      const c = await channel();
      await expect(db.pool.query(`insert into channel_niche_periods (channel_id, niche_id, from_date) values ($1, $2, current_date)`, [c.id, c.niche_id])).rejects.toMatchObject({
        code: UNIQUE,
        constraint: 'channel_niche_periods_one_open',
      });
      await expect(db.pool.query(`insert into channel_status_periods (channel_id, status, from_ts) values ($1, 'setup', now())`, [c.id])).rejects.toMatchObject({
        code: UNIQUE,
        constraint: 'channel_status_periods_one_open',
      });
      await expect(
        db.pool.query(`insert into channel_niche_periods (channel_id, niche_id, from_date, to_date) values ($1, $2, current_date, current_date - 1)`, [c.id, c.niche_id]),
      ).rejects.toMatchObject({ code: CHECK, constraint: 'channel_niche_periods_order' });
      await expect(db.pool.query(`insert into channel_status_periods (channel_id, status, from_ts, to_ts) values ($1, 'gone', now(), now())`, [c.id])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'channel_status_periods_status_known',
      });
    });
  });

  it('a timezone Postgres does not know is refused on insert and update (22023)', async () => {
    await expect(channel({ timezone: 'Mars/Olympus' })).rejects.toMatchObject({ code: '22023' });
    const c = await channel();
    await expect(rw.query(`update channels set timezone = 'Asia/Saigonn' where id = $1`, [c.id])).rejects.toMatchObject({ code: '22023' });
    await expect(rw.query(`update channels set timezone = 'Asia/Saigon' where id = $1`, [c.id])).resolves.toMatchObject({ rowCount: 1 });
  });

  describe('niches', () => {
    it('a name differing only in case is a duplicate', async () => {
      const name = `Home Cooking ${randomUUID()}`;
      await niche(name);
      await expect(niche(name.toLowerCase())).rejects.toBeInstanceOf(DuplicateNicheError);
    });

    it('no role can delete a niche, even one with no channel', async () => {
      const n = await niche();
      await expect(rw.query(`delete from niches where id = $1`, [n.id])).rejects.toMatchObject({ code: DENIED });
      await expect(db.pool.query(`delete from niches where id = $1`, [n.id])).rejects.toMatchObject({ code: DENIED });
    });
  });

  describe('updateChannelSettings', () => {
    it('an unknown niche throws and writes nothing', async () => {
      const c = await channel();
      const before = await getChannel(rw, c.id);
      await expect(updateChannelSettings(rw, c.id, { niche_id: randomUUID(), posting_plan: { posts_per_day: 0, shorts_per_week: 0 } }, OWNER)).rejects.toBeInstanceOf(UnknownNicheError);
      expect(await getChannel(rw, c.id)).toEqual(before);
      expect(await listNichePeriods(rw, c.id)).toHaveLength(1);
    });

    it('an unknown channel returns undefined', async () => {
      await expect(updateChannelSettings(rw, randomUUID(), { language: 'en' }, OWNER)).resolves.toBeUndefined();
    });
  });

  describe('audit rows name the actor (nuoikenh#87)', () => {
    const auditFor = async (subjectId: string) =>
      (await db.pool.query(`select actor_kind, actor, action, subject_type, channel_id, details from audit_log where subject_id = $1 order by occurred_at`, [subjectId])).rows;

    it('creating a niche and changing a channel each write one row with the actor, in the same statement', async () => {
      const n = await niche();
      expect(await auditFor(n.id)).toEqual([{ actor_kind: 'owner', actor: OWNER.id, action: 'niche.create', subject_type: 'niche', channel_id: null, details: { name: n.name } }]);
      const c = await channel();
      const patch = { timezone: 'Europe/London', posting_plan: { posts_per_day: 2, shorts_per_week: 1 } };
      await updateChannelSettings(rw, c.id, patch, OWNER);
      expect(await auditFor(c.id)).toEqual([{ actor_kind: 'owner', actor: OWNER.id, action: 'channel.settings', subject_type: 'channel', channel_id: c.id, details: patch }]);
    });

    it('a refused write leaves no audit row', async () => {
      const name = `niche ${randomUUID()}`;
      const first = await niche(name);
      await expect(niche(name.toUpperCase())).rejects.toBeInstanceOf(DuplicateNicheError);
      const c = await channel();
      await expect(updateChannelSettings(rw, c.id, { niche_id: randomUUID() }, OWNER)).rejects.toBeInstanceOf(UnknownNicheError);
      const unknown = randomUUID();
      await updateChannelSettings(rw, unknown, { language: 'en' }, OWNER);
      expect(await auditFor(first.id)).toHaveLength(1);
      expect(await auditFor(c.id)).toEqual([]);
      expect(await auditFor(unknown)).toEqual([]);
      const dup = await db.pool.query(`select 1 from audit_log where details->>'name' = $1`, [name.toUpperCase()]);
      expect(dup.rowCount).toBe(0);
    });
  });
});
