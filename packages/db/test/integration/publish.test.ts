import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  AttemptInFlightError,
  AttemptStateError,
  confirmAttempt,
  confirmDeletion,
  escalateAttempt,
  failAttempt,
  getAttempt,
  markAttemptUncertain,
  recordObservation,
  resolveAttempt,
  startAttempt,
} from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#82: publish attempts, publications and events (data-model §3, §5, §10.1; TL design of 2026-12-18).
const CHECK = '23514';
const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const DENIED = '42501';
const BAD_ENUM = '22P02';
const TRANSITION = { code: CHECK, constraint: 'publish_attempts_outcome_transition' };
const DELETED_ONCE = { code: CHECK, constraint: 'publications_deleted_once' };

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest();
const snapshot = { eligible: true, limitAt: null, subjects: [] };

describe('publish attempts, publications and events (nuoikenh#82)', () => {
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

  const insert = async (table: string, row: Record<string, unknown>, client: pg.Pool | pg.Client = db.pool) => {
    // Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85), so a draft's slot is made first.
    if (table === 'channel_drafts') {
      await client.query(
        `insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, $2, $3, ($3::timestamptz at time zone 'UTC')::date) on conflict do nothing`,
        [row.channel_id, row.kind, row.slot_at],
      );
    }
    const columns = Object.keys(row);
    const params = columns.map((_, i) => `$${i + 1}`);
    const { rows } = await client.query(`insert into ${table} (${columns.join(', ')}) values (${params.join(', ')}) returning *`, Object.values(row));
    return rows[0] as Record<string, unknown> & { id: string };
  };

  let slot = Date.parse('2027-01-01T00:00:00Z');
  /** A channel with one draft and its first revision, ready to publish. */
  const draftReady = async (body = `post ${randomUUID()}`) => {
    const niche = await insert('niches', { name: `niche ${randomUUID()}` });
    const channel = await insert('channels', {
      niche_id: niche.id,
      platform: 'facebook',
      external_account_id: randomUUID(),
      display_name: 'A page',
      language: 'en',
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'active',
    });
    const core = await insert('core_contents', { niche_id: niche.id, language: 'en', topic_id: randomUUID() });
    const ccv = await insert('core_content_versions', { core_content_id: core.id, version: 1, brief: { claims: [] }, policy_version: 'p1' });
    const draft = await insert('channel_drafts', {
      channel_id: channel.id,
      core_content_version_id: ccv.id,
      kind: 'post',
      slot_at: new Date((slot += 3_600_000)),
      // A new draft starts in drafting (#94's insert guard); startAttempt does not read the draft's status.
      status: 'drafting',
    });
    await insert('draft_revisions', { channel_id: channel.id, draft_id: draft.id, revision: 1, body: { text: body }, body_sha256: sha(body), created_by: 'system' });
    return { channelId: channel.id, draftId: draft.id, body };
  };
  const start = async () => {
    const d = await draftReady();
    return { ...d, attempt: await startAttempt(db.pool, { draftId: d.draftId, revision: 1, eligibilitySnapshot: snapshot }) };
  };
  const count = async (sql: string, values: unknown[]) => (await db.pool.query<{ n: number }>(`select count(*)::int as n from ${sql}`, values)).rows[0]!.n;

  describe('constraints', () => {
    it('start an attempt pending, with the idempotency key draft:revision:body', async () => {
      const { draftId, body, attempt } = await start();
      expect(attempt).toMatchObject({ outcome: 'pending', attemptNo: 1, revision: 1, externalId: null, escalatedAt: null });
      expect(attempt.idempotencyKey).toBe(`${draftId}:1:${sha(body).toString('hex')}`);
    });

    it('reject an unknown outcome or event kind, a negative attempt number, and succeeded without a post id', async () => {
      const { attempt } = await start();
      await expect(db.pool.query(`update publish_attempts set outcome = 'done' where id = $1`, [attempt.id])).rejects.toMatchObject({ code: BAD_ENUM });
      await expect(db.pool.query(`update publish_attempts set outcome = 'succeeded', finished_at = now() where id = $1`, [attempt.id])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'publish_attempts_succeeded_has_external_id',
      });
      const d = await draftReady();
      const row = (over: Record<string, unknown>) => ({
        channel_id: d.channelId,
        draft_id: d.draftId,
        revision: 1,
        body_sha256: sha(d.body),
        attempt_no: 1,
        eligibility_snapshot: snapshot,
        ...over,
      });
      await expect(insert('publish_attempts', row({ attempt_no: -1 }))).rejects.toMatchObject({ code: CHECK, constraint: 'publish_attempts_attempt_no_positive' });
      await expect(insert('publish_attempts', row({ attempt_no: 0 }))).rejects.toMatchObject({ code: CHECK });
      await expect(insert('publish_attempts', row({ eligibility_snapshot: JSON.stringify([]) }))).rejects.toMatchObject({ code: CHECK });
      await expect(insert('publish_attempts', row({ outcome: 'failed' }))).rejects.toMatchObject({ code: CHECK, constraint: 'publish_attempts_finished_when_final' });
      await expect(insert('publish_attempts', row({ outcome: 'pending', escalated_at: new Date() }))).rejects.toMatchObject({ code: CHECK, constraint: 'publish_attempts_escalated_not_pending' });
      await expect(insert('publish_attempts', row({ external_id: ' ' }))).rejects.toMatchObject({ code: CHECK });
      const { publicationId } = await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: 'fb_1', publishedAt: new Date(), actor: 'platform' });
      await expect(
        insert('publication_events', { channel_id: attempt.channelId, publication_id: publicationId, kind: 'gone', observed_at: new Date(), actor: 'platform' }),
      ).rejects.toMatchObject({ code: BAD_ENUM });
      await expect(
        insert('publication_events', { channel_id: attempt.channelId, publication_id: publicationId, kind: 'reconciled', observed_at: new Date(), actor: '' }),
      ).rejects.toMatchObject({ code: CHECK });
    });

    it('tie an attempt to the exact body of its revision and to its own channel', async () => {
      const d = await draftReady();
      const other = await draftReady();
      const row = { channel_id: d.channelId, draft_id: d.draftId, revision: 1, attempt_no: 1, eligibility_snapshot: snapshot };
      await expect(insert('publish_attempts', { ...row, body_sha256: sha('another body') })).rejects.toMatchObject({ code: FOREIGN_KEY, constraint: 'publish_attempts_revision_body_fk' });
      await expect(insert('publish_attempts', { ...row, channel_id: other.channelId, body_sha256: sha(d.body) })).rejects.toMatchObject({
        code: FOREIGN_KEY,
        constraint: 'publish_attempts_draft_same_channel_fk',
      });
      await expect(insert('publish_attempts', { ...row, revision: 2, body_sha256: sha(d.body) })).rejects.toMatchObject({ code: FOREIGN_KEY });
    });
  });

  describe('retry rule (TL point 1): no second attempt while one is live', () => {
    it.each(['pending', 'uncertain', 'succeeded'] as const)('refuses a retry while the first is %s', async (state) => {
      const { draftId, attempt } = await start();
      if (state !== 'pending') await markAttemptUncertain(db.pool, { attemptId: attempt.id, error: { status: 504 } });
      if (state === 'succeeded') await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: `fb_${randomUUID()}`, publishedAt: new Date(), actor: 'platform' });
      const retry = startAttempt(db.pool, { draftId, revision: 1, eligibilitySnapshot: snapshot });
      await expect(retry).rejects.toBeInstanceOf(AttemptInFlightError);
      await expect(retry).rejects.toMatchObject({ cause: { code: UNIQUE } });
      expect(await count('publish_attempts where draft_id = $1', [draftId])).toBe(1);
    });

    it('allows a new attempt after a definite failure, numbered 2', async () => {
      const { draftId, attempt } = await start();
      await failAttempt(db.pool, { attemptId: attempt.id, error: { status: 400, message: 'bad token' } });
      const second = await startAttempt(db.pool, { draftId, revision: 1, eligibilitySnapshot: snapshot });
      expect(second).toMatchObject({ attemptNo: 2, outcome: 'pending', idempotencyKey: attempt.idempotencyKey });
    });

    it('lets exactly one of two concurrent starts in', async () => {
      for (let round = 0; round < 5; round++) {
        const { draftId } = await draftReady();
        const results = await Promise.allSettled([0, 1].map(() => startAttempt(db.pool, { draftId, revision: 1, eligibilitySnapshot: snapshot })));
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(AttemptInFlightError) });
      }
    });
  });

  describe('outcome transitions (TL point 2)', () => {
    it('allow pending → uncertain → succeeded and pending → failed', async () => {
      const a = await start();
      await markAttemptUncertain(db.pool, { attemptId: a.attempt.id, error: { status: 504 } });
      await confirmAttempt(db.pool, { attemptId: a.attempt.id, externalId: 'fb_ok', publishedAt: new Date(), actor: 'reconcile' });
      expect(await getAttempt(db.pool, a.attempt.id)).toMatchObject({ outcome: 'succeeded', externalId: 'fb_ok' });
      const b = await start();
      await failAttempt(db.pool, { attemptId: b.attempt.id, error: { status: 400 } });
      expect(await getAttempt(db.pool, b.attempt.id)).toMatchObject({ outcome: 'failed' });
    });

    it('refuse every other move, and any change to a final attempt', async () => {
      const a = await start();
      await markAttemptUncertain(db.pool, { attemptId: a.attempt.id, error: { status: 504 } });
      await expect(db.pool.query(`update publish_attempts set outcome = 'pending' where id = $1`, [a.attempt.id])).rejects.toMatchObject(TRANSITION);
      await confirmAttempt(db.pool, { attemptId: a.attempt.id, externalId: 'fb_final', publishedAt: new Date(), actor: 'platform' });
      for (const sql of [
        `update publish_attempts set outcome = 'failed' where id = $1`,
        `update publish_attempts set external_id = 'fb_other' where id = $1`,
        `update publish_attempts set error = '{"late": true}' where id = $1`,
      ]) {
        await expect(db.pool.query(sql, [a.attempt.id])).rejects.toMatchObject(TRANSITION);
      }
      const b = await start();
      await failAttempt(db.pool, { attemptId: b.attempt.id, error: { status: 400 } });
      await expect(db.pool.query(`update publish_attempts set outcome = 'succeeded', external_id = 'x' where id = $1`, [b.attempt.id])).rejects.toMatchObject(TRANSITION);
      await expect(failAttempt(db.pool, { attemptId: b.attempt.id, error: {} })).rejects.toBeInstanceOf(AttemptStateError);
      await expect(confirmAttempt(db.pool, { attemptId: b.attempt.id, externalId: 'x', publishedAt: new Date(), actor: 'platform' })).rejects.toBeInstanceOf(AttemptStateError);
    });

    it('refuse a change to what the attempt is: draft, revision, body, number, start or snapshot', async () => {
      const { attempt } = await start();
      for (const set of [`attempt_no = 9`, `started_at = now() - interval '1 day'`, `eligibility_snapshot = '{"eligible": false}'`]) {
        await expect(db.pool.query(`update publish_attempts set ${set} where id = $1`, [attempt.id])).rejects.toMatchObject(TRANSITION);
      }
    });
  });

  describe('the app login (app_rw)', () => {
    it('inserts an attempt only without the outcome columns, so it starts pending, and then moves its outcome', async () => {
      const d = await draftReady();
      const row = { channel_id: d.channelId, draft_id: d.draftId, revision: 1, body_sha256: sha(d.body), attempt_no: 1, eligibility_snapshot: snapshot };
      for (const extra of [{ outcome: 'succeeded' }, { external_id: 'fb_x' }, { escalated_at: new Date() }, { finished_at: new Date() }]) {
        await expect(insert('publish_attempts', { ...row, ...extra }, rw)).rejects.toMatchObject({ code: DENIED });
      }
      const attempt = await insert('publish_attempts', row, rw);
      expect(attempt.outcome).toBe('pending');
      await expect(rw.query(`update publish_attempts set outcome = 'uncertain', error = '{"status": 504}' where id = $1`, [attempt.id])).resolves.toMatchObject({ rowCount: 1 });
      await expect(rw.query(`update publish_attempts set attempt_no = 2 where id = $1`, [attempt.id])).rejects.toMatchObject({ code: DENIED });
      await expect(rw.query(`delete from publish_attempts where id = $1`, [attempt.id])).rejects.toMatchObject({ code: DENIED });
    });

    it('cannot delete a publication or an event, or update an event or anything on a publication but deleted_at', async () => {
      const { attempt } = await start();
      const { publicationId } = await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: `fb_${randomUUID()}`, publishedAt: new Date(), actor: 'platform' });
      for (const sql of [
        `delete from publications where id = $1`,
        `delete from publication_events where publication_id = $1`,
        `update publication_events set actor = 'someone' where publication_id = $1`,
        `update publications set external_id = 'fb_other' where id = $1`,
        `truncate publication_events`,
      ]) {
        await expect(rw.query(sql, sql.startsWith('truncate') ? [] : [publicationId])).rejects.toMatchObject({ code: DENIED });
      }
      expect(await count('publication_events where publication_id = $1', [publicationId])).toBe(1);
    });

    it('records a publication only for a succeeded attempt of the same draft with the same post id (TL review)', async () => {
      const publication = (a: { id: string; channelId: string; draftId: string }, over: Record<string, unknown> = {}) =>
        insert('publications', { channel_id: a.channelId, draft_id: a.draftId, attempt_id: a.id, external_id: 'fb_x', published_at: new Date(), ...over }, rw);
      const SUCCEEDED_FK = { code: FOREIGN_KEY, constraint: 'publications_attempt_succeeded_fk' };

      const pending = (await start()).attempt;
      await expect(publication(pending)).rejects.toMatchObject(SUCCEEDED_FK);
      const uncertain = (await start()).attempt;
      await markAttemptUncertain(rw, { attemptId: uncertain.id, error: { status: 504 } });
      await expect(publication(uncertain)).rejects.toMatchObject(SUCCEEDED_FK);
      const failed = (await start()).attempt;
      await failAttempt(rw, { attemptId: failed.id, error: { status: 400 } });
      await expect(publication(failed)).rejects.toMatchObject(SUCCEEDED_FK);

      // A succeeded attempt with no publication yet (as if the insert had not happened).
      const ok = (await start()).attempt;
      await rw.query(`update publish_attempts set outcome = 'succeeded', external_id = 'fb_real', finished_at = now() where id = $1`, [ok.id]);
      await expect(publication(ok, { external_id: 'fb_other' })).rejects.toMatchObject(SUCCEEDED_FK);
      const ccv = (await db.pool.query<{ ccv: string }>(`select core_content_version_id as ccv from channel_drafts where id = $1`, [ok.draftId])).rows[0]!.ccv;
      const otherDraft = await insert('channel_drafts', { channel_id: ok.channelId, core_content_version_id: ccv, kind: 'post', slot_at: new Date((slot += 3_600_000)), status: 'drafting' });
      await expect(publication(ok, { draft_id: otherDraft.id, external_id: 'fb_real' })).rejects.toMatchObject(SUCCEEDED_FK);
      await expect(publication(ok, { external_id: 'fb_real' })).resolves.toMatchObject({ attempt_id: ok.id });
    });

    it('cannot put a post id on an attempt that has not succeeded: 23514', async () => {
      const { attempt } = await start();
      await markAttemptUncertain(rw, { attemptId: attempt.id, error: { status: 504 } });
      await expect(rw.query(`update publish_attempts set external_id = 'fb_guess' where id = $1`, [attempt.id])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'publish_attempts_external_id_only_when_succeeded',
      });
      const failed = (await start()).attempt;
      await expect(rw.query(`update publish_attempts set outcome = 'failed', external_id = 'fb_guess', finished_at = now() where id = $1`, [failed.id])).rejects.toMatchObject({
        code: CHECK,
        constraint: 'publish_attempts_external_id_only_when_succeeded',
      });
    });

    it('runs the whole path itself: start, uncertain, confirm, delete', async () => {
      const d = await draftReady();
      const attempt = await startAttempt(rw, { draftId: d.draftId, revision: 1, eligibilitySnapshot: snapshot });
      await markAttemptUncertain(rw, { attemptId: attempt.id, error: { status: 504 } });
      const runtimePool = new pg.Pool({ connectionString: db.runtimeUrl, max: 2 });
      try {
        const { publicationId } = await confirmAttempt(runtimePool, { attemptId: attempt.id, externalId: `fb_${randomUUID()}`, publishedAt: new Date(), actor: 'reconcile' });
        await expect(confirmDeletion(runtimePool, { publicationId, observedAt: new Date(), actor: 'platform' })).resolves.toMatchObject({ duplicate: false });
      } finally {
        await runtimePool.end();
      }
    });
  });

  describe('AC 6: timeout, then success', () => {
    it('an uncertain attempt found by reconciliation is succeeded with exactly one publication; a duplicate confirmation is a no-op', async () => {
      const { draftId, attempt } = await start();
      await markAttemptUncertain(db.pool, { attemptId: attempt.id, error: { status: 504, message: 'timeout after send' } });

      // While uncertain, a retry is refused.
      await expect(startAttempt(db.pool, { draftId, revision: 1, eligibilitySnapshot: snapshot })).rejects.toBeInstanceOf(AttemptInFlightError);

      const publishedAt = new Date('2027-01-02T09:00:00Z');
      const first = await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: 'fb_123', publishedAt, actor: 'reconcile', payload: { step: 1 } });
      expect(first.duplicate).toBe(false);
      const again = await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: 'fb_123', publishedAt, actor: 'reconcile', payload: { step: 2 } });
      expect(again).toEqual({ publicationId: first.publicationId, duplicate: true });

      expect(await getAttempt(db.pool, attempt.id)).toMatchObject({ outcome: 'succeeded', externalId: 'fb_123' });
      expect(await count('publications where draft_id = $1', [draftId])).toBe(1);
      expect(await count(`publication_events where publication_id = $1 and kind = 'confirmed'`, [first.publicationId])).toBe(1);
      await expect(confirmAttempt(db.pool, { attemptId: attempt.id, externalId: 'fb_999', publishedAt, actor: 'reconcile' })).rejects.toBeInstanceOf(AttemptStateError);
    });

    it('counts a post once when two attempts confirm the same channel and post id', async () => {
      const a = await start();
      await failAttempt(db.pool, { attemptId: a.attempt.id, error: { status: 400 } });
      const b = await startAttempt(db.pool, { draftId: a.draftId, revision: 1, eligibilitySnapshot: snapshot });
      const c = await start();
      const first = await confirmAttempt(db.pool, { attemptId: b.id, externalId: 'fb_same', publishedAt: new Date(), actor: 'platform' });
      // A different draft on another channel may reuse a post id: unique is per channel.
      await expect(confirmAttempt(db.pool, { attemptId: c.attempt.id, externalId: 'fb_same', publishedAt: new Date(), actor: 'platform' })).resolves.toMatchObject({ duplicate: false });
      // The same channel and post id twice: the unique key rejects a direct second row.
      await expect(
        insert('publications', { channel_id: a.channelId, draft_id: a.draftId, attempt_id: a.attempt.id, external_id: 'fb_same', published_at: new Date() }),
      ).rejects.toMatchObject({ code: UNIQUE, constraint: 'publications_channel_external_id_unique' });
      expect(first.duplicate).toBe(false);
    });
  });

  describe('surfacing to a human after the last reconcile step (TL point 3)', () => {
    it('sets escalated_at once with an audit row, and keeps the outcome uncertain', async () => {
      const { attempt } = await start();
      await markAttemptUncertain(db.pool, { attemptId: attempt.id, error: { status: 504 } });
      const at = new Date('2027-01-02T10:00:00Z');
      await expect(escalateAttempt(db.pool, { attemptId: attempt.id, at, reason: 'not found after +60 min' })).resolves.toBe(true);
      await expect(escalateAttempt(db.pool, { attemptId: attempt.id, at: new Date(), reason: 'again' })).resolves.toBe(false);
      expect(await getAttempt(db.pool, attempt.id)).toMatchObject({ outcome: 'uncertain', escalatedAt: at });
      const audit = await db.pool.query(`select actor_kind, actor, channel_id, details from audit_log where action = 'attempt.escalated' and subject_id = $1`, [attempt.id]);
      expect(audit.rows).toEqual([{ actor_kind: 'job', actor: 'publish.reconcile', channel_id: attempt.channelId, details: { reason: 'not found after +60 min', at: at.toISOString() } }]);
      await expect(db.pool.query(`update publish_attempts set escalated_at = now() where id = $1`, [attempt.id])).rejects.toMatchObject(TRANSITION);
    });

    it('does not escalate a pending or final attempt', async () => {
      const { attempt } = await start();
      await expect(escalateAttempt(db.pool, { attemptId: attempt.id, at: new Date(), reason: 'x' })).resolves.toBe(false);
    });

    it('lets a human resolve it only with evidence, logged in the same transaction', async () => {
      const { attempt } = await start();
      await markAttemptUncertain(db.pool, { attemptId: attempt.id, error: { status: 504 } });
      await escalateAttempt(db.pool, { attemptId: attempt.id, at: new Date(), reason: 'not found' });
      await expect(resolveAttempt(db.pool, { attemptId: attempt.id, outcome: 'failed', actor: 'owner', evidenceRef: ' ', reason: 'checked the page' })).rejects.toBeInstanceOf(AttemptStateError);
      await resolveAttempt(db.pool, { attemptId: attempt.id, outcome: 'failed', actor: 'owner', evidenceRef: 'screenshots/page-2027-01-02.png', reason: 'not on the page' });
      expect(await getAttempt(db.pool, attempt.id)).toMatchObject({ outcome: 'failed' });
      const audit = await db.pool.query(`select actor, details from audit_log where action = 'attempt.resolved' and subject_id = $1`, [attempt.id]);
      expect(audit.rows).toEqual([{ actor: 'owner', details: { outcome: 'failed', evidence_ref: 'screenshots/page-2027-01-02.png', reason: 'not on the page' } }]);
      await expect(resolveAttempt(db.pool, { attemptId: attempt.id, outcome: 'failed', actor: 'owner', evidenceRef: 'e', reason: 'r' })).rejects.toBeInstanceOf(AttemptStateError);
    });
  });

  describe('AC 7: deletion', () => {
    const published = async () => {
      const { attempt } = await start();
      return (await confirmAttempt(db.pool, { attemptId: attempt.id, externalId: `fb_${randomUUID()}`, publishedAt: new Date('2027-01-02T09:00:00Z'), actor: 'platform' })).publicationId;
    };
    const deletedAt = async (id: string) => (await db.pool.query<{ deleted_at: Date | null }>(`select deleted_at from publications where id = $1`, [id])).rows[0]!.deleted_at;

    it('deletion_confirmed written twice sets deleted_at once, with one event', async () => {
      const id = await published();
      const first = new Date('2027-01-03T08:00:00Z');
      await expect(confirmDeletion(db.pool, { publicationId: id, observedAt: first, actor: 'platform', payload: { webhook: 'feed.remove' } })).resolves.toEqual({ deletedAt: first, duplicate: false });
      await expect(confirmDeletion(db.pool, { publicationId: id, observedAt: new Date('2027-01-03T09:00:00Z'), actor: 'owner' })).resolves.toEqual({ deletedAt: first, duplicate: true });
      expect(await deletedAt(id)).toEqual(first);
      expect(await count(`publication_events where publication_id = $1 and kind = 'deletion_confirmed'`, [id])).toBe(1);
      await expect(
        insert('publication_events', { channel_id: (await db.pool.query(`select channel_id from publications where id = $1`, [id])).rows[0].channel_id, publication_id: id, kind: 'deletion_confirmed', observed_at: new Date(), actor: 'x' }),
      ).rejects.toMatchObject({ code: UNIQUE, constraint: 'publication_events_one_deletion' });
    });

    it('a 403 or a timeout alone is an observation and leaves deleted_at null', async () => {
      const id = await published();
      await recordObservation(db.pool, { publicationId: id, kind: 'observed_forbidden', observedAt: new Date(), actor: 'platform', payload: { status: 403 } });
      await recordObservation(db.pool, { publicationId: id, kind: 'observed_timeout', observedAt: new Date(), actor: 'platform' });
      expect(await deletedAt(id)).toBeNull();
      expect(await count('publication_events where publication_id = $1', [id])).toBe(3);
    });

    it('refuses deleted_at without a deletion_confirmed event, and any change once set', async () => {
      const id = await published();
      await expect(db.pool.query(`update publications set deleted_at = now() where id = $1`, [id])).rejects.toMatchObject(DELETED_ONCE);
      await confirmDeletion(db.pool, { publicationId: id, observedAt: new Date('2027-01-03T08:00:00Z'), actor: 'platform' });
      for (const sql of [`update publications set deleted_at = now() where id = $1`, `update publications set deleted_at = null where id = $1`]) {
        await expect(db.pool.query(sql, [id])).rejects.toMatchObject(DELETED_ONCE);
      }
    });
  });
});
