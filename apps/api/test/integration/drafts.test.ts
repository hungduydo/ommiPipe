import { createHash, randomUUID } from 'node:crypto';
import { createPool } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { canonicalJson } from '@nuoikenh/domain';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { asOwner, OWNER_ID, TEST_SERVICE_TOKEN } from '../support.js';

// nuoikenh#104 (slice B of design #63): the review API, through the api on the app_rw login as in Compose,
// with the service token (ADR-021). Rows the app cannot make (channels in a given mode, first revisions)
// are set up on the owner pool; every action under test goes through HTTP.

type Mode = 'review_first' | 'auto_publish';
type Platform = 'facebook' | 'threads';

describe('review API (nuoikenh#104)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let app: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl, { max: 6 });
    app = buildApp({ checkDb: async () => ({ status: 'up', latencyMs: 0 }), serviceToken: TEST_SERVICE_TOKEN, db: rw });
  });
  afterAll(async () => {
    await app.close();
    await rw.end();
    await db.drop();
  });

  // ---------------------------------------------------------------------------------------------- fixtures
  let slot = Date.UTC(2027, 5, 1);
  const sha = (body: unknown) => createHash('sha256').update(canonicalJson(body), 'utf8').digest();

  const channel = async (mode: Mode, opts: { platform?: Platform; timezone?: string; niche?: string; ccv?: string } = {}) => {
    const niche = opts.niche ?? (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const id = (
      await db.pool.query<{ id: string }>(
        `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status, review_mode)
         values ($1, $2, $3, 'Page', 'en', $4, 'active', $5) returning id`,
        [niche, opts.platform ?? 'threads', randomUUID(), opts.timezone ?? 'Asia/Ho_Chi_Minh', mode],
      )
    ).rows[0]!.id;
    let ccv = opts.ccv;
    if (!ccv) {
      const core = (await db.pool.query<{ id: string }>(`insert into core_contents (niche_id, language, topic_id) values ($1, 'en', $2) returning id`, [niche, randomUUID()])).rows[0]!.id;
      ccv = (await db.pool.query<{ id: string }>(`insert into core_content_versions (core_content_id, version, brief, policy_version) values ($1, 1, '{"claims": []}', 'p1') returning id`, [core])).rows[0]!.id;
    }
    return { id, ccv, niche };
  };
  const makeSlot = async (channelId: string, at = new Date((slot += 3_600_000))) => {
    await db.pool.query(`insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, 'post', $2, ($2::timestamptz at time zone 'UTC')::date) on conflict do nothing`, [channelId, at]);
    return at;
  };
  const FIRST_BODY = { text: 'First draft of the post.', credits: ['Source: Example News'] };
  /** A draft with revision 1, walked through `path` as app_rw; the step into scheduled from review approves it. */
  const draft = async (c: { id: string; ccv: string }, path: string[], body: unknown = FIRST_BODY) => {
    const at = await makeSlot(c.id);
    const id = (
      await db.pool.query<{ id: string }>(
        `insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status) values ($1, $2, 'post', $3, 'drafting') returning id`,
        [c.id, c.ccv, at],
      )
    ).rows[0]!.id;
    await db.pool.query(`insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, 1, $3, $4, 'draft.adapt')`, [c.id, id, body, sha(body)]);
    let from = 'drafting';
    for (const status of path) {
      const approve = from === 'awaiting_review' && status === 'scheduled';
      await rw.query(`update channel_drafts set status = $2${approve ? ', approved_revision = current_revision' : ''} where id = $1`, [id, status]);
      from = status;
    }
    return id;
  };

  const post = (path: string, payload: unknown, headers: Record<string, string> = asOwner()) =>
    app.inject({ method: 'POST', url: path, payload: payload as object, headers });
  const approve = (id: string, payload: unknown) => post(`/drafts/${id}/approve`, payload);
  const revise = (id: string, payload: unknown) => post(`/drafts/${id}/revisions`, payload);
  const reject = (id: string, payload: unknown) => post(`/drafts/${id}/reject`, payload);
  const reschedule = (id: string, payload: unknown) => post(`/drafts/${id}/reschedule`, payload);

  const state = async (id: string) =>
    (
      await db.pool.query<{ status: string; current_revision: number; approved_revision: number | null; slot_at: Date }>(
        'select status, current_revision, approved_revision, slot_at from channel_drafts where id = $1',
        [id],
      )
    ).rows[0]!;
  const decisions = async (id: string) =>
    (await db.pool.query(`select revision, decision, decided_by, reason from review_decisions where draft_id = $1 order by decided_at, revision`, [id])).rows;
  const revisions = async (id: string) =>
    (await db.pool.query<{ revision: number; body: unknown; created_by: string; media_item_ids: string[] }>(`select revision, body, created_by, media_item_ids from draft_revisions where draft_id = $1 order by revision`, [id])).rows;
  /** The draft's transitions after its setup, as `from → to @revision` with the actor. */
  const transitions = async (id: string) =>
    (
      await db.pool.query<{ step: string; actor: string }>(
        `select (details->>'from') || ' → ' || (details->>'to') || ' @' || (details->>'revision') as step, actor
           from audit_log where action = 'draft.transition' and subject_id = $1 and actor = $2 order by occurred_at, id`,
        [id, OWNER_ID],
      )
    ).rows.map((r) => r.step);

  // ---------------------------------------------------------------------------------------------- reject
  describe('reject (BA AC 4)', () => {
    it('makes the draft rejected with the reason, and nothing brings it back', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review']);
      const res = await reject(id, { revision: 1, reason: '  Off-topic for this page  ' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ draft_id: id, status: 'rejected', revision: 1 });
      expect(await state(id)).toMatchObject({ status: 'rejected', approved_revision: null });
      expect(await decisions(id)).toEqual([{ revision: 1, decision: 'reject', decided_by: OWNER_ID, reason: 'Off-topic for this page' }]);
      expect(await transitions(id)).toEqual(['awaiting_review → rejected @1']);
      expect((await db.pool.query('select 1 from publish_attempts where draft_id = $1', [id])).rowCount).toBe(0);

      for (const res of [
        await approve(id, { revision: 1 }),
        await revise(id, { body: 'Try again', media_item_ids: [] }),
        await reschedule(id, { slot_at: '2030-01-01T09:00:00Z' }),
        await reject(id, { revision: 1, reason: 'again' }),
      ]) {
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ error: 'invalid_state', status: 'rejected' });
      }
      expect(await state(id)).toMatchObject({ status: 'rejected', current_revision: 1 });
      expect(await decisions(id)).toHaveLength(1);
    });

    it('a stale revision is refused with the current one', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review']);
      expect((await revise(id, { body: 'Second take', media_item_ids: [] })).statusCode).toBe(201);
      const res = await reject(id, { revision: 1, reason: 'no' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'stale_revision', current_revision: 2 });
      expect((await state(id)).status).toBe('awaiting_review');
    });
  });

  // ---------------------------------------------------------------------------------------------- edit + approve
  describe('edit and approve (BA AC 2)', () => {
    it('an edit makes revision 2 and clears the approval; revision 1 is stale; revision 2 schedules once', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review']);
      const edited = await revise(id, { body: '  A sharper first line.\nThen the rest.  ', media_item_ids: [] });
      expect(edited.statusCode).toBe(201);
      expect(edited.json()).toEqual({ draft_id: id, status: 'awaiting_review', revision: 2 });
      expect(await state(id)).toMatchObject({ status: 'awaiting_review', current_revision: 2, approved_revision: null });
      const [, second] = await revisions(id);
      // The text is replaced and trimmed; what draft.adapt put beside it (the credits) is kept.
      expect(second).toEqual({ revision: 2, body: { text: 'A sharper first line.\nThen the rest.', credits: ['Source: Example News'] }, created_by: `owner:${OWNER_ID}`, media_item_ids: [] });

      const stale = await approve(id, { revision: 1 });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ error: 'stale_revision', current_revision: 2 });

      const ok = await approve(id, { revision: 2 });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ draft_id: id, status: 'scheduled', approved_revision: 2, changed: true });
      expect(await state(id)).toMatchObject({ status: 'scheduled', current_revision: 2, approved_revision: 2 });

      const again = await approve(id, { revision: 2 });
      expect(again.statusCode).toBe(200);
      expect(again.json()).toEqual({ draft_id: id, status: 'scheduled', approved_revision: 2, changed: false });

      expect(await decisions(id)).toEqual([
        { revision: 2, decision: 'edit', decided_by: OWNER_ID, reason: null },
        { revision: 2, decision: 'approve', decided_by: OWNER_ID, reason: null },
      ]);
      // The edit is a step of the diagram too, so it has its audit row; the second approval wrote nothing.
      expect(await transitions(id)).toEqual(['awaiting_review → awaiting_review @2', 'awaiting_review → scheduled @2']);
    });

    it('an edit of an approved, scheduled draft on a review_first channel sends it back to review', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review', 'scheduled']);
      const res = await revise(id, { body: 'Changed after approval', media_item_ids: [] });
      expect(res.json()).toEqual({ draft_id: id, status: 'awaiting_review', revision: 2 });
      expect(await state(id)).toMatchObject({ status: 'awaiting_review', approved_revision: null });
      expect(await transitions(id)).toEqual(['scheduled → awaiting_review @2']);
    });

    it('on an auto_publish channel an edit keeps the draft scheduled, and approve marks it approved', async () => {
      const c = await channel('auto_publish');
      const id = await draft(c, ['scheduled']);
      expect((await revise(id, { body: 'Auto edit', media_item_ids: [] })).json()).toEqual({ draft_id: id, status: 'scheduled', revision: 2 });
      expect(await state(id)).toMatchObject({ status: 'scheduled', current_revision: 2, approved_revision: null });
      expect((await approve(id, { revision: 2 })).json()).toEqual({ draft_id: id, status: 'scheduled', approved_revision: 2, changed: true });
      expect((await approve(id, { revision: 2 })).json()).toMatchObject({ changed: false });
      expect(await decisions(id)).toHaveLength(2);
    });

    it('a missed draft can be edited and stays missed until it is rescheduled', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review', 'missed']);
      expect((await revise(id, { body: 'Fresh angle', media_item_ids: [] })).json()).toEqual({ draft_id: id, status: 'missed', revision: 2 });
      expect((await approve(id, { revision: 2 })).json()).toMatchObject({ error: 'invalid_state', status: 'missed' });
    });

    it('approve is refused on a failed, rejected, missed or held draft, and on one not yet in review', async () => {
      const c = await channel('review_first');
      for (const path of [['awaiting_review', 'rejected'], ['awaiting_review', 'missed'], ['held'], []]) {
        const id = await draft(c, path);
        const res = await approve(id, { revision: 1 });
        expect(res.statusCode, path.join('→')).toBe(409);
        expect(res.json().error).toBe('invalid_state');
      }
      const a = await channel('auto_publish');
      const failed = await draft(a, ['scheduled']);
      await db.pool.query(`update channel_drafts set status = 'dispatching' where id = $1`, [failed]);
      await db.pool.query(`update channel_drafts set status = 'failed' where id = $1`, [failed]);
      expect((await approve(failed, { revision: 1 })).json()).toMatchObject({ error: 'invalid_state', status: 'failed' });
    });

    it('BA AC 3: two concurrent approvals of one revision make one state change, one decision and one audit row', async () => {
      const c = await channel('review_first');
      for (let round = 0; round < 5; round += 1) {
        const id = await draft(c, ['awaiting_review']);
        const results = await Promise.all([approve(id, { revision: 1 }), approve(id, { revision: 1 }), approve(id, { revision: 1 })]);
        expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
        expect(results.filter((r) => r.json().changed === true)).toHaveLength(1);
        expect(await transitions(id)).toEqual(['awaiting_review → scheduled @1']);
        expect(await decisions(id)).toEqual([{ revision: 1, decision: 'approve', decided_by: OWNER_ID, reason: null }]);
      }
    });

    it('an approval and an edit at once: whichever locks first wins, and the draft is never scheduled at an unapproved revision', async () => {
      const c = await channel('review_first');
      for (let round = 0; round < 5; round += 1) {
        const id = await draft(c, ['awaiting_review']);
        const [approved, edited] = await Promise.all([approve(id, { revision: 1 }), revise(id, { body: `Edit ${round}`, media_item_ids: [] })]);
        expect(edited.statusCode).toBe(201);
        const s = await state(id);
        expect(s.current_revision).toBe(2);
        // Approve first: scheduled, then the edit sends it back. Edit first: the approval of 1 is stale.
        if (approved.statusCode === 200) expect(edited.json().status).toBe('awaiting_review');
        else expect(approved.json()).toMatchObject({ error: 'stale_revision', current_revision: 2 });
        expect(s).toMatchObject({ status: 'awaiting_review', approved_revision: null });
      }
    });

    it('an edit to the body another channel on the platform has for this content is refused (collision, #74)', async () => {
      const a = await channel('review_first', { platform: 'threads' });
      const b = await channel('review_first', { platform: 'threads', niche: a.niche, ccv: a.ccv });
      const theirs = { text: 'The same words', credits: ['Source: Example News'] };
      await draft(b, ['awaiting_review'], theirs);
      const id = await draft(a, ['awaiting_review']);
      const res = await revise(id, { body: 'The same words', media_item_ids: [] });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('body_collision');
      expect(await state(id)).toMatchObject({ current_revision: 1 });
      expect(await revisions(id)).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------------------------- invalid input
  describe('invalid input: 422 and nothing is written', () => {
    it('reject without a reason, revisions that are not positive integers, empty or too long bodies, media that is not valid', async () => {
      const c = await channel('review_first', { platform: 'threads' });
      const id = await draft(c, ['awaiting_review']);
      const cases: Array<[string, () => Promise<{ statusCode: number; json: () => { error: string; issues?: Array<{ path: string }> } }>, string]> = [
        ['reject without a reason', () => reject(id, { revision: 1 }), 'reason'],
        ['reject with a blank reason', () => reject(id, { revision: 1, reason: '   ' }), 'reason'],
        ['revision 0', () => approve(id, { revision: 0 }), 'revision'],
        ['revision -1', () => approve(id, { revision: -1 }), 'revision'],
        ['revision 1.5', () => approve(id, { revision: 1.5 }), 'revision'],
        ['revision "1"', () => approve(id, { revision: '1' }), 'revision'],
        ['reject revision 0', () => reject(id, { revision: 0, reason: 'x' }), 'revision'],
        ['an empty body', () => revise(id, { body: '  \n ', media_item_ids: [] }), 'body'],
        ['no body', () => revise(id, { media_item_ids: [] }), 'body'],
        ['501 characters on Threads', () => revise(id, { body: '😀'.repeat(501), media_item_ids: [] }), 'body'],
        ['a media item that is not valid', () => revise(id, { body: 'With a picture', media_item_ids: [randomUUID()] }), 'media_item_ids'],
        ['a media item twice', () => revise(id, { body: 'x', media_item_ids: [OWNER_ID, OWNER_ID] }), 'media_item_ids'],
        ['an unknown field', () => approve(id, { revision: 1, force: true }), ''],
        ['a slot that is not a time', () => reschedule(id, { slot_at: 'tomorrow' }), 'slot_at'],
      ];
      for (const [name, call, path] of cases) {
        const res = await call();
        expect(res.statusCode, name).toBe(422);
        expect(res.json().issues?.[0]?.path, name).toBe(path);
      }
      expect(await state(id)).toMatchObject({ status: 'awaiting_review', current_revision: 1, approved_revision: null });
      expect(await revisions(id)).toHaveLength(1);
      expect(await decisions(id)).toEqual([]);
      expect(await transitions(id)).toEqual([]);
    });

    it('the length limit counts code points: 500 emoji fit on Threads; Facebook allows 63,206 characters', async () => {
      const t = await draft(await channel('review_first', { platform: 'threads' }), ['awaiting_review']);
      expect((await revise(t, { body: '😀'.repeat(500), media_item_ids: [] })).statusCode).toBe(201);
      const f = await draft(await channel('review_first', { platform: 'facebook' }), ['awaiting_review']);
      expect((await revise(f, { body: 'a'.repeat(63_207), media_item_ids: [] })).json()).toMatchObject({ error: 'body_too_long' });
      expect((await revise(f, { body: 'a'.repeat(63_206), media_item_ids: [] })).statusCode).toBe(201);
    });
  });

  // ---------------------------------------------------------------------------------------------- reschedule
  describe('reschedule (BA AC 1, TL on #104)', () => {
    it('moves a missed draft to a free future slot and back into review, with the slot in the channel’s local day', async () => {
      const c = await channel('review_first', { timezone: 'Asia/Ho_Chi_Minh' });
      const id = await draft(c, ['awaiting_review', 'missed']);
      const before = await state(id);
      const res = await reschedule(id, { slot_at: '2031-03-01T20:30:00+00:00' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ draft_id: id, status: 'awaiting_review', revision: 1, slot_at: '2031-03-01T20:30:00.000Z' });
      expect(await state(id)).toMatchObject({ status: 'awaiting_review', slot_at: new Date('2031-03-01T20:30:00Z') });
      // 20:30 UTC is 03:30 the next day in Ho Chi Minh City.
      const slots = await db.pool.query(`select to_char(local_day, 'YYYY-MM-DD') as local_day from schedule_slots where channel_id = $1 and slot_at = $2`, [c.id, new Date('2031-03-01T20:30:00Z')]);
      expect(slots.rows).toEqual([{ local_day: '2031-03-02' }]);
      const audit = await db.pool.query(`select details from audit_log where action = 'draft.transition' and subject_id = $1 and details->>'from' = 'missed'`, [id]);
      expect(audit.rows).toEqual([
        { details: { from: 'missed', to: 'awaiting_review', revision: 1, slot_from: expect.any(String), slot_to: '2031-03-01T20:30:00+00:00' } },
      ]);
      expect(new Date(audit.rows[0].details.slot_from)).toEqual(before.slot_at);
    });

    it('reuses an empty slot schedule.plan already made', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review', 'missed']);
      const free = await makeSlot(c.id);
      const count = async () => (await db.pool.query<{ n: number }>('select count(*)::int as n from schedule_slots where channel_id = $1', [c.id])).rows[0]!.n;
      const n = await count();
      expect((await reschedule(id, { slot_at: free.toISOString() })).statusCode).toBe(200);
      expect(await count()).toBe(n);
    });

    it('409 for a slot that has passed or that another draft holds, and for a draft that is not missed', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review', 'missed']);
      const past = await reschedule(id, { slot_at: '2020-01-01T09:00:00Z' });
      expect(past.statusCode).toBe(409);
      expect(past.json().error).toBe('slot_in_past');

      const other = await draft(c, ['awaiting_review']);
      const taken = await reschedule(id, { slot_at: (await state(other)).slot_at.toISOString() });
      expect(taken.statusCode).toBe(409);
      expect(taken.json().error).toBe('slot_taken');
      expect((await state(id)).status).toBe('missed');

      for (const path of [['awaiting_review'], ['awaiting_review', 'scheduled'], ['awaiting_review', 'rejected']]) {
        const d = await draft(c, path);
        const res = await reschedule(d, { slot_at: '2032-01-01T09:00:00Z' });
        expect(res.statusCode, path.join('→')).toBe(409);
        expect(res.json().error).toBe('invalid_state');
      }
      expect((await db.pool.query(`select 1 from schedule_slots where channel_id = $1 and slot_at = '2032-01-01T09:00:00Z'`, [c.id])).rowCount).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------------------------- 401 / 404
  describe('auth and unknown drafts', () => {
    it('401 without a token or with a wrong one, and nothing changes (ADR-021)', async () => {
      const c = await channel('review_first');
      const id = await draft(c, ['awaiting_review']);
      const refused: Array<Record<string, string>> = [{ 'x-actor': OWNER_ID }, { 'x-actor': OWNER_ID, authorization: 'Bearer wrong-token-of-sufficient-length-000000' }];
      for (const headers of refused) {
        for (const [path, payload] of [
          [`/drafts/${id}/approve`, { revision: 1 }],
          [`/drafts/${id}/revisions`, { body: 'x', media_item_ids: [] }],
          [`/drafts/${id}/reject`, { revision: 1, reason: 'x' }],
          [`/drafts/${id}/reschedule`, { slot_at: '2032-01-01T09:00:00Z' }],
        ] as const) {
          const res = await post(path, payload, headers);
          expect(res.statusCode, path).toBe(401);
          expect(res.json()).toEqual({ error: 'unauthorized' });
        }
      }
      expect(await state(id)).toMatchObject({ status: 'awaiting_review', current_revision: 1 });
      expect(await decisions(id)).toEqual([]);
    });

    it('404 for an unknown or malformed draft id', async () => {
      for (const id of [randomUUID(), 'not-a-uuid']) {
        for (const res of [
          await approve(id, { revision: 1 }),
          await revise(id, { body: 'x', media_item_ids: [] }),
          await reject(id, { revision: 1, reason: 'x' }),
          await reschedule(id, { slot_at: '2032-01-01T09:00:00Z' }),
        ]) {
          expect(res.statusCode).toBe(404);
          expect(res.json().error).toBe('draft_not_found');
        }
      }
    });
  });
});
