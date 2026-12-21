import { randomBytes, randomUUID } from 'node:crypto';
import { facebookProvider, threadsProvider } from '@nuoikenh/adapters';
import { FakeMeta } from '@nuoikenh/adapters/testing';
import { createPool, fetchToken, holdDispatchForToken, markTokenFailed, parseTokenKey } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { stateKeyFrom } from '../../src/oauth/state.js';
import { asOwner, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#86: connecting Facebook Pages and Threads accounts (design #61 §1, §4, §6) against a fake
// Meta, on the app_rw login as in Compose. connector_rw (the worker's login) reads the tokens back.
const FB_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'];
const TH_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights'];
const TZ = 'Asia/Ho_Chi_Minh';
const REDIRECT_BASE = 'http://127.0.0.1:3300';

describe('Meta OAuth connect (nuoikenh#86)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let connector: ReturnType<typeof createPool>;
  let meta: FakeMeta;
  let app: ReturnType<typeof buildApp>;
  const kek = parseTokenKey(randomBytes(32).toString('base64'));
  const logs: string[] = [];
  let clock = () => new Date();

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    connector = createPool(db.connectorUrl);
    meta = await FakeMeta.start();
    app = buildApp({
      checkDb: async () => ({ status: 'up', latencyMs: 0 }),
      serviceToken: TEST_SERVICE_TOKEN,
      db: rw,
      logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } },
      oauth: {
        kek,
        stateKey: stateKeyFrom(kek.key),
        redirectBase: REDIRECT_BASE,
        providers: { facebook: facebookProvider(meta.facebookConfig), threads: threadsProvider(meta.threadsConfig) },
        now: () => clock(),
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await meta.close();
    await Promise.all([rw.end(), connector.end()]);
    await db.drop();
  });
  beforeEach(() => {
    clock = () => new Date();
    meta.failWith = undefined;
  });

  const niche = async () => (await rw.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
  const start = async (platform: string, nicheId: string, timezone = TZ) =>
    app.inject({ method: 'GET', headers: asOwner(), url: `/oauth/${platform}/start?niche_id=${nicheId}&timezone=${encodeURIComponent(timezone)}` });
  const stateFrom = async (platform: string, nicheId: string) => {
    const res = await start(platform, nicheId);
    expect(res.statusCode).toBe(302);
    return new URL(res.headers.location as string).searchParams.get('state')!;
  };
  const callback = (platform: string, query: Record<string, string>) =>
    app.inject({ method: 'GET', url: `/oauth/${platform}/callback?${new URLSearchParams(query)}` });
  const connect = async (platform: string, nicheId: string, code: string) => callback(platform, { code, state: await stateFrom(platform, nicheId) });
  const rowsFor = async (externalAccountId: string) => {
    const { rows } = await db.pool.query<{ channels: string; tokens: string }>(
      `select count(distinct c.id) as channels, count(t.channel_id) as tokens
         from channels c left join channel_tokens t on t.channel_id = c.id where c.external_account_id = $1`,
      [externalAccountId],
    );
    return { channels: Number(rows[0]!.channels), tokens: Number(rows[0]!.tokens) };
  };
  const pageId = () => String(100_000 + Math.floor(Math.random() * 900_000_000));

  describe('start', () => {
    it('redirects to the platform with a signed state and the registered callback', async () => {
      const res = await start('facebook', await niche());
      expect(res.statusCode).toBe(302);
      const url = new URL(res.headers.location as string);
      expect(url.origin).toBe(meta.url);
      expect(url.searchParams.get('redirect_uri')).toBe(`${REDIRECT_BASE}/oauth/facebook/callback`);
      expect(url.searchParams.get('scope')).toBe(FB_SCOPES.join(','));
      expect(url.searchParams.get('state')).toMatch(/^[\w-]+\.[\w-]+$/);
    });

    it.each([
      ['an unknown platform', '/oauth/youtube/start', 404, 'unknown_platform'],
      ['no niche', `/oauth/facebook/start?timezone=${TZ}`, 422, 'invalid_request'],
      ['an unknown niche', `/oauth/facebook/start?niche_id=${randomUUID()}&timezone=${TZ}`, 422, 'unknown_niche'],
      ['a made-up time zone', `/oauth/facebook/start?niche_id=${randomUUID()}&timezone=Mars%2FBase`, 422, 'invalid_request'],
    ])('refuses %s', async (_, url, status, error) => {
      const res = await app.inject({ method: 'GET', url, headers: asOwner() });
      expect(res.statusCode).toBe(status);
      expect(res.json()).toMatchObject({ error });
    });

    it('answers 503 for a platform whose app is not configured', async () => {
      const fbOnly = buildApp({
        checkDb: async () => ({ status: 'up', latencyMs: 0 }),
        serviceToken: TEST_SERVICE_TOKEN,
        db: rw,
        oauth: { kek, stateKey: stateKeyFrom(kek.key), redirectBase: REDIRECT_BASE, providers: { facebook: facebookProvider(meta.facebookConfig) } },
      });
      try {
        const res = await fbOnly.inject({ method: 'GET', headers: asOwner(), url: `/oauth/threads/start?niche_id=${await niche()}&timezone=${TZ}` });
        expect(res.statusCode).toBe(503);
        expect(res.json()).toMatchObject({ error: 'platform_not_configured' });
      } finally {
        await fbOnly.close();
      }
    });
  });

  describe('callback', () => {
    it('AC 1: a new Page becomes a channel with English, review first and the default plan, and its token is stored', async () => {
      const nicheId = await niche();
      const id = pageId();
      const res = await connect('facebook', nicheId, meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id, name: 'Home cooking' }] }));
      expect(res.statusCode).toBe(200);
      const [channel] = res.json<{ channels: Array<Record<string, unknown>> }>().channels;
      expect(channel).toMatchObject({
        platform: 'facebook',
        externalAccountId: id,
        displayName: 'Home cooking',
        nicheId,
        language: 'en',
        timezone: TZ,
        reviewMode: 'review_first',
        postingPlan: { posts_per_day: 1, shorts_per_week: 3 },
        status: 'setup',
        nurturedFrom: null,
        created: true,
      });
      await expect(fetchToken(connector, channel!.id as string, [kek])).resolves.toEqual({ token: meta.tokenOf(id), platform: 'facebook' });
      const stored = await rw.query(`select scopes, expires_at, last_check_ok from channel_tokens where channel_id = $1`, [channel!.id]);
      expect(stored.rows).toEqual([{ scopes: FB_SCOPES, expires_at: null, last_check_ok: true }]);
    });

    it('AC 1 for Threads: the account becomes a channel; its token expires in 60 days', async () => {
      const id = pageId();
      const res = await connect('threads', await niche(), meta.threadsLogin({ scopes: TH_SCOPES, user: { id, username: 'cooking.daily' } }));
      expect(res.statusCode).toBe(200);
      const [channel] = res.json<{ channels: Array<{ id: string }> }>().channels;
      expect(channel).toMatchObject({ platform: 'threads', externalAccountId: id, displayName: 'cooking.daily', language: 'en', created: true });
      const { rows } = await rw.query<{ days: number }>(`select round(extract(epoch from expires_at - now()) / 86400)::int as days from channel_tokens where channel_id = $1`, [channel!.id]);
      expect(rows[0]!.days).toBe(60);
      await expect(fetchToken(connector, channel!.id, [kek])).resolves.toEqual({ token: meta.tokenOf(id), platform: 'threads' });
    });

    it('AC 2: the same account again returns the existing channel unchanged, with the new token; two accounts share a niche', async () => {
      const nicheId = await niche();
      const [a, b] = [pageId(), pageId()];
      const first = await connect('facebook', nicheId, meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: a, name: 'A' }, { id: b, name: 'B' }] }));
      const firstChannels = first.json<{ channels: Array<{ id: string; nicheId: string }> }>().channels;
      expect(firstChannels).toHaveLength(2);
      expect(firstChannels.map((c) => c.nicheId)).toEqual([nicheId, nicheId]);

      // Connecting again, even from another niche, finds the same channel and keeps its niche.
      const again = await connect('facebook', await niche(), meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: a, name: 'A renamed' }] }));
      expect(again.statusCode).toBe(200);
      const [channel] = again.json<{ channels: Array<{ id: string; nicheId: string; displayName: string; created: boolean }> }>().channels;
      expect(channel).toMatchObject({ id: firstChannels[0]!.id, nicheId, displayName: 'A', created: false });
      expect(await rowsFor(a)).toEqual({ channels: 1, tokens: 1 });
      await expect(fetchToken(connector, channel!.id, [kek])).resolves.toMatchObject({ token: meta.tokenOf(a) });
    });

    it('reconnecting releases the token holds under the review rule (TL ruling on #94)', async () => {
      const page = pageId();
      const first = await connect('facebook', await niche(), meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: page, name: 'P' }] }));
      const channelId = first.json<{ channels: Array<{ id: string }> }>().channels[0]!.id;
      const ccv = await db.pool.query<{ id: string }>(
        `with c as (insert into core_contents (niche_id, language, topic_id) select niche_id, 'en', gen_random_uuid() from channels where id = $1 returning id)
         insert into core_content_versions (core_content_id, version, brief, policy_version) select id, 1, '{"claims": []}', 'p1' from c returning id`,
        [channelId],
      );
      // Two scheduled drafts on this review_first channel: one approved in review, one scheduled during a
      // spell of auto_publish and never approved. Each sits in its slot (#85) and starts in drafting (#94).
      const draft = async (hours: number, path: string[], mode?: 'auto_publish') => {
        const { rows } = await db.pool.query<{ id: string }>(
          `with s as (insert into schedule_slots (channel_id, kind, slot_at, local_day)
                      values ($1::uuid, 'post', now() + make_interval(hours => $3::int), current_date) returning slot_at)
           insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
           select $1::uuid, $2::uuid, 'post', s.slot_at, 'drafting' from s returning id`,
          [channelId, ccv.rows[0]!.id, hours],
        );
        const id = rows[0]!.id;
        await db.pool.query(
          `insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, 1, '{"text": "b"}', $3, 'system')`,
          [channelId, id, randomBytes(32)],
        );
        if (mode) await db.pool.query(`update channels set review_mode = $2 where id = $1`, [channelId, mode]);
        for (const status of path) {
          const approve = status === 'scheduled' && !mode ? ', approved_revision = current_revision' : '';
          await db.pool.query(`update channel_drafts set status = $2${approve} where id = $1`, [id, status]);
        }
        if (mode) await db.pool.query(`update channels set review_mode = 'review_first' where id = $1`, [channelId]);
        return id;
      };
      const approved = await draft(1, ['awaiting_review', 'scheduled']);
      const unapproved = await draft(2, ['scheduled'], 'auto_publish');
      await markTokenFailed(connector, channelId, 'token_invalid');
      await expect(holdDispatchForToken(connector, channelId)).resolves.toBe(2);

      const again = await connect('facebook', await niche(), meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: page, name: 'P' }] }));
      expect(again.statusCode).toBe(200);
      const states = await db.pool.query(`select id, status, hold_reason from channel_drafts where channel_id = $1`, [channelId]);
      expect(Object.fromEntries(states.rows.map((d) => [d.id, [d.status, d.hold_reason]]))).toEqual({
        [approved]: ['scheduled', null],
        [unapproved]: ['awaiting_review', null],
      });
    });

    it('fewer scopes than required: 422 with one scope_missing reason per scope, and nothing is stored', async () => {
      const id = pageId();
      const res = await connect('facebook', await niche(), meta.facebookLogin({ scopes: ['pages_show_list', 'read_insights'], pages: [{ id, name: 'P' }] }));
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: 'scope_missing', reasons: ['scope_missing:pages_manage_posts', 'scope_missing:pages_read_engagement'] });
      expect(await rowsFor(id)).toEqual({ channels: 0, tokens: 0 });
    });

    it('a bad, missing, expired or other-platform state: 400 and no channel or token', async () => {
      const nicheId = await niche();
      const id = pageId();
      const code = () => meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id, name: 'P' }] });
      const good = await stateFrom('facebook', nicheId);
      const before = meta.requests.length;
      const [payload, signature] = good.split('.');
      const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), nicheId: randomUUID() })).toString('base64url');
      const cases: Array<[string, string, Record<string, string>]> = [
        ['no state', 'facebook', { code: code() }],
        ['garbage', 'facebook', { code: code(), state: 'not-a-state' }],
        ['a changed payload', 'facebook', { code: code(), state: `${forged}.${signature}` }],
        ['a facebook state at the threads callback', 'threads', { code: code(), state: good }],
      ];
      for (const [what, platform, query] of cases) {
        const res = await callback(platform, query);
        expect(res.statusCode, what).toBe(400);
        expect(res.json(), what).toMatchObject({ error: 'invalid_state' });
      }
      clock = () => new Date(Date.now() + 11 * 60_000);
      const expired = await callback('facebook', { code: code(), state: good });
      expect(expired.json()).toMatchObject({ error: 'invalid_state' });
      expect(await rowsFor(id)).toEqual({ channels: 0, tokens: 0 });
      expect(meta.requests.slice(before)).toEqual([]); // no code was exchanged
    });

    it('a reused state: 400 state_reused, and the second code is never exchanged', async () => {
      const state = await stateFrom('facebook', await niche());
      const [a, b] = [pageId(), pageId()];
      expect((await callback('facebook', { code: meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: a, name: 'A' }] }), state })).statusCode).toBe(200);
      const exchanged = meta.requests.length;
      const replay = await callback('facebook', { code: meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: b, name: 'B' }] }), state });
      expect(replay.statusCode).toBe(400);
      expect(replay.json()).toMatchObject({ error: 'state_reused' });
      expect(meta.requests).toHaveLength(exchanged);
      expect(await rowsFor(b)).toEqual({ channels: 0, tokens: 0 });
    });

    it('the owner refuses at the platform: 400 oauth_denied; a Meta outage: 502 provider_error; nothing stored', async () => {
      const denied = await callback('facebook', { error: 'access_denied', state: await stateFrom('facebook', await niche()) });
      expect(denied.statusCode).toBe(400);
      expect(denied.json()).toMatchObject({ error: 'oauth_denied' });

      const id = pageId();
      const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id, name: 'P' }] });
      const state = await stateFrom('facebook', await niche());
      meta.failWith = 500;
      const outage = await callback('facebook', { code, state });
      expect(outage.statusCode).toBe(502);
      expect(outage.json()).toMatchObject({ error: 'provider_error' });
      expect(await rowsFor(id)).toEqual({ channels: 0, tokens: 0 });
    });

    it('no Page shared: 422 no_accounts', async () => {
      const res = await connect('facebook', await niche(), meta.facebookLogin({ scopes: FB_SCOPES, pages: [] }));
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: 'no_accounts' });
    });
  });

  it('no log line or response carries a token, a code or a state (runs last)', async () => {
    const id = pageId();
    const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id, name: 'P' }] });
    const state = await stateFrom('facebook', await niche());
    const res = await callback('facebook', { code, state });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(meta.tokenOf(id));
    const all = logs.join('');
    expect(all).toContain('/oauth/facebook/callback?code=[redacted]&state=[redacted]');
    expect(all).toContain('channels connected');
    expect(all).not.toContain(code);
    expect(all).not.toContain(state.split('.')[1]);
    for (const token of meta.issuedTokens()) expect(all).not.toContain(token);
  });
});
