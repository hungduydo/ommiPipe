import { randomBytes, randomUUID } from 'node:crypto';
import { facebookProvider, threadsProvider } from '@nuoikenh/adapters';
import { FakeMeta } from '@nuoikenh/adapters/testing';
import { channelAccess, createPool, fetchToken, holdDispatchForToken, markTokenFailed, parseTokenKey, storeToken } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { checkTokens, refreshTokens, tokenJobs, type TokenJobDeps } from '../../src/jobs/tokens.js';
import type { Log } from '../../src/log.js';

// nuoikenh#86: tokens.check and tokens.refresh (design #61 §5) on the connector_rw login, against a
// fake Meta. app_rw stores the tokens, as the api's OAuth callback does.
const FB_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'];
const TH_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights'];
const redirectUri = 'http://127.0.0.1/oauth/callback';

describe('token jobs (nuoikenh#86)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let connector: ReturnType<typeof createPool>;
  let meta: FakeMeta;
  let deps: TokenJobDeps;
  const kek = parseTokenKey(randomBytes(32).toString('base64'));
  const lines: Array<{ level: string; msg: string; extra?: object }> = [];
  const log: Log = (level, msg, extra) => void lines.push({ level, msg, extra });

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    connector = createPool(db.connectorUrl);
    meta = await FakeMeta.start();
    deps = { db: connector, keys: [kek], log, providers: { facebook: facebookProvider(meta.facebookConfig), threads: threadsProvider(meta.threadsConfig) } };
  });
  afterAll(async () => {
    await meta.close();
    await Promise.all([rw.end(), connector.end()]);
    await db.drop();
  });
  beforeEach(async () => {
    meta.failWith = undefined;
    // Each test sees only its own channels.
    await db.pool.query(`delete from channel_tokens`);
  });

  /** A connected channel: a channel row, a token from the fake Meta, stored by app_rw. */
  const connected = async (platform: 'facebook' | 'threads') => {
    const accountId = String(Math.floor(Math.random() * 1e12));
    const provider = deps.providers[platform]!;
    const code = platform === 'facebook'
      ? meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: accountId, name: 'P' }] })
      : meta.threadsLogin({ scopes: TH_SCOPES, user: { id: accountId, username: 'u' } });
    const [account] = (await provider.exchangeCode({ code, redirectUri })).accounts;
    const niche = await rw.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`]);
    const channel = await rw.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, $2, $3, 'P', 'en', 'UTC', 'active') returning id`,
      [niche.rows[0]!.id, platform, accountId],
    );
    const channelId = channel.rows[0]!.id;
    await storeToken(rw, { channelId, platform, token: account!.token, scopes: platform === 'facebook' ? FB_SCOPES : TH_SCOPES, expiresAt: account!.expiresAt }, kek);
    return { channelId, token: account!.token };
  };

  const drafts = async (channelId: string) => {
    const ccv = await db.pool.query<{ id: string }>(
      `with c as (insert into core_contents (niche_id, language, topic_id) select niche_id, 'en', gen_random_uuid() from channels where id = $1 returning id)
       insert into core_content_versions (core_content_id, version, brief, policy_version) select id, 1, '{"claims": []}', 'p1' from c returning id`,
      [channelId],
    );
    // A new draft starts in drafting (#94) and is walked to its state through the allowed transitions:
    // two approved and scheduled, one published.
    const paths = [['awaiting_review', 'scheduled'], ['awaiting_review', 'scheduled'], ['awaiting_review', 'scheduled', 'dispatching', 'published']];
    for (const [i, path] of paths.entries()) {
      const draft = await db.pool.query<{ id: string }>(
        // Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85).
        `with s as (insert into schedule_slots (channel_id, kind, slot_at, local_day)
                    values ($1::uuid, 'post', now() + make_interval(hours => $3::int), current_date) returning slot_at)
         insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
         select $1::uuid, $2::uuid, 'post', s.slot_at, 'drafting' from s returning id`,
        [channelId, ccv.rows[0]!.id, i + 1],
      );
      const id = draft.rows[0]!.id;
      await db.pool.query(
        `insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, 1, '{"text": "b"}', $3, 'system')`,
        [channelId, id, randomBytes(32)],
      );
      for (const status of path) {
        const approve = status === 'scheduled' ? ', approved_revision = current_revision' : '';
        await db.pool.query(`update channel_drafts set status = $2${approve} where id = $1`, [id, status]);
      }
    }
  };
  const draftStates = async (channelId: string) =>
    (await db.pool.query(`select status, hold_reason from channel_drafts where channel_id = $1 order by slot_at`, [channelId])).rows;

  describe('tokens.check', () => {
    it('a revoked token: access missing and the waiting drafts held; a valid one: ok and untouched', async () => {
      const good = await connected('facebook');
      const revoked = await connected('threads');
      await drafts(good.channelId);
      await drafts(revoked.channelId);
      meta.revoke(revoked.token);

      await expect(checkTokens(deps)).resolves.toEqual({ tokens: 2, ok: 1, failed: 1, held: 2, skipped: 0, unreachable: 0 });
      await expect(channelAccess(rw, good.channelId)).resolves.toEqual({ access: 'ok', reason: null });
      await expect(channelAccess(rw, revoked.channelId)).resolves.toEqual({ access: 'missing', reason: 'token_invalid' });
      expect(await draftStates(revoked.channelId)).toEqual([
        { status: 'held', hold_reason: 'token' },
        { status: 'held', hold_reason: 'token' },
        { status: 'published', hold_reason: null },
      ]);
      expect((await draftStates(good.channelId)).map((d) => d.status)).toEqual(['scheduled', 'scheduled', 'published']);
    });

    it('a valid token again releases the token holds, under the review rule (TL ruling on #94)', async () => {
      const channel = await connected('facebook');
      await drafts(channel.channelId);
      // An earlier check failed (say Meta was answering 190 for a while) and held the scheduled drafts.
      await markTokenFailed(connector, channel.channelId, 'token_invalid');
      await expect(holdDispatchForToken(connector, channel.channelId)).resolves.toBe(2);

      await expect(checkTokens(deps)).resolves.toMatchObject({ tokens: 1, ok: 1, failed: 0, held: 0 });
      await expect(channelAccess(rw, channel.channelId)).resolves.toEqual({ access: 'ok', reason: null });
      // The channel is review_first and both drafts were approved at their current revision: scheduled again.
      expect(await draftStates(channel.channelId)).toEqual([
        { status: 'scheduled', hold_reason: null },
        { status: 'scheduled', hold_reason: null },
        { status: 'published', hold_reason: null },
      ]);
      expect(lines.filter((l) => l.msg === 'token holds released').map((l) => l.extra)).toContainEqual({
        channelId: channel.channelId,
        platform: 'facebook',
        scheduled: 2,
        awaitingReview: 0,
      });
    });

    it("an envelope copied from another channel: access missing, and the other channel's token is never used for it", async () => {
      const victim = await connected('facebook');
      const thief = await connected('facebook');
      await db.pool.query(
        `update channel_tokens t set key_id = s.key_id, ciphertext = s.ciphertext, token_iv = s.token_iv, token_tag = s.token_tag,
                dek_wrapped = s.dek_wrapped, dek_iv = s.dek_iv, dek_tag = s.dek_tag
           from channel_tokens s where s.channel_id = $1 and t.channel_id = $2`,
        [victim.channelId, thief.channelId],
      );
      const before = meta.requests.length;
      await expect(checkTokens(deps)).resolves.toMatchObject({ ok: 1, failed: 1 });
      await expect(channelAccess(rw, thief.channelId)).resolves.toEqual({ access: 'missing', reason: 'token_undecryptable' });
      // One check reached Meta with the victim's token: the victim's own.
      expect(meta.requests.slice(before).filter((r) => r.authorization === `Bearer ${victim.token}`)).toHaveLength(1);
    });

    it('a Meta outage changes nothing and fails the run, so pg-boss retries it', async () => {
      const channel = await connected('facebook');
      await db.pool.query(`update channel_tokens set last_checked_at = now() - interval '1 day' where channel_id = $1`, [channel.channelId]);
      const before = (await db.pool.query(`select last_check_ok, last_checked_at from channel_tokens where channel_id = $1`, [channel.channelId])).rows;
      meta.failWith = 503;
      await expect(checkTokens(deps)).rejects.toThrow('tokens.check: 1 of 1 tokens could not be checked');
      expect((await db.pool.query(`select last_check_ok, last_checked_at from channel_tokens where channel_id = $1`, [channel.channelId])).rows).toEqual(before);
    });

    it('a platform with no configured app is skipped, not failed', async () => {
      await connected('threads');
      await expect(checkTokens({ ...deps, providers: { facebook: deps.providers.facebook } })).resolves.toMatchObject({ tokens: 1, skipped: 1, failed: 0 });
    });
  });

  describe('tokens.refresh', () => {
    const age = (channelId: string, days: number) =>
      db.pool.query(`update channel_tokens set refreshed_at = now() - make_interval(days => $2) where channel_id = $1`, [channelId, days]);

    it('renews a Threads token from day 50, leaves younger ones and Facebook Page tokens alone', async () => {
      const old = await connected('threads');
      const young = await connected('threads');
      const page = await connected('facebook');
      await age(old.channelId, 50);
      await age(young.channelId, 49);
      await age(page.channelId, 200);

      await expect(refreshTokens(deps, new Date())).resolves.toMatchObject({ tokens: 2, refreshed: 1, skipped: 1, failed: 0 });
      const renewed = await fetchToken(connector, old.channelId, [kek]);
      expect(renewed?.token).not.toBe(old.token);
      expect(meta.issuedTokens()).toContain(renewed?.token);
      await expect(fetchToken(connector, young.channelId, [kek])).resolves.toMatchObject({ token: young.token });
      const { rows } = await db.pool.query<{ fresh: boolean }>(`select refreshed_at > now() - interval '1 minute' as fresh from channel_tokens where channel_id = $1`, [old.channelId]);
      expect(rows[0]!.fresh).toBe(true);
    });

    it('a revoked token cannot be refreshed: access missing and drafts held', async () => {
      const channel = await connected('threads');
      await drafts(channel.channelId);
      await age(channel.channelId, 55);
      meta.revoke(channel.token);
      await expect(refreshTokens(deps, new Date())).resolves.toMatchObject({ refreshed: 0, failed: 1, held: 2 });
      await expect(channelAccess(rw, channel.channelId)).resolves.toEqual({ access: 'missing', reason: 'token_invalid' });
      // A failed token is not retried by later runs; the owner connects the channel again.
      await expect(refreshTokens(deps, new Date())).resolves.toMatchObject({ tokens: 0 });
    });
  });

  it('the cron jobs run daily, and no log line carries a token (runs last)', async () => {
    expect(tokenJobs(deps).map((j) => [j.name, j.cron])).toEqual([
      ['tokens.check', '23 4 * * *'],
      ['tokens.refresh', '41 4 * * *'],
    ]);
    const all = JSON.stringify(lines);
    expect(all).toContain('channel access missing');
    for (const token of meta.issuedTokens()) expect(all).not.toContain(token);
  });
});
