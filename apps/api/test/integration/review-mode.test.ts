import { randomUUID } from 'node:crypto';
import { createPool } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { asOwner, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#94: POST /channels/:id/review-mode (design #63 §5, §6 AC 4), on the app_rw login as in Compose.
describe('POST /channels/:id/review-mode (nuoikenh#94)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let app: ReturnType<typeof buildApp>;
  const OWNER = randomUUID();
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

  const channel = async (mode: 'review_first' | 'auto_publish') => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const { rows } = await db.pool.query<{ id: string }>(
      `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status, review_mode)
       values ($1, 'threads', $2, 'P', 'en', 'UTC', 'active', $3) returning id`,
      [niche, randomUUID(), mode],
    );
    return rows[0]!.id;
  };
  /** With the service token (nuoikenh#87); `actor: null` sends no X-Actor header. */
  const post = (id: string, payload: unknown, actor: string | null = OWNER) =>
    app.inject({
      method: 'POST',
      url: `/channels/${id}/review-mode`,
      payload: payload as object,
      headers: actor === null ? { authorization: `Bearer ${TEST_SERVICE_TOKEN}` } : asOwner(actor),
    });
  const changes = async (id: string) => (await db.pool.query(`select actor_kind, actor_id, reason from channel_mode_changes where channel_id = $1`, [id])).rows;

  it('switches the mode with the owner as actor and the trimmed reason', async () => {
    const id = await channel('auto_publish');
    const res = await post(id, { mode: 'review_first', reason: '  Holiday week  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ channel_id: id, mode: 'review_first', pulled_back: [], cancelled_jobs: 0 });
    expect(await changes(id)).toEqual([{ actor_kind: 'owner', actor_id: OWNER, reason: 'Holiday week' }]);
  });

  it('422 without a reason, with a blank one or an unknown mode; nothing is written', async () => {
    const id = await channel('auto_publish');
    for (const payload of [{ mode: 'review_first' }, { mode: 'review_first', reason: '   ' }, { mode: 'manual', reason: 'x' }, { mode: 'review_first', reason: 'x', extra: 1 }, null]) {
      const res = await post(id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(422);
      expect(res.json().error).toBe('invalid_request');
    }
    expect((await post(id, { mode: 'review_first' })).json().issues).toEqual([{ path: 'reason', message: expect.any(String) }]);
    expect(await changes(id)).toEqual([]);
  });

  it('409 mode_unchanged when the channel is already in that mode', async () => {
    const id = await channel('review_first');
    const res = await post(id, { mode: 'review_first', reason: 'again' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('mode_unchanged');
    expect(await changes(id)).toEqual([]);
  });

  it('404 for an unknown or malformed channel id', async () => {
    expect((await post(randomUUID(), { mode: 'review_first', reason: 'x' })).statusCode).toBe(404);
    expect((await post('not-a-uuid', { mode: 'review_first', reason: 'x' })).statusCode).toBe(404);
  });

  it('401 with an X-Actor but no token or a wrong one: the mode is unchanged, no mode change or audit row (PO condition, ADR-021)', async () => {
    const id = await channel('auto_publish');
    const auditRows = async () => (await db.pool.query(`select count(*)::int as n from audit_log where channel_id = $1`, [id])).rows[0].n;
    const before = await auditRows();
    for (const authorization of [undefined, 'Bearer wrong-token-of-sufficient-length-000000', `Bearer ${TEST_SERVICE_TOKEN.slice(0, -1)}`, `Basic ${TEST_SERVICE_TOKEN}`]) {
      const res = await app.inject({
        method: 'POST',
        url: `/channels/${id}/review-mode`,
        payload: { mode: 'review_first', reason: 'no token' },
        headers: { 'x-actor': OWNER, ...(authorization ? { authorization } : {}) },
      });
      expect(res.statusCode, String(authorization)).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
    expect((await db.pool.query(`select review_mode from channels where id = $1`, [id])).rows[0].review_mode).toBe('auto_publish');
    expect(await changes(id)).toEqual([]);
    expect(await auditRows()).toBe(before);
  });

  it('400 without X-Actor, or with one that is not a user id (the auth hook, nuoikenh#87)', async () => {
    const id = await channel('auto_publish');
    expect((await post(id, { mode: 'review_first', reason: 'x' }, null)).json()).toMatchObject({ error: 'actor_required' });
    expect((await post(id, { mode: 'review_first', reason: 'x' }, 'owner')).json()).toMatchObject({ error: 'invalid_actor' });
    expect(await changes(id)).toEqual([]);
  });
});
