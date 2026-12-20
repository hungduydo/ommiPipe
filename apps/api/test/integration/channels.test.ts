import { randomUUID } from 'node:crypto';
import { createPool, getChannel, listNichePeriods } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { asOwner, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#84: POST /niches and PATCH /channels/:id (design #61 §4, §6), on the app_rw login as in Compose.
describe('niche and channel API (nuoikenh#84)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let app: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    app = buildApp({ checkDb: async () => ({ status: 'up', latencyMs: 0 }), serviceToken: TEST_SERVICE_TOKEN, db: rw });
  });
  afterAll(async () => {
    await app.close();
    await rw.end();
    await db.drop();
  });

  const postNiche = (body: unknown) => app.inject({ headers: asOwner(), method: 'POST', url: '/niches', payload: body as object });
  const patch = (id: string, body: unknown) => app.inject({ headers: asOwner(), method: 'PATCH', url: `/channels/${id}`, payload: body as object });
  const newNiche = async () => (await postNiche({ name: `niche ${randomUUID()}` })).json<{ id: string }>().id;
  const channel = async () => {
    const nicheId = await newNiche();
    const { rows } = await rw.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
       values ($1, 'facebook', $2, 'A page', 'en', 'Asia/Ho_Chi_Minh', 'setup') returning id`,
      [nicheId, randomUUID()],
    );
    return { id: rows[0]!.id, nicheId };
  };
  const snapshot = async (id: string) => ({ settings: await getChannel(rw, id), periods: await listNichePeriods(rw, id) });

  describe('POST /niches', () => {
    it('creates a niche, trimmed', async () => {
      const name = `Home cooking ${randomUUID()}`;
      const res = await postNiche({ name: `  ${name} ` });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: expect.any(String), name });
    });

    it('rejects the same name in another case with 409', async () => {
      const name = `Gardening ${randomUUID()}`;
      await postNiche({ name });
      const res = await postNiche({ name: name.toUpperCase() });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'niche_exists' });
    });

    it.each([{ name: '' }, { name: '   ' }, {}, { name: 42 }])('rejects %j with 422 and writes nothing', async (body) => {
      const before = (await rw.query(`select count(*)::int as n from niches`)).rows[0];
      const res = await postNiche(body);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: 'invalid_request', issues: [expect.objectContaining({ path: 'name' })] });
      expect((await rw.query(`select count(*)::int as n from niches`)).rows[0]).toEqual(before);
    });

    it('has no delete route', async () => {
      const id = await newNiche();
      expect((await app.inject({ headers: asOwner(), method: 'DELETE', url: `/niches/${id}` })).statusCode).toBe(404);
    });
  });

  describe('PATCH /channels/:id', () => {
    it('saves the settings and returns the channel', async () => {
      const c = await channel();
      const nicheId = await newNiche();
      const res = await patch(c.id, { niche_id: nicheId, language: 'en', timezone: 'Europe/London', posting_plan: { posts_per_day: 2, shorts_per_week: 5 } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: c.id, nicheId, language: 'en', timezone: 'Europe/London', postingPlan: { posts_per_day: 2, shorts_per_week: 5 }, reviewMode: 'review_first' });
    });

    it('BA AC 4: a niche change on A writes one closed and one open period for A, and leaves B unchanged', async () => {
      const a = await channel();
      const b = await channel();
      const before = await snapshot(b.id);
      const next = await newNiche();
      expect((await patch(a.id, { niche_id: next })).statusCode).toBe(200);
      const periods = await listNichePeriods(rw, a.id);
      expect(periods.map((p) => [p.nicheId, p.toDate === null])).toEqual([
        [a.nicheId, false],
        [next, true],
      ]);
      expect(await snapshot(b.id)).toEqual(before);
    });

    it('BA AC 5: the last channel moved out of a niche leaves the niche listed with its past days', async () => {
      const c = await channel();
      expect((await patch(c.id, { niche_id: await newNiche() })).statusCode).toBe(200);
      expect((await rw.query(`select 1 from niches where id = $1`, [c.nicheId])).rowCount).toBe(1);
      expect((await rw.query(`select 1 from channel_niche_periods where niche_id = $1 and to_date is not null`, [c.nicheId])).rowCount).toBe(1);
    });

    it.each([
      ['an unknown niche id', () => ({ niche_id: randomUUID() }), 'unknown_niche'],
      ['a language like EN_us', () => ({ language: 'EN_us' }), 'invalid_request'],
      ['an unsupported language', () => ({ language: 'vi' }), 'invalid_request'],
      ['a negative posting plan', () => ({ posting_plan: { posts_per_day: -1, shorts_per_week: 3 } }), 'invalid_request'],
      ['posts_per_day = 4', () => ({ posting_plan: { posts_per_day: 4, shorts_per_week: 3 } }), 'invalid_request'],
      ['shorts_per_week = 8', () => ({ posting_plan: { posts_per_day: 1, shorts_per_week: 8 } }), 'invalid_request'],
      ['an unknown time zone', () => ({ timezone: 'Mars/Olympus' }), 'invalid_request'],
      ['an empty body', () => ({}), 'invalid_request'],
      ['review_mode, which only set_review_mode changes', () => ({ review_mode: 'auto_publish' }), 'invalid_request'],
      ['a valid field next to an invalid one', () => ({ posting_plan: { posts_per_day: 1, shorts_per_week: 1 }, language: 'EN_us' }), 'invalid_request'],
    ])('rejects %s with 422 and writes nothing', async (_, body, error) => {
      const c = await channel();
      const before = await snapshot(c.id);
      const res = await patch(c.id, body());
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error });
      expect(await snapshot(c.id)).toEqual(before);
    });

    it.each([randomUUID(), 'not-a-uuid'])('answers 404 for an unknown channel id %s', async (id) => {
      const res = await patch(id, { language: 'en' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: 'channel_not_found' });
    });
  });
});
