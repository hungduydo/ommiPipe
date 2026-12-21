import { randomBytes, randomUUID } from 'node:crypto';
import { activateChannel, createPool, listChannelsToPlan, parseTokenKey, planChannelDay, storeToken } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { ACTIVATION_SCOPES, PLAN_RUN_LOCAL_TIME, planSlots, postingPlanSchema } from '@nuoikenh/domain';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { asOwner, OWNER_ID, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#91: POST /channels/:id/activate (design #61 §1, §4, §6 AC 1–3), on the app_rw login as in
// Compose, with a fake clock and token rows written by #86's storeToken.
describe('POST /channels/:id/activate (nuoikenh#91)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let app: ReturnType<typeof buildApp>;
  // 17:10 UTC on Monday 4 January is 00:10 on Tuesday 5 January in Asia/Ho_Chi_Minh (UTC+7).
  const NOW = new Date('2027-01-04T17:10:00Z');
  const LOCAL_TODAY = '2027-01-05';
  const kek = parseTokenKey(randomBytes(32).toString('base64'));
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    app = buildApp({ checkDb: async () => ({ status: 'up', latencyMs: 0 }), serviceToken: TEST_SERVICE_TOKEN, db: rw, now: () => NOW });
  });
  afterAll(async () => {
    await app.close();
    await rw.end();
    await db.drop();
  });

  type Platform = 'facebook' | 'threads' | 'youtube';
  const channel = async ({ platform = 'facebook' as Platform, language = 'en', status = 'setup' } = {}) => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, $2, $3, 'A page', $4, 'Asia/Ho_Chi_Minh', $5) returning id`,
      [niche, platform, randomUUID(), language, status],
    );
    return { id: rows[0]!.id, nicheId: niche, platform };
  };
  const token = async (c: { id: string; platform: Platform }, over: { scopes?: readonly string[]; expiresAt?: Date | null; lastCheckOk?: boolean } = {}) => {
    await storeToken(rw, { channelId: c.id, platform: c.platform, token: `t-${randomUUID()}`, scopes: over.scopes ?? ACTIVATION_SCOPES[c.platform], expiresAt: over.expiresAt ?? null }, kek);
    if (over.lastCheckOk !== undefined) {
      await db.pool.query(`update channel_tokens set last_check_ok = $2, last_checked_at = now(), last_check_reason = $3 where channel_id = $1`, [
        c.id,
        over.lastCheckOk,
        over.lastCheckOk ? null : 'token_invalid',
      ]);
    }
  };
  const activate = (id: string, headers: Record<string, string> = asOwner()) => app.inject({ method: 'POST', url: `/channels/${id}/activate`, headers });

  const count = async (from: string, id: string) => (await db.pool.query<{ n: number }>(`select count(*)::int as n from ${from} where channel_id = $1`, [id])).rows[0]!.n;
  const pgbossJobs = async (id: string) => {
    const { rows } = await db.pool.query<{ t: string | null }>(`select to_regclass('pgboss.job')::text as t`);
    if (!rows[0]!.t) return 0;
    return (await db.pool.query<{ n: number }>(`select count(*)::int as n from pgboss.job where data::text like '%' || $1 || '%'`, [id])).rows[0]!.n;
  };
  const state = async (id: string) => ({
    channel: (await db.pool.query(`select status, to_char(nurtured_from, 'YYYY-MM-DD') as nurtured_from from channels where id = $1`, [id])).rows[0],
    slots: await count('schedule_slots', id),
    replans: await count('schedule_replans', id),
    activations: (await db.pool.query<{ n: number }>(`select count(*)::int as n from audit_log where channel_id = $1 and action = 'channel.activate'`, [id])).rows[0]!.n,
    jobs: await pgbossJobs(id),
  });
  const untouched = { channel: { status: 'setup', nurtured_from: null }, slots: 0, replans: 0, activations: 0, jobs: 0 };

  /** What the daily `schedule.plan` run does for one channel (apps/worker/src/jobs/schedule.ts, #85). */
  const planToday = async (id: string) => {
    const listed = (await listChannelsToPlan(rw, NOW, PLAN_RUN_LOCAL_TIME)).find((c) => c.id === id);
    if (!listed) return;
    await planChannelDay(rw, {
      channelId: id,
      timezone: listed.timezone,
      postingPlan: listed.posting_plan,
      localDay: listed.local_day,
      slots: planSlots(postingPlanSchema.parse(listed.posting_plan), listed.platform, listed.local_day),
      now: NOW,
    });
  };
  const slotsByKind = async (id: string) =>
    (await db.pool.query(`select kind, count(*)::int as n from schedule_slots where channel_id = $1 group by kind order by kind`, [id])).rows;

  it('AC 1: activates a supported channel with the defaults; nurtured_from is today in its zone; schedule.plan makes 7 posts and 3 Shorts', async () => {
    const c = await channel();
    await token(c);
    const res = await activate(c.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: c.id,
      nicheId: c.nicheId,
      platform: 'facebook',
      displayName: 'A page',
      language: 'en',
      reviewMode: 'review_first',
      postingPlan: { posts_per_day: 1, shorts_per_week: 3 },
      status: 'active',
      nurturedFrom: LOCAL_TODAY,
      publishMode: 'live',
    });
    // The status change queues the re-plan (#85); nothing else is created by the api.
    expect(await state(c.id)).toEqual({ channel: { status: 'active', nurtured_from: LOCAL_TODAY }, slots: 0, replans: 1, activations: 1, jobs: 0 });
    const audit = (await db.pool.query(`select actor_kind, actor, details from audit_log where channel_id = $1 and action = 'channel.activate'`, [c.id])).rows;
    expect(audit).toEqual([{ actor_kind: 'owner', actor: OWNER_ID, details: { platform: 'facebook', nurtured_from: LOCAL_TODAY } }]);
    await planToday(c.id);
    expect(await slotsByKind(c.id)).toEqual([
      { kind: 'post', n: 7 },
      { kind: 'short', n: 3 },
    ]);
  });

  it('AC 2: a second activation changes nothing and adds no slot', async () => {
    const c = await channel();
    await token(c);
    expect((await activate(c.id)).statusCode).toBe(200);
    await planToday(c.id);
    const before = await state(c.id);
    const again = await activate(c.id);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ status: 'active', nurturedFrom: LOCAL_TODAY });
    await planToday(c.id);
    expect(await state(c.id)).toEqual(before);
    expect(before.slots).toBe(10);
    expect(before.activations).toBe(1);
  });

  describe('AC 3: refused with every reason; status stays setup, no slots, no jobs', () => {
    const refused = async (id: string, reasons: string[]) => {
      const res = await activate(id);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: 'activation_refused', message: expect.any(String), reasons });
      expect(await state(id)).toEqual(untouched);
    };

    it('token_missing without a token', async () => {
      await refused((await channel()).id, ['token_missing']);
    });

    it('token_missing after a failed check (a revoked token)', async () => {
      const c = await channel();
      await token(c, { lastCheckOk: false });
      await refused(c.id, ['token_missing']);
    });

    it('token_missing once the token has expired', async () => {
      const c = await channel({ platform: 'threads' });
      await token(c, { expiresAt: new Date(NOW.getTime() - 1000) });
      await refused(c.id, ['token_missing']);
    });

    it('scope_missing:<scope> for each scope the token lacks', async () => {
      const c = await channel();
      await token(c, { scopes: ['pages_show_list', 'pages_read_engagement'] });
      await refused(c.id, ['scope_missing:pages_manage_posts', 'scope_missing:read_insights']);
    });

    it('language_not_supported', async () => {
      const c = await channel({ language: 'vi' });
      await token(c);
      await refused(c.id, ['language_not_supported']);
    });

    it('two reasons at once', async () => {
      await refused((await channel({ language: 'vi' })).id, ['token_missing', 'language_not_supported']);
    });

    // platform_not_in_mvp cannot be stored: the platform enum holds only the MVP platforms. The domain
    // test covers the code (packages/domain/test/activation.test.ts).
  });

  it('YouTube is activated for dry runs only (D44), with Shorts slots only', async () => {
    const c = await channel({ platform: 'youtube' });
    await token(c);
    const res = await activate(c.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ platform: 'youtube', status: 'active', publishMode: 'dry_run' });
    await planToday(c.id);
    expect(await slotsByKind(c.id)).toEqual([{ kind: 'short', n: 3 }]);
  });

  it('409 for a paused or closed channel; nothing changes', async () => {
    for (const status of ['paused', 'closed']) {
      const c = await channel({ status });
      await token(c);
      const res = await activate(c.id);
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error).toBe('channel_not_in_setup');
      expect((await state(c.id)).channel.status).toBe(status);
      expect((await state(c.id)).activations).toBe(0);
    }
  });

  it('404 for an unknown or malformed channel id; nothing is written', async () => {
    const before = (await db.pool.query<{ n: number }>(`select count(*)::int as n from audit_log where action = 'channel.activate'`)).rows[0]!.n;
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await activate(id);
      expect(res.statusCode, id).toBe(404);
      expect(res.json().error).toBe('channel_not_found');
    }
    expect((await db.pool.query<{ n: number }>(`select count(*)::int as n from audit_log where action = 'channel.activate'`)).rows[0]!.n).toBe(before);
  });

  it('401 without the service token, even with an X-Actor (#87); nothing changes', async () => {
    const c = await channel();
    await token(c);
    const calls: Record<string, string>[] = [{ 'x-actor': OWNER_ID }, { authorization: 'Bearer wrong-token-of-sufficient-length-000000', 'x-actor': OWNER_ID }];
    for (const headers of calls) {
      expect((await activate(c.id, headers)).statusCode).toBe(401);
    }
    expect(await state(c.id)).toEqual(untouched);
  });

  it('the update holds only while the checks hold: a token revoked after the checks activates nothing', async () => {
    const c = await channel();
    await token(c);
    await db.pool.query(`update channel_tokens set last_check_ok = false, last_checked_at = now(), last_check_reason = 'token_invalid' where channel_id = $1`, [c.id]);
    const input = { channelId: c.id, now: NOW, platforms: ['facebook'], languages: ['en'], scopes: ACTIVATION_SCOPES.facebook };
    await expect(activateChannel(rw, input, { kind: 'owner', id: OWNER_ID })).resolves.toBeUndefined();
    await db.pool.query(`update channel_tokens set last_check_ok = true, last_check_reason = null where channel_id = $1`, [c.id]);
    await expect(activateChannel(rw, { ...input, scopes: [...ACTIVATION_SCOPES.facebook, 'extra_scope'] }, { kind: 'owner', id: OWNER_ID })).resolves.toBeUndefined();
    await expect(activateChannel(rw, { ...input, languages: ['vi'] }, { kind: 'owner', id: OWNER_ID })).resolves.toBeUndefined();
    // Expired by the time of the update.
    await db.pool.query(`update channel_tokens set expires_at = '2028-01-01T00:00:00Z' where channel_id = $1`, [c.id]);
    await expect(activateChannel(rw, { ...input, now: new Date('2030-01-01T00:00:00Z') }, { kind: 'owner', id: OWNER_ID })).resolves.toBeUndefined();
    expect(await state(c.id)).toEqual(untouched);
    await expect(activateChannel(rw, input, { kind: 'owner', id: OWNER_ID })).resolves.toMatchObject({ status: 'active', nurturedFrom: LOCAL_TODAY });
  });

  it('the update needs the channel still in setup: a channel paused after the checks is not activated', async () => {
    const c = await channel({ status: 'paused' });
    await token(c);
    const input = { channelId: c.id, now: NOW, platforms: ['facebook'], languages: ['en'], scopes: ACTIVATION_SCOPES.facebook };
    await expect(activateChannel(rw, input, { kind: 'owner', id: OWNER_ID })).resolves.toBeUndefined();
    expect((await state(c.id)).channel).toEqual({ status: 'paused', nurtured_from: null });
  });
});
