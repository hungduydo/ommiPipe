import { createHash, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool, dispatchSingletonKey, PGBOSS_SCHEMA, PUBLISH_DISPATCH_QUEUE, reviseDraft } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#104: the database side of the review API. The slot rule of channel_drafts_guard (TL: the
// slot_at grant can only serve a reschedule), the reject reason on review_decisions, and an edit
// cancelling the old revision's dispatch job. Updates run as app_rw, the api's login.
const CHECK = '23514';
const SLOT = { code: CHECK, constraint: 'channel_drafts_slot_change' };
const OWNER = randomUUID();

describe('review API, database side (nuoikenh#104)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createPool>;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    app = createPool(db.runtimeUrl, { max: 4 });
  });
  afterAll(async () => {
    await app.end();
    await db.drop();
  });

  let slot = Date.UTC(2028, 0, 1);
  const channel = async (mode: 'review_first' | 'auto_publish' = 'review_first') => {
    const niche = (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
    const id = (
      await db.pool.query<{ id: string }>(
        `insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status, review_mode)
         values ($1, 'facebook', $2, 'Page', 'en', 'UTC', 'active', $3) returning id`,
        [niche, randomUUID(), mode],
      )
    ).rows[0]!.id;
    const core = (await db.pool.query<{ id: string }>(`insert into core_contents (niche_id, language, topic_id) values ($1, 'en', $2) returning id`, [niche, randomUUID()])).rows[0]!.id;
    const ccv = (await db.pool.query<{ id: string }>(`insert into core_content_versions (core_content_id, version, brief, policy_version) values ($1, 1, '{"claims": []}', 'p1') returning id`, [core])).rows[0]!.id;
    return { id, ccv };
  };
  const newSlot = async (channelId: string, at = new Date((slot += 3_600_000))) => {
    await db.pool.query(`insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, 'post', $2, ($2::timestamptz at time zone 'UTC')::date) on conflict do nothing`, [channelId, at]);
    return at;
  };
  const draft = async (c: { id: string; ccv: string }, path: string[]) => {
    const at = await newSlot(c.id);
    const id = (
      await db.pool.query<{ id: string }>(
        `insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status) values ($1, $2, 'post', $3, 'drafting') returning id`,
        [c.id, c.ccv, at],
      )
    ).rows[0]!.id;
    await db.pool.query(`insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, 1, '{"text": "b"}', $3, 'system')`, [
      c.id,
      id,
      createHash('sha256').update(randomUUID()).digest(),
    ]);
    let from = 'drafting';
    for (const status of path) {
      await app.query(`update channel_drafts set status = $2${from === 'awaiting_review' && status === 'scheduled' ? ', approved_revision = 1' : ''} where id = $1`, [id, status]);
      from = status;
    }
    return { id, at };
  };
  const statusOf = async (id: string) => (await db.pool.query<{ status: string; slot_at: Date }>('select status, slot_at from channel_drafts where id = $1', [id])).rows[0]!;

  describe('the slot rule (TL on #104)', () => {
    it('app_rw cannot move the slot of a scheduled, awaiting or approved draft', async () => {
      const c = await channel();
      for (const path of [['awaiting_review'], ['awaiting_review', 'scheduled']]) {
        const d = await draft(c, path);
        const to = await newSlot(c.id);
        await expect(app.query('update channel_drafts set slot_at = $2 where id = $1', [d.id, to])).rejects.toMatchObject(SLOT);
        expect((await statusOf(d.id)).slot_at).toEqual(d.at);
      }
      const a = await channel('auto_publish');
      const scheduled = await draft(a, ['scheduled']);
      await expect(app.query('update channel_drafts set slot_at = $2 where id = $1', [scheduled.id, await newSlot(a.id)])).rejects.toMatchObject(SLOT);
    });

    it('a missed draft moves only together with missed → awaiting_review, and only to a future slot', async () => {
      const c = await channel();
      const d = await draft(c, ['awaiting_review', 'missed']);
      const future = await newSlot(c.id);
      // The slot alone, or a past slot, is refused.
      await expect(app.query('update channel_drafts set slot_at = $2 where id = $1', [d.id, future])).rejects.toMatchObject(SLOT);
      const past = await newSlot(c.id, new Date('2021-06-01T08:00:00Z'));
      await expect(app.query(`update channel_drafts set slot_at = $2, status = 'awaiting_review' where id = $1`, [d.id, past])).rejects.toMatchObject(SLOT);
      expect(await statusOf(d.id)).toEqual({ status: 'missed', slot_at: d.at });
      await app.query(`update channel_drafts set slot_at = $2, status = 'awaiting_review' where id = $1`, [d.id, future]);
      expect(await statusOf(d.id)).toEqual({ status: 'awaiting_review', slot_at: future });
    });

    it('the owner login is held to the same rule', async () => {
      const c = await channel();
      const d = await draft(c, ['awaiting_review']);
      await expect(db.pool.query('update channel_drafts set slot_at = $2 where id = $1', [d.id, await newSlot(c.id)])).rejects.toMatchObject(SLOT);
    });
  });

  describe('review_decisions.reason', () => {
    it('a reject needs a reason that is not blank; approve and edit have none', async () => {
      const c = await channel();
      const d = await draft(c, ['awaiting_review']);
      const insert = (decision: string, reason: string | null) =>
        app.query(`insert into review_decisions (channel_id, draft_id, revision, decision, decided_by, reason) values ($1, $2, 1, $3, $4, $5)`, [c.id, d.id, decision, OWNER, reason]);
      const REASON = { code: CHECK, constraint: 'review_decisions_reject_reason' };
      await expect(insert('reject', null)).rejects.toMatchObject(REASON);
      await expect(insert('reject', ' \n ')).rejects.toMatchObject(REASON);
      await expect(insert('approve', 'because')).rejects.toMatchObject(REASON);
      await expect(insert('edit', 'because')).rejects.toMatchObject(REASON);
      await insert('reject', 'Off-topic');
      await insert('approve', null);
      await insert('edit', null);
    });
  });

  describe('an edit and the dispatch queue', () => {
    let boss: PgBoss;
    beforeAll(async () => {
      boss = new PgBoss({ connectionString: db.runtimeUrl, schema: PGBOSS_SCHEMA, createSchema: false, max: 2, supervise: false, schedule: false });
      boss.on('error', () => undefined);
      await boss.start();
      await boss.createQueue(PUBLISH_DISPATCH_QUEUE, { policy: 'singleton' });
    });
    afterAll(async () => {
      await boss.stop({ graceful: false, timeout: 1_000 });
    });

    it('cancels the pending dispatch job of the old revision, and only that draft’s', async () => {
      const c = await channel('auto_publish');
      const edited = await draft(c, ['scheduled']);
      const untouched = await draft(c, ['scheduled']);
      const send = async (draftId: string) =>
        (await boss.send(PUBLISH_DISPATCH_QUEUE, { draftId, revision: 1 }, { singletonKey: dispatchSingletonKey(draftId, 1), startAfter: new Date(Date.now() + 3_600_000) }))!;
      const [job, other] = [await send(edited.id), await send(untouched.id)];
      const result = await reviseDraft(app, { draftId: edited.id, text: 'New words', mediaItemIds: [], actor: { kind: 'owner', id: OWNER } });
      expect(result).toEqual({ draftId: edited.id, status: 'scheduled', revision: 2 });
      expect((await boss.getJobById(PUBLISH_DISPATCH_QUEUE, job))?.state).toBe('cancelled');
      expect((await boss.getJobById(PUBLISH_DISPATCH_QUEUE, other))?.state).toBe('created');
    });
  });
});
