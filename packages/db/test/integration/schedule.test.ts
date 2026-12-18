import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { planChannelDay, replanChannel } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#85, TL and PO rulings (design #61 §5 "Slots and re-planning"): a change of a channel's plan or
// status removes its empty future slots at once and queues it for the sweep. The channel changes run as
// app_rw, like the api's PATCH /channels/:id; `db.pool` (the owner) seeds and checks.
const DENIED = '42501';
const FOREIGN_KEY = '23503';
const DAY = 86_400_000;

describe('schedule slots and re-planning (nuoikenh#85)', () => {
  let db: TestDatabase;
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

  const PLAN = { posts_per_day: 3, shorts_per_week: 0 };
  const channel = async (plan: object = PLAN, platform = 'facebook') => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status, posting_plan)
       values ($1, $2, $3, 'Page', 'en', 'UTC', 'active', $4) returning id`,
      [niche, platform, randomUUID(), JSON.stringify(plan)],
    );
    return rows[0]!.id;
  };
  /** Slots relative to the real clock: prune_empty_slots() compares with now(). */
  const slot = (channelId: string, offsetMs: number, kind = 'post') =>
    db.pool.query(`insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, $2, now() + $3 * interval '1 millisecond', current_date)`, [
      channelId,
      kind,
      offsetMs,
    ]);
  const holdWithDraft = async (channelId: string, offsetMs: number) => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const core = (await db.pool.query<{ id: string }>(`insert into core_contents (niche_id, language, topic_id) values ($1, 'en', $2) returning id`, [niche, randomUUID()]))
      .rows[0]!.id;
    const ccv = (
      await db.pool.query<{ id: string }>(
        `insert into core_content_versions (core_content_id, version, brief, policy_version) values ($1, 1, '{"claims": []}', 'p1') returning id`,
        [core],
      )
    ).rows[0]!.id;
    await db.pool.query(
      `insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
       select channel_id, $2, kind, slot_at, 'drafting' from schedule_slots
        where channel_id = $1 and slot_at = (select min(slot_at) from schedule_slots where channel_id = $1 and slot_at > now() + $3 * interval '1 millisecond' - interval '1 second')`,
      [channelId, ccv, offsetMs],
    );
  };
  const slotsOf = async (channelId: string) =>
    (
      await db.pool.query<{ ahead: string; held: boolean }>(
        `select case when s.slot_at > now() then 'future' else 'past' end as ahead,
                exists (select 1 from channel_drafts d where d.channel_id = s.channel_id and d.kind = s.kind and d.slot_at = s.slot_at) as held
           from schedule_slots s where s.channel_id = $1 order by s.slot_at`,
        [channelId],
      )
    ).rows;
  const queued = async (channelId: string) =>
    (await db.pool.query<{ queued_at: string }>(`select queued_at::text as queued_at from schedule_replans where channel_id = $1`, [channelId])).rows[0]?.queued_at;

  it('a lowered plan removes the future slots with no draft at once, keeps a slot that holds one and every past slot, and queues the channel', async () => {
    const id = await channel();
    await slot(id, -DAY); // past
    await slot(id, -60_000); // a minute ago
    for (const hours of [1, 2, 3, 26, 27]) await slot(id, hours * 3_600_000);
    await holdWithDraft(id, 3 * 3_600_000);
    expect(await queued(id)).toBeUndefined();

    await rw.query(`update channels set posting_plan = '{"posts_per_day": 1, "shorts_per_week": 0}' where id = $1`, [id]);
    expect(await slotsOf(id)).toEqual([
      { ahead: 'past', held: false },
      { ahead: 'past', held: false },
      { ahead: 'future', held: true },
    ]);
    expect(await queued(id)).toBeDefined();
  });

  it('a pause, a close or a new timezone removes the empty future slots; a change of anything else, or the same value again, does nothing', async () => {
    const id = await channel();
    for (const hours of [1, 2]) await slot(id, hours * 3_600_000);
    await rw.query(`update channels set display_name = 'Renamed' where id = $1`, [id]);
    // The same plan, status and zone again: the trigger's WHEN skips it.
    await rw.query(`update channels set posting_plan = $2, status = 'active', timezone = timezone where id = $1`, [id, JSON.stringify(PLAN)]);
    expect(await slotsOf(id)).toHaveLength(2);
    expect(await queued(id)).toBeUndefined();

    await rw.query(`update channels set status = 'paused' where id = $1`, [id]);
    expect(await slotsOf(id)).toEqual([]);
    const first = await queued(id);
    await rw.query(`update channels set status = 'active' where id = $1`, [id]);
    // Queued again, later: a sweep that read the first request does not clear the second.
    expect((await queued(id))! > first!).toBe(true);

    const moved = await channel();
    await slot(moved, 3_600_000);
    await rw.query(`update channels set timezone = 'Asia/Tokyo' where id = $1 and timezone <> 'Asia/Tokyo'`, [moved]);
    expect(await slotsOf(moved)).toEqual([]); // a new zone moves every local time (TL on #85)

    const closed = await channel();
    await slot(closed, 3_600_000);
    await rw.query(`update channels set status = 'closed' where id = $1`, [closed]);
    expect(await slotsOf(closed)).toEqual([]);
  });

  it('app_rw cannot remove a slot, queue a channel, or run prune_empty_slots() (42501)', async () => {
    const id = await channel();
    await slot(id, 3_600_000);
    await expect(rw.query(`delete from schedule_slots where channel_id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query(`update schedule_slots set slot_at = slot_at where channel_id = $1`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query(`insert into schedule_replans (channel_id, queued_at) values ($1, now())`, [id])).rejects.toMatchObject({ code: DENIED });
    await expect(rw.query(`select prune_empty_slots($1)`, [id])).rejects.toMatchObject({ code: DENIED });
    expect(await slotsOf(id)).toHaveLength(1);
  });

  it('even the owner cannot remove a slot that holds a draft (23503)', async () => {
    const id = await channel();
    await slot(id, 3_600_000);
    await holdWithDraft(id, 3_600_000);
    await expect(db.pool.query(`delete from schedule_slots where channel_id = $1`, [id])).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'channel_drafts_slot_fk' });
  });

  it("a caller's temp tables cannot catch or hide the rows: prune_empty_slots() works on public.* (TL on #84)", async () => {
    const id = await channel();
    for (const hours of [1, 2]) await slot(id, hours * 3_600_000);
    const attacker = new pg.Client({ connectionString: db.runtimeUrl });
    await attacker.connect();
    try {
      // A temp channel_drafts that "holds" every slot would keep them all; a temp schedule_slots or
      // schedule_replans would take the delete or the request instead of the real tables.
      await attacker.query(`create temp table channel_drafts (channel_id uuid, kind draft_kind, slot_at timestamptz)`);
      await attacker.query(`insert into pg_temp.channel_drafts select channel_id, kind, slot_at from schedule_slots where channel_id = $1`, [id]);
      await attacker.query(`create temp table schedule_slots (channel_id uuid, kind draft_kind, slot_at timestamptz)`);
      await attacker.query(`insert into pg_temp.schedule_slots values ($1, 'post', now() + interval '1 hour')`, [id]);
      await attacker.query(`create temp table schedule_replans (channel_id uuid primary key, queued_at timestamptz)`);
      await attacker.query(`update channels set status = 'paused' where id = $1`, [id]);

      expect(await slotsOf(id)).toEqual([]);
      expect(await queued(id)).toBeDefined();
      const temp = await attacker.query<{ n: number }>(
        `select (select count(*) from pg_temp.schedule_slots)::int * 100 + (select count(*) from pg_temp.schedule_replans)::int as n`,
      );
      expect(temp.rows[0]!.n).toBe(100); // untouched: its one row is still there, and nothing was queued in it
    } finally {
      await attacker.end();
    }
  });

  describe('the sweep writes nothing from a plan that has changed since it read it', () => {
    const at = new Date(Date.now() + 1_000);
    const day = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const slots = [{ kind: 'post' as const, local_day: day, local_time: '12:00' }];

    it('planChannelDay with the old plan, or for a channel paused since: no run row and no slot', async () => {
      const id = await channel();
      await rw.query(`update channels set posting_plan = '{"posts_per_day": 1, "shorts_per_week": 0}' where id = $1`, [id]);
      await expect(planChannelDay(rw, { channelId: id, timezone: 'UTC', postingPlan: PLAN, localDay: day, slots, now: at })).resolves.toEqual({ ran: false, created: 0 });
      await rw.query(`update channels set status = 'paused', posting_plan = $2 where id = $1`, [id, JSON.stringify(PLAN)]);
      await expect(planChannelDay(rw, { channelId: id, timezone: 'UTC', postingPlan: PLAN, localDay: day, slots, now: at })).resolves.toEqual({ ran: false, created: 0 });
      await expect(planChannelDay(rw, { channelId: id, timezone: 'Europe/London', postingPlan: PLAN, localDay: day, slots, now: at })).resolves.toEqual({
        ran: false,
        created: 0,
      });
      expect(await slotsOf(id)).toEqual([]);
      expect((await db.pool.query(`select 1 from schedule_runs where channel_id = $1`, [id])).rowCount).toBe(0);
    });

    it('replanChannel clears only the request it read, and fills only from the current plan', async () => {
      const id = await channel();
      await rw.query(`update channels set posting_plan = '{"posts_per_day": 2, "shorts_per_week": 0}' where id = $1`, [id]);
      const read = (await queued(id))!;
      // Changed again after the sweep read it: newer request, newer plan.
      await rw.query(`update channels set posting_plan = '{"posts_per_day": 1, "shorts_per_week": 0}' where id = $1`, [id]);
      const stale = { posts_per_day: 2, shorts_per_week: 0 };
      await expect(replanChannel(rw, { channelId: id, timezone: 'UTC', postingPlan: stale, queuedAt: read, slots, now: at })).resolves.toEqual({
        created: 0,
        cleared: false,
      });
      expect(await queued(id)).toBeDefined();
      const current = { posts_per_day: 1, shorts_per_week: 0 };
      await expect(replanChannel(rw, { channelId: id, timezone: 'UTC', postingPlan: current, queuedAt: (await queued(id))!, slots, now: at })).resolves.toEqual({
        created: 1,
        cleared: true,
      });
      expect(await queued(id)).toBeUndefined();
    });
  });
});
