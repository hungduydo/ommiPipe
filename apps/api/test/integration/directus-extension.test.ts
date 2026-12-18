import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { facebookProvider } from '@nuoikenh/adapters';
import { FakeMeta } from '@nuoikenh/adapters/testing';
import { createPool, parseTokenKey } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import extension, { createApiProxy, type ProxyRequest } from '../../../../ops/directus/extensions/nuoikenh-api/index.js';
import { buildApp } from '../../src/app.js';
import { stateKeyFrom } from '../../src/oauth/state.js';
import { OWNER_ID, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#87 AC4: the Directus extension is the owner's way into the api. A real api on a local
// port, the extension's proxy with the real fetch, and fake Directus requests (accountability is what
// Directus fills from the session on the server).
interface Captured {
  status?: number;
  body?: string | unknown;
  redirect?: [number, string];
  type?: string;
}
const fakeRes = () => {
  const out: Captured = {};
  const res = {
    status: (code: number) => ((out.status = code), res),
    json: (body: unknown) => ((out.body = body), res),
    type: (t: string) => ((out.type = t), res),
    send: (body: string) => ((out.body = body), res),
    redirect: (status: number, url: string) => ((out.redirect = [status, url]), res),
  };
  return { res, out };
};
const owner = { user: OWNER_ID, admin: true };

describe('Directus extension → api (nuoikenh#87, AC4)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let meta: FakeMeta;
  let app: ReturnType<typeof buildApp>;
  let apiUrl: string;
  const kek = parseTokenKey(randomBytes(32).toString('base64'));

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    meta = await FakeMeta.start();
    app = buildApp({
      checkDb: async () => ({ status: 'up', latencyMs: 0 }),
      serviceToken: TEST_SERVICE_TOKEN,
      db: rw,
      oauth: { kek, stateKey: stateKeyFrom(kek.key), redirectBase: 'http://127.0.0.1:3300', providers: { facebook: facebookProvider(meta.facebookConfig) } },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    apiUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app.close();
    await meta.close();
    await rw.end();
    await db.drop();
  });

  const proxy = (fetchImpl: typeof fetch = fetch) => createApiProxy({ apiUrl, token: TEST_SERVICE_TOKEN, fetch: fetchImpl });
  const call = async (req: ProxyRequest & { headers?: Record<string, string> }, fetchImpl?: typeof fetch) => {
    const { res, out } = fakeRes();
    await proxy(fetchImpl)(req, res);
    return out;
  };
  const audit = async (name: string) =>
    (await db.pool.query(`select actor_kind, actor, action from audit_log where details->>'name' = $1`, [name])).rows;

  it('the owner calls the api; the audit row holds the session user, not a forged X-Actor header', async () => {
    const name = `Gardening ${randomUUID()}`;
    const forged = randomUUID();
    const out = await call({ method: 'POST', url: '/niches', body: { name }, accountability: owner, headers: { 'x-actor': forged, authorization: 'Bearer x' } });
    expect(out.status).toBe(201);
    expect(JSON.parse(out.body as string)).toMatchObject({ name });
    expect(await audit(name)).toEqual([{ actor_kind: 'owner', actor: OWNER_ID, action: 'niche.create' }]);
  });

  it('an actor field in the body is not an actor: the strict body is refused, nothing written', async () => {
    const name = `Cooking ${randomUUID()}`;
    const out = await call({ method: 'POST', url: '/niches', body: { name, actor: randomUUID() }, accountability: owner });
    expect(out.status).toBe(422);
    expect(await audit(name)).toEqual([]);
  });

  it.each([
    ['no Directus user', null],
    ['a public request', { user: null, admin: false }],
    ['a signed-in user without the admin role', { user: randomUUID(), admin: false }],
  ])('%s gets 403 and the api is never called', async (_, accountability) => {
    const spy = vi.fn(fetch);
    const out = await call({ method: 'POST', url: '/niches', body: { name: `n ${randomUUID()}` }, accountability }, spy);
    expect(out.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it('OAuth start comes back as a redirect to the platform, and no response carries the token', async () => {
    const niche = (await rw.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`n ${randomUUID()}`])).rows[0]!.id;
    const out = await call({ method: 'GET', url: `/oauth/facebook/start?niche_id=${niche}&timezone=UTC`, accountability: owner });
    expect(out.redirect?.[0]).toBe(302);
    expect(out.redirect?.[1]).toMatch(new RegExp(`^${meta.url}/fb-dialog/`));
    expect(JSON.stringify(out)).not.toContain(TEST_SERVICE_TOKEN);
    const refused = await call({ method: 'GET', url: '/nope', accountability: owner });
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused)).not.toContain(TEST_SERVICE_TOKEN);
  });

  it('an unreachable api is a 502, and a missing token or url a 503, never an open call', async () => {
    const down = createApiProxy({ apiUrl: 'http://127.0.0.1:9', token: TEST_SERVICE_TOKEN });
    const a = fakeRes();
    await down({ method: 'GET', url: '/healthz', accountability: owner }, a.res);
    expect(a.out).toMatchObject({ status: 502, body: { error: 'api_unreachable' } });
    const spy = vi.fn(fetch);
    const unset = createApiProxy({ apiUrl, token: undefined, fetch: spy });
    const b = fakeRes();
    await unset({ method: 'GET', url: '/healthz', accountability: owner }, b.res);
    expect(b.out).toMatchObject({ status: 503 });
    expect(spy).not.toHaveBeenCalled();
    // A token published in the repository (the old compose fallback) is treated as not configured.
    const published = createApiProxy({ apiUrl, token: 'local-only-api-service-token-not-for-production', fetch: spy });
    const c = fakeRes();
    await published({ method: 'GET', url: '/healthz', accountability: owner }, c.res);
    expect(c.out).toMatchObject({ status: 503, body: { error: 'api_not_configured' } });
    expect(spy).not.toHaveBeenCalled();
  });

  it('mounts at /nuoikenh/api in Directus', () => {
    const use = vi.fn();
    extension.handler({ use }, {});
    expect(extension.id).toBe('nuoikenh');
    expect(use).toHaveBeenCalledWith('/api', expect.any(Function));
  });
});
