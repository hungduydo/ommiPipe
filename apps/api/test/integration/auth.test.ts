import { randomBytes, randomUUID } from 'node:crypto';
import { facebookProvider } from '@nuoikenh/adapters';
import { FakeMeta } from '@nuoikenh/adapters/testing';
import { createPool, parseTokenKey } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { isOpenRoute, OPEN_ROUTES } from '../../src/auth.js';
import { stateKeyFrom } from '../../src/oauth/state.js';
import { asOwner, OWNER_ID, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#87 (ADR-021): one service token, default deny, X-Actor only after the token. On the app_rw
// login as in Compose, with every route the api has (channel settings and Meta OAuth).
const FB_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'];
const UNAUTHORIZED = { error: 'unauthorized' };

describe('api authentication (nuoikenh#87)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let meta: FakeMeta;
  const kek = parseTokenKey(randomBytes(32).toString('base64'));
  const logs: string[] = [];
  const build = (serviceToken = TEST_SERVICE_TOKEN) =>
    buildApp({
      checkDb: async () => ({ status: 'up', latencyMs: 0 }),
      serviceToken,
      db: rw,
      logger: { level: 'info', stream: { write: (line: string) => void logs.push(line) } },
      oauth: { kek, stateKey: stateKeyFrom(kek.key), redirectBase: 'http://127.0.0.1:3300', providers: { facebook: facebookProvider(meta.facebookConfig) } },
    });
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    meta = await FakeMeta.start();
    app = build();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await meta.close();
    await rw.end();
    await db.drop();
  });

  /** Rows in every table of the public schema: "nothing written" means this does not change. */
  const rowCounts = async () => {
    const { rows } = await db.pool.query<{ t: string }>(`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
    const counts: Record<string, number> = {};
    for (const { t } of rows) counts[t] = Number((await db.pool.query<{ n: string }>(`select count(*) as n from "${t}"`)).rows[0]!.n);
    return counts;
  };
  const niche = async () => (await rw.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
  const channel = async () =>
    (
      await rw.query<{ id: string }>(
        `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
         values ($1, 'facebook', $2, 'P', 'en', 'UTC', 'setup') returning id`,
        [await niche(), randomUUID()],
      )
    ).rows[0]!.id;

  /** A concrete request for a route pattern, with a body a handler would accept. */
  const requestFor = async (route: { method: string; url: string }) => ({
    method: route.method as 'GET',
    url: `${route.url.replace(':platform', 'facebook').replace(':id', await channel())}${route.url.endsWith('/start') ? `?niche_id=${await niche()}&timezone=UTC` : ''}`,
    ...(['GET', 'HEAD'].includes(route.method) ? {} : { payload: { name: `niche ${randomUUID()}`, timezone: 'Europe/London' } }),
  });

  const BAD_AUTH: Array<[string, Record<string, string>]> = [
    ['no Authorization header', {}],
    ['an empty Bearer', { authorization: 'Bearer ' }],
    ['a wrong token', { authorization: `Bearer ${randomBytes(32).toString('base64url')}` }],
    ['the token one byte short', { authorization: `Bearer ${TEST_SERVICE_TOKEN.slice(0, -1)}` }],
    ['the token with a byte more', { authorization: `Bearer ${TEST_SERVICE_TOKEN}x` }],
    ['a Basic scheme', { authorization: `Basic ${Buffer.from(`owner:${TEST_SERVICE_TOKEN}`).toString('base64')}` }],
    ['the token without a scheme', { authorization: TEST_SERVICE_TOKEN }],
  ];

  it('AC1 + AC3: every route outside the allow-list answers 401 to a missing or bad token, even with X-Actor, and writes nothing', async () => {
    const protectedRoutes = app.registeredRoutes.filter((r) => !isOpenRoute(r.method, r.url));
    // Not vacuous: the routes of #84 and #86 are all in the table.
    expect(protectedRoutes).toEqual(
      expect.arrayContaining([
        { method: 'POST', url: '/niches' },
        { method: 'PATCH', url: '/channels/:id' },
        { method: 'GET', url: '/oauth/:platform/start' },
        { method: 'HEAD', url: '/oauth/:platform/start' },
      ]),
    );
    expect(app.registeredRoutes.filter((r) => isOpenRoute(r.method, r.url))).toEqual(OPEN_ROUTES);

    for (const route of protectedRoutes) {
      const request = await requestFor(route);
      const before = await rowCounts();
      for (const [what, headers] of BAD_AUTH) {
        for (const actor of [{}, { 'x-actor': OWNER_ID }]) {
          const res = await app.inject({ ...request, headers: { ...headers, ...actor } });
          const label = `${route.method} ${route.url}, ${what}, ${Object.keys(actor).length ? 'with' : 'without'} X-Actor`;
          expect(res.statusCode, label).toBe(401);
          if (route.method !== 'HEAD') expect(res.json(), label).toEqual(UNAUTHORIZED);
          expect(res.headers['www-authenticate'], label).toBe('Bearer');
        }
      }
      expect(await rowCounts(), `${route.method} ${route.url}`).toEqual(before);
    }
  });

  it('AC2: the token with an X-Actor is handled, and the audit row names that actor', async () => {
    const id = await channel();
    const actor = randomUUID();
    const res = await app.inject({ method: 'PATCH', url: `/channels/${id}`, headers: asOwner(actor), payload: { timezone: 'Europe/London' } });
    expect(res.statusCode).toBe(200);
    const { rows } = await db.pool.query(`select actor_kind, actor, action from audit_log where channel_id = $1`, [id]);
    expect(rows).toEqual([{ actor_kind: 'owner', actor, action: 'channel.settings' }]);
  });

  it('AC3: with the token, a missing X-Actor is 400 actor_required and a non-uuid one 400 invalid_actor; nothing written', async () => {
    const id = await channel();
    const before = await rowCounts();
    const auth = { authorization: `Bearer ${TEST_SERVICE_TOKEN}` };
    const missing = await app.inject({ method: 'POST', url: '/niches', headers: auth, payload: { name: `n ${randomUUID()}` } });
    expect([missing.statusCode, missing.json()]).toEqual([400, { error: 'actor_required' }]);
    for (const bad of ['owner', '', `${OWNER_ID}x`, "1' or '1'='1"]) {
      const res = await app.inject({ method: 'PATCH', url: `/channels/${id}`, headers: { ...auth, 'x-actor': bad }, payload: { timezone: 'UTC' } });
      expect([res.statusCode, res.json()], bad).toEqual([400, { error: 'invalid_actor' }]);
    }
    expect(await rowCounts()).toEqual(before);
  });

  it('AC5: after rotation the previous token is refused and the new one works', async () => {
    const next = `rotated-${randomBytes(24).toString('base64url')}`;
    const rotated = build(next);
    try {
      const old = await rotated.inject({ method: 'POST', url: '/niches', headers: asOwner(), payload: { name: `n ${randomUUID()}` } });
      expect(old.statusCode).toBe(401);
      const fresh = await rotated.inject({ method: 'POST', url: '/niches', headers: { authorization: `Bearer ${next}`, 'x-actor': OWNER_ID }, payload: { name: `n ${randomUUID()}` } });
      expect(fresh.statusCode).toBe(201);
    } finally {
      await rotated.close();
    }
  });

  it('AC6: /healthz and the OAuth callback answer without a token; /healthz shows status only', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok', service: 'api', db: 'up' });
    const callback = await app.inject({ method: 'GET', url: '/oauth/facebook/callback?code=x&state=y' });
    expect(callback.statusCode).toBe(400);
    expect(callback.json()).toMatchObject({ error: 'invalid_state' });
  });

  it('AC7: the callback (no token) audits the connect as the actor who started the flow', async () => {
    const actor = randomUUID();
    const id = String(Math.floor(Math.random() * 1e12));
    const start = await app.inject({ method: 'GET', url: `/oauth/facebook/start?niche_id=${await niche()}&timezone=UTC`, headers: asOwner(actor) });
    expect(start.statusCode).toBe(302);
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id, name: 'P' }] });
    const res = await app.inject({ method: 'GET', url: `/oauth/facebook/callback?${new URLSearchParams({ code, state })}` });
    expect(res.statusCode).toBe(200);
    const channelId = res.json<{ channels: Array<{ id: string }> }>().channels[0]!.id;
    const { rows } = await db.pool.query(`select actor_kind, actor, action, details from audit_log where channel_id = $1`, [channelId]);
    expect(rows).toEqual([{ actor_kind: 'owner', actor, action: 'channel.connect', details: { platform: 'facebook', created: true } }]);
  });

  it('AC11: an unknown path, with any method, gets the same 401 as a protected route without the token', async () => {
    for (const method of ['GET', 'POST', 'DELETE', 'PUT'] as const) {
      const res = await app.inject({ method, url: `/admin/${randomUUID()}` });
      expect([res.statusCode, res.json()], method).toEqual([401, UNAUTHORIZED]);
    }
    const deleteNiche = await app.inject({ method: 'DELETE', url: `/niches/${randomUUID()}` });
    expect(deleteNiche.statusCode).toBe(401);
  });

  it('AC9: refused calls are logged with route, method and source; no log line holds the token or a header value (runs last)', async () => {
    const all = logs.join('');
    expect(all).toContain('api call refused');
    const refused = logs.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'api call refused');
    expect(refused[0]).toMatchObject({ method: expect.any(String), ip: expect.any(String), reason: expect.stringMatching(/^(no_token|bad_token|no_actor|bad_actor)$/) });
    expect(all).not.toContain(TEST_SERVICE_TOKEN);
    expect(all).not.toContain(TEST_SERVICE_TOKEN.slice(0, -1));
    expect(all).not.toContain('Bearer');
    expect(all).not.toContain('authorization');
  });
});
