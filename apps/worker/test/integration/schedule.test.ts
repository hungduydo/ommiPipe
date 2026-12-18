import { randomUUID } from 'node:crypto';
import { createPool, type SqlClient } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { PgBoss, TestClock } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bossStorage } from '../../src/boss.js';
import { registerCronJobs } from '../../src/jobs/register.js';
import { planSchedules, schedulePlanJob } from '../../src/jobs/schedule.js';
import type { Log } from '../../src/log.js';

// nuoikenh#85 (design #61 §5): schedule.plan on the app_rw login, as in Compose, with a fake clock.
// `db.pool` (the owner) only seeds and checks.
interface Logged {
  level: string;
  msg: string;
  extra?: Record<string, unknown>;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MINUTE = 60_000;

describe('schedule.plan (nuoikenh#85)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let logs: Logged[] = [];
  const log: Log = (level, msg, extra) => void logs.push({ level, msg, extra: extra as Record<string, unknown> });

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
  });
  afterEach(async () => {
    // Each test plans only its own channels: the sweep sees every active channel in the database.
    await db.pool.query(`update channels set status = 'closed' where status <> 'closed'`);
    logs = [];
  });
  afterAll(async () => {
    await rw.end();
    await db.drop();
  });

  const channel = async (opts: { timezone?: string; plan?: object; status?: string; platform?: string } = {}) => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status, posting_plan)
       values ($1, $2, $3, 'Page', 'en', $4, $5, $6) returning id`,
      [niche, opts.platform ?? 'facebook', randomUUID(), opts.timezone ?? 'Europe/London', opts.status ?? 'active', JSON.stringify(opts.plan ?? { posts_per_day: 1, shorts_per_week: 3 })],
    );
    return rows[0]!.id;
  };
  const plan = (at: string | Date, client: SqlClient = rw) => planSchedules({ db: client, log, now: () => new Date(at) });
  const slots = async (channelId: string) =>
    (
      await db.pool.query<{ kind: string; slot_at: string; local_day: string }>(
        `select kind, to_char(slot_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') as slot_at, to_char(local_day, 'YYYY-MM-DD') as local_day
           from schedule_slots where channel_id = $1 order by slot_at, kind`,
        [channelId],
      )
    ).rows;
  const runs = async (channelId: string) =>
    (
      await db.pool.query<{ local_day: string; outcome: string; reason: string | null }>(
        `select to_char(local_day, 'YYYY-MM-DD') as local_day, outcome, reason from schedule_runs where channel_id = $1 order by local_day`,
        [channelId],
      )
    ).rows;
  const count = (rows: Array<{ kind: string }>, kind: string) => rows.filter((r) => r.kind === kind).length;
  /** A draft in the channel's slot at `slotAt` (every draft sits in a slot, channel_drafts_slot_fk). */
  const holdWithDraft = async (channelId: string, slotAt: string) => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const core = (await db.pool.query<{ id: string }>(`insert into core_contents (niche_id, language, topic_id) values ($1, 'en', $2) returning id`, [niche, randomUUID()]))
      .rows[0]!.id;
    const ccv = (
      await db.pool.query<{ id: string }>(
        `insert into core_content_versions (core_content_id, version, brief, policy_version) values ($1, 1, '{"claims": []}', 'p1') returning id`,
        [core],
      )
    ).rows[0]!.id;
    await db.pool.query(`insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status) values ($1, $2, 'post', $3, 'drafting')`, [
      channelId,
      ccv,
      slotAt,
    ]);
  };
  /** As the api's PATCH /channels/:id does it: an update on the app_rw login. */
  const change = (channelId: string, set: { status?: string; plan?: object }) =>
    rw.query(`update channels set status = coalesce($2, status), posting_plan = coalesce($3::jsonb, posting_plan) where id = $1`, [
      channelId,
      set.status ?? null,
      set.plan ? JSON.stringify(set.plan) : null,
    ]);
  const queued = async (channelId: string) => (await db.pool.query(`select 1 from schedule_replans where channel_id = $1`, [channelId])).rowCount;

  it('AC1: the default plan gives 7 post slots and 3 Short slots in the next 7 local days, inside the posting windows', async () => {
    const london = await channel({ timezone: 'Europe/London' });
    const saigon = await channel({ timezone: 'Asia/Ho_Chi_Minh', platform: 'threads' });
    // Monday 2027-01-04, 00:10 in London (UTC+0) and 07:10 in Ho Chi Minh City (UTC+7).
    const summary = await plan('2027-01-04T00:10:00Z');
    expect(summary).toMatchObject({ planned: 2, slotsCreated: 20, failed: [], errors: 0 });

    const l = await slots(london);
    expect([count(l, 'post'), count(l, 'short')]).toEqual([7, 3]);
    expect(l.filter((s) => s.kind === 'post').map((s) => s.slot_at)).toEqual(Array.from({ length: 7 }, (_, i) => `2027-01-${String(4 + i).padStart(2, '0')}T12:00Z`));
    expect(l.filter((s) => s.kind === 'short').map((s) => [s.local_day, s.slot_at])).toEqual([
      ['2027-01-04', '2027-01-04T17:00Z'], // Mon
      ['2027-01-06', '2027-01-06T17:00Z'], // Wed
      ['2027-01-08', '2027-01-08T17:00Z'], // Fri
    ]);
    const s = await slots(saigon);
    expect([count(s, 'post'), count(s, 'short')]).toEqual([7, 3]);
    expect(s.find((x) => x.kind === 'post')).toEqual({ kind: 'post', slot_at: '2027-01-04T05:00Z', local_day: '2027-01-04' }); // 12:00 local
    expect(await runs(london)).toEqual([{ local_day: '2027-01-04', outcome: 'planned', reason: null }]);
  });

  it('AC2: a rerun, a retry later the same day or two workers at once never duplicate a slot', async () => {
    const id = await channel({ plan: { posts_per_day: 3, shorts_per_week: 7 } });
    await plan('2027-02-01T00:05:00Z');
    const first = await slots(id);
    expect(first).toHaveLength(7 * 3 + 7);

    expect(await plan('2027-02-01T00:05:00Z')).toMatchObject({ planned: 0, slotsCreated: 0 });
    expect(await plan('2027-02-01T15:00:00Z')).toMatchObject({ planned: 0, slotsCreated: 0 });
    const [a, b] = await Promise.all([plan('2027-02-01T09:00:00Z'), plan('2027-02-01T09:00:00Z')]);
    expect(a.planned + b.planned).toBe(0);
    expect(await slots(id)).toEqual(first);

    // The next local day adds only the new 7th day; the 6 shared days are unchanged.
    expect(await plan('2027-02-02T00:06:00Z')).toMatchObject({ planned: 1, slotsCreated: 3 + 1 });
    expect(await slots(id)).toHaveLength(first.length + 4);
    expect(await runs(id)).toHaveLength(2);
  });

  it('AC2: with the run row removed (a re-activation, slice D), the unique key alone still keeps the count', async () => {
    const id = await channel();
    await plan('2027-02-10T00:05:00Z');
    await db.pool.query(`delete from schedule_runs where channel_id = $1`, [id]);
    expect(await plan('2027-02-10T00:05:00Z')).toMatchObject({ planned: 1, slotsCreated: 0 });
    expect(await slots(id)).toHaveLength(10);
  });

  it('AC3: paused, setup and closed channels get no slots; a plan of 0 posts a day gets no post slots', async () => {
    const paused = await channel({ status: 'paused' });
    const setup = await channel({ status: 'setup' });
    const closed = await channel({ status: 'closed' });
    const noPosts = await channel({ plan: { posts_per_day: 0, shorts_per_week: 2 } });
    const nothing = await channel({ plan: { posts_per_day: 0, shorts_per_week: 0 } });
    expect(await plan('2027-03-01T00:30:00Z')).toMatchObject({ planned: 2, slotsCreated: 2, errors: 0 });
    for (const id of [paused, setup, closed, nothing]) expect(await slots(id)).toEqual([]);
    for (const id of [paused, setup, closed]) expect(await runs(id)).toEqual([]);
    expect((await slots(noPosts)).map((s) => s.kind)).toEqual(['short', 'short']);
  });

  it('AC3 (PO on #85): a pause removes the empty future slots at once, no sweep adds any while paused, and a resume refills within one sweep', async () => {
    const id = await channel();
    await plan('2027-03-08T00:05:00Z'); // Monday, 00:05 in London
    expect(await slots(id)).toHaveLength(10);

    await change(id, { status: 'paused' });
    expect(await slots(id)).toEqual([]);
    expect(await plan('2027-03-08T00:10:00Z')).toMatchObject({ planned: 0, replanned: 0, replanSlotsCreated: 0 });
    expect(await queued(id)).toBe(0); // the request of a paused channel is dropped
    expect(await plan('2027-03-09T00:05:00Z')).toMatchObject({ planned: 0, replanSlotsCreated: 0 });
    expect(await slots(id)).toEqual([]);

    await change(id, { status: 'active' });
    // The 9th's daily run plans the 9th to the 15th; the request then finds nothing missing, and is cleared.
    expect(await plan('2027-03-09T00:10:00Z')).toMatchObject({ planned: 1, slotsCreated: 10, replanned: 1, replanSlotsCreated: 0 });
    expect(await slots(id)).toHaveLength(10);
    expect(await queued(id)).toBe(0);
  });

  it('a resume later the same day refills from now to the end of the 7-day window, from the current plan', async () => {
    const id = await channel();
    await plan('2027-03-15T00:05:00Z'); // Monday
    await change(id, { status: 'paused' });
    await change(id, { status: 'active', plan: { posts_per_day: 2, shorts_per_week: 1 } });
    // 10:00 on Monday: today's 12:00 and 18:00 are still ahead, so 7 × 2 posts and Wednesday's Short.
    expect(await plan('2027-03-15T10:00:00Z')).toMatchObject({ planned: 0, replanned: 1, replanSlotsCreated: 15 });
    const after = await slots(id);
    expect([count(after, 'post'), count(after, 'short')]).toEqual([14, 1]);
    expect(after.filter((s) => s.kind === 'short').map((s) => s.slot_at)).toEqual(['2027-03-17T17:00Z']);
  });

  it('a plan lowered from 3 to 1 posts removes the empty 09:00 and 18:00 future slots at once, keeps one that holds a draft, and the sweep refills 12:00', async () => {
    const id = await channel({ plan: { posts_per_day: 3, shorts_per_week: 0 } });
    await plan('2027-08-02T00:05:00Z'); // Monday, 01:05 BST
    expect(await slots(id)).toHaveLength(21);
    await holdWithDraft(id, '2027-08-03T17:00:00Z'); // 18:00 BST on Tuesday

    await change(id, { plan: { posts_per_day: 1, shorts_per_week: 0 } });
    expect(await slots(id)).toEqual([{ kind: 'post', slot_at: '2027-08-03T17:00Z', local_day: '2027-08-03' }]);

    expect(await plan('2027-08-02T00:10:00Z')).toMatchObject({ planned: 0, replanned: 1, replanSlotsCreated: 7 });
    const after = (await slots(id)).map((s) => s.slot_at);
    const noons = Array.from({ length: 7 }, (_, i) => `2027-08-${String(2 + i).padStart(2, '0')}T11:00Z`); // 12:00 BST
    expect(after).toEqual([...noons, '2027-08-03T17:00Z'].sort());
    expect(after.filter((t) => t.endsWith('T08:00Z'))).toEqual([]); // no 09:00 BST left
  });

  it('a raised plan adds its slots on the next sweep', async () => {
    const id = await channel({ plan: { posts_per_day: 1, shorts_per_week: 0 } });
    await plan('2027-09-06T00:05:00Z');
    expect(await slots(id)).toHaveLength(7);
    await change(id, { plan: { posts_per_day: 3, shorts_per_week: 2 } });
    expect(await plan('2027-09-06T00:10:00Z')).toMatchObject({ replanned: 1, replanSlotsCreated: 7 * 3 + 2 });
    const after = await slots(id);
    expect([count(after, 'post'), count(after, 'short')]).toEqual([21, 2]);
    // The next day's run adds only the new 7th day.
    expect(await plan('2027-09-07T00:05:00Z')).toMatchObject({ planned: 1, slotsCreated: 3 });
  });

  it('a timezone change removes the empty future slots at once, keeps one that holds a draft, and one sweep refills at the new local times (TL on #85)', async () => {
    const id = await channel({ timezone: 'Asia/Ho_Chi_Minh' });
    await plan('2027-01-10T17:05:00Z'); // Monday 11 January, 00:05 in Ho Chi Minh City (UTC+7)
    const before = await slots(id);
    expect([count(before, 'post'), count(before, 'short')]).toEqual([7, 3]);
    expect(before.filter((s) => s.kind === 'post').every((s) => s.slot_at.endsWith('T05:00Z'))).toBe(true); // 12:00 local
    await holdWithDraft(id, '2027-01-12T05:00:00Z');

    // Only the zone, as a settings edit sends it: the trigger must fire on this column by itself.
    await rw.query(`update channels set timezone = 'Europe/London' where id = $1`, [id]);
    expect(await slots(id)).toEqual([{ kind: 'post', slot_at: '2027-01-12T05:00Z', local_day: '2027-01-12' }]);
    expect(await queued(id)).toBe(1);

    expect(await plan('2027-01-11T00:10:00Z')).toMatchObject({ planned: 0, replanned: 1 }); // 00:10 in London
    const after = (await slots(id)).filter((s) => s.slot_at !== '2027-01-12T05:00Z');
    expect(after.filter((s) => s.kind === 'post').map((s) => s.slot_at)).toEqual(
      Array.from({ length: 7 }, (_, i) => `2027-01-${String(11 + i).padStart(2, '0')}T12:00Z`), // 12:00 GMT, one a day
    );
    expect(after.filter((s) => s.kind === 'short').map((s) => s.slot_at)).toEqual(['2027-01-11T17:00Z', '2027-01-13T17:00Z', '2027-01-15T17:00Z']);
    expect(await queued(id)).toBe(0);
  });

  it('a YouTube channel at 3 posts a day gets no post slots, only its Shorts (PO and TL on #85)', async () => {
    const yt = await channel({ platform: 'youtube', plan: { posts_per_day: 3, shorts_per_week: 3 } });
    expect(await plan('2027-01-11T00:05:00Z')).toMatchObject({ planned: 1, slotsCreated: 3 });
    expect((await slots(yt)).map((s) => `${s.kind} ${s.slot_at}`)).toEqual(['short 2027-01-11T17:00Z', 'short 2027-01-13T17:00Z', 'short 2027-01-15T17:00Z']);
    // The same through a re-plan.
    await change(yt, { plan: { posts_per_day: 2, shorts_per_week: 3 } });
    expect(await plan('2027-01-11T00:10:00Z')).toMatchObject({ replanned: 1, replanSlotsCreated: 3 });
    expect(count(await slots(yt), 'post')).toBe(0);
  });

  it('AC4: nothing before 00:05 local, and slots never in the past', async () => {
    const id = await channel({ timezone: 'Asia/Kolkata' }); // UTC+05:30
    expect(await plan('2027-04-04T18:34:00Z')).toMatchObject({ planned: 0 }); // 00:04 on the 5th
    expect(await plan('2027-04-04T18:35:00Z')).toMatchObject({ planned: 1 }); // 00:05
    expect((await runs(id)).map((r) => r.local_day)).toEqual(['2027-04-05']);

    // A channel activated at 13:00 local: today's 12:00 post is already past and is not created.
    const late = await channel({ timezone: 'Europe/London' });
    await plan('2027-04-05T12:00:00Z'); // 13:00 BST
    const posts = (await slots(late)).filter((s) => s.kind === 'post');
    expect(posts).toHaveLength(6);
    expect(posts[0]!.local_day).toBe('2027-04-06');
  });

  it.each([
    // From local midnight of the first day to about 01:00 on the third. America/New_York springs forward at
    // 02:00 on 2027-03-14 and falls back at 02:00 on 2027-11-07.
    ['America/New_York', '2027-03-13T05:00:00Z', '2027-03-15T05:00:00Z', ['2027-03-13', '2027-03-14', '2027-03-15'], ['2027-03-13T17:00Z', '2027-03-14T16:00Z']],
    ['America/New_York', '2027-11-06T04:00:00Z', '2027-11-08T06:00:00Z', ['2027-11-06', '2027-11-07', '2027-11-08'], ['2027-11-06T16:00Z', '2027-11-07T17:00Z']],
    // America/Santiago skips local midnight on 2027-09-05 (00:00 → 01:00).
    ['America/Santiago', '2027-09-04T04:00:00Z', '2027-09-06T04:00:00Z', ['2027-09-04', '2027-09-05', '2027-09-06'], ['2027-09-04T16:00Z', '2027-09-05T15:00Z']],
  ])('AC4: in %s across a DST change (%s → %s), one run per local day, and noon stays local noon', async (timezone, from, to, days, noons) => {
    const id = await channel({ timezone, plan: { posts_per_day: 1, shorts_per_week: 0 } });
    for (let t = new Date(from).getTime(); t <= new Date(to).getTime(); t += 5 * MINUTE) await plan(new Date(t));
    expect((await runs(id)).map((r) => r.local_day)).toEqual(days);
    const posts = await slots(id);
    expect(posts.slice(0, 2).map((s) => s.slot_at)).toEqual(noons);
    expect(new Set(posts.map((s) => s.local_day)).size).toBe(posts.length); // one post per local day
  });

  it('AC5: a channel with an unknown zone or a plan out of range fails with a logged reason, once, and the others are planned', async () => {
    const good = await channel();
    const badZone = await channel();
    const badPlans = [await channel(), await channel(), await channel()];
    // The database refuses both since #74 and #84 (CHECK and trigger); the owner switches them off to
    // put the rows there, so the job's own check is what is tested.
    await db.pool.query(`alter table channels disable trigger user`);
    await db.pool.query(`alter table channels drop constraint channels_posting_plan_range`);
    try {
      await db.pool.query(`update channels set timezone = 'Mars/Olympus_Mons' where id = $1`, [badZone]);
      await db.pool.query(`update channels set posting_plan = '{"posts_per_day": 4, "shorts_per_week": 3}' where id = $1`, [badPlans[0]]);
      await db.pool.query(`update channels set posting_plan = '{"posts_per_day": -1, "shorts_per_week": 3}' where id = $1`, [badPlans[1]]);
      await db.pool.query(`update channels set posting_plan = '{}' where id = $1`, [badPlans[2]]);
    } finally {
      await db.pool.query(`alter table channels enable trigger user`);
    }

    const summary = await plan('2027-05-03T00:05:00Z');
    expect(summary.planned).toBe(1);
    expect(summary.errors).toBe(0);
    expect(summary.failed).toEqual(
      expect.arrayContaining([
        { channelId: badZone, reason: 'invalid_timezone' },
        ...badPlans.map((channelId) => ({ channelId, reason: 'invalid_posting_plan' })),
      ]),
    );
    expect(await slots(good)).toHaveLength(10);
    for (const id of [badZone, ...badPlans]) expect(await slots(id)).toEqual([]);
    expect(await runs(badZone)).toEqual([{ local_day: '2027-05-03', outcome: 'failed', reason: 'invalid_timezone' }]);
    expect(logs.filter((l) => l.msg === 'channel not planned')).toHaveLength(4);
    expect(logs.find((l) => l.extra?.channelId === badZone)).toMatchObject({ level: 'warn', extra: { reason: 'invalid_timezone', job: 'schedule.plan' } });

    // Not retried, and not logged again, on every sweep of the same day.
    logs = [];
    await plan('2027-05-03T00:10:00Z');
    expect(logs.filter((l) => l.msg === 'channel not planned')).toEqual([]);
    // Out of the way of the next tests, again past the period triggers (they need a known zone).
    await db.pool.query(`alter table channels disable trigger user`);
    try {
      await db.pool.query(`update channels set status = 'closed', timezone = 'UTC' where id = any($1)`, [[badZone, ...badPlans]]);
    } finally {
      await db.pool.query(`alter table channels enable trigger user`);
    }
  });

  it('AC5: an unexpected error on one channel leaves the others planned, then fails the run so pg-boss retries it', async () => {
    const ok = await channel();
    const broken = await channel();
    const flaky: SqlClient = {
      query: ((text: string, values?: unknown[]) =>
        text.includes('insert into schedule_slots') && values?.[0] === broken ? Promise.reject(new Error('connection reset')) : rw.query(text, values)) as SqlClient['query'],
    };
    await expect(plan('2027-06-07T00:05:00Z', flaky)).rejects.toThrow(/1 channel\(s\) failed unexpectedly/);
    expect(await slots(ok)).toHaveLength(10);
    expect(logs.find((l) => l.msg === 'channel planning failed')).toMatchObject({ level: 'error', extra: { channelId: broken, err: 'connection reset' } });
    expect(await runs(broken)).toEqual([]);

    // The retry plans only the channel that failed.
    expect(await plan('2027-06-07T00:06:00Z')).toMatchObject({ planned: 1, slotsCreated: 10, errors: 0 });
    expect(await slots(broken)).toHaveLength(10);
  });

  it('runs from the pg-boss cron as app_rw: the first sweep after 00:05 local plans the channel', async () => {
    const id = await channel({ timezone: 'Europe/London' });
    const clock = new TestClock('2027-07-05T23:03:30Z'); // 00:03:30 BST on 2027-07-06
    const boss = new PgBoss({ connectionString: db.runtimeUrl, ...bossStorage, clock, instanceName: 'schedule', max: 3 });
    boss.on('error', (error) => console.error(error));
    await boss.start();
    try {
      await registerCronJobs(boss, [schedulePlanJob], { db: rw, log }, () => new Date(clock.now()));
      for (let i = 0; i < 60 && (await runs(id)).length === 0; i += 1) {
        await clock.tick(5_000);
        await sleep(30);
      }
      expect((await runs(id)).map((r) => r.local_day)).toEqual(['2027-07-06']);
      expect(await slots(id)).toHaveLength(10);
      expect(clock.now()).toBeGreaterThanOrEqual(new Date('2027-07-05T23:05:00Z').getTime());
    } finally {
      await boss.stop({ graceful: false, timeout: 1_000 });
    }
  });
});
