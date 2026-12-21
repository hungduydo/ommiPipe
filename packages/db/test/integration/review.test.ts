import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  ChannelNotFoundError,
  createPool,
  dispatchSingletonKey,
  PGBOSS_SCHEMA,
  PUBLISH_DISPATCH_QUEUE,
  holdDispatchForToken,
  markTokenFailed,
  markTokenOk,
  parseTokenKey,
  releaseTokenHolds,
  ReviewModeUnchangedError,
  setReviewMode,
  storeToken,
} from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#94 (slice A of design #63): the draft state machine, the current_revision guard and the
// review-mode switch. Switches and transitions run as app_rw, the api and worker login; the owner pool
// only sets up rows the app could not (a channel already on auto_publish) and inspects.
const CHECK = '23514';
const DENIED = '42501';
const OWNER = randomUUID();
const kek = parseTokenKey(randomBytes(32).toString('base64'));
const TRANSITION = { code: CHECK, constraint: 'channel_drafts_transition_allowed' };
const LATEST = { code: CHECK, constraint: 'channel_drafts_current_revision_latest' };
const sha = (text: string) => createHash('sha256').update(`${text} ${randomUUID()}`, 'utf8').digest();

describe('review queue slice A (nuoikenh#94)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createPool>;
  let boss: PgBoss;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    app = createPool(db.runtimeUrl, { max: 6 });
    boss = new PgBoss({ connectionString: db.runtimeUrl, schema: PGBOSS_SCHEMA, createSchema: false, max: 2, supervise: false, schedule: false });
    boss.on('error', () => undefined);
    await boss.start();
    await boss.createQueue(PUBLISH_DISPATCH_QUEUE, { policy: 'singleton' });
  });
  afterAll(async () => {
    await boss.stop({ graceful: false, timeout: 1_000 });
    await app.end();
    await db.drop();
  });

  let slot = Date.UTC(2027, 0, 1);
  const channel = async (mode: 'review_first' | 'auto_publish' = 'auto_publish') => {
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
  const addRevision = (c: { id: string }, draftId: string, revision: number) =>
    db.pool.query(`insert into draft_revisions (channel_id, draft_id, revision, body, body_sha256, created_by) values ($1, $2, $3, $4, $5, 'system')`, [
      c.id,
      draftId,
      revision,
      { text: `body ${revision}` },
      sha(`${draftId} ${revision}`),
    ]);
  /**
   * A draft of `revisions` revisions, walked through `path` (allowed transitions only) as app_rw. The step
   * awaiting_review → scheduled approves the current revision in the same update, as the approve action does.
   */
  /** Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85): the next free hour, slot made first. */
  const nextSlot = async (channelId: string) => {
    const at = new Date((slot += 3_600_000));
    await db.pool.query(
      `insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, 'post', $2, ($2::timestamptz at time zone 'UTC')::date)`,
      [channelId, at],
    );
    return at;
  };
  const draft = async (c: { id: string; ccv: string }, path: string[] = [], opts: { revisions?: number; approved?: number } = {}) => {
    const at = await nextSlot(c.id);
    const id = (
      await db.pool.query<{ id: string }>(
        `insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status) values ($1, $2, 'post', $3, 'drafting') returning id`,
        [c.id, c.ccv, at],
      )
    ).rows[0]!.id;
    const revisions = opts.revisions ?? 1;
    for (let r = 1; r <= revisions; r += 1) await addRevision(c, id, r);
    if (revisions > 1) await app.query('update channel_drafts set current_revision = $2 where id = $1', [id, revisions]);
    if (opts.approved) await app.query('update channel_drafts set approved_revision = $2 where id = $1', [id, opts.approved]);
    let from = 'drafting';
    for (const status of path) {
      const approve = from === 'awaiting_review' && status === 'scheduled';
      await app.query(`update channel_drafts set status = $2${approve ? ', approved_revision = current_revision' : ''} where id = $1`, [id, status]);
      from = status;
    }
    return id;
  };
  /**
   * Runs `make` while the channel is in `mode`, then puts the mode back, as the owner (no
   * channel_mode_changes row): for drafts left over from an earlier period of the other mode.
   */
  const inMode = async <T,>(c: { id: string }, mode: 'review_first' | 'auto_publish', make: () => Promise<T>) => {
    const before = (await db.pool.query<{ review_mode: string }>('select review_mode from channels where id = $1', [c.id])).rows[0]!.review_mode;
    await db.pool.query('update channels set review_mode = $2 where id = $1', [c.id, mode]);
    try {
      return await make();
    } finally {
      await db.pool.query('update channels set review_mode = $2 where id = $1', [c.id, before]);
    }
  };
  const statusOf = async (id: string) => (await db.pool.query<{ status: string }>('select status from channel_drafts where id = $1', [id])).rows[0]!.status;
  const modeRows = async (channelId: string) =>
    (await db.pool.query(`select from_mode, to_mode, actor_kind, actor_id, reason from channel_mode_changes where channel_id = $1 order by changed_at`, [channelId])).rows;
  const enqueue = async (draftId: string, revision: number) =>
    (await boss.send(PUBLISH_DISPATCH_QUEUE, { draftId, revision }, { singletonKey: dispatchSingletonKey(draftId, revision), startAfter: new Date(Date.now() + 3_600_000) }))!;
  const jobState = async (id: string) => (await boss.getJobById(PUBLISH_DISPATCH_QUEUE, id))?.state;
  const owner = { kind: 'owner' as const, id: OWNER };

  describe('switching to review_first (BA AC 4, design AC 4)', () => {
    it('pulls back the 2 unapproved scheduled drafts, keeps the approved one, cancels their dispatch jobs, and touches nothing else', async () => {
      const c = await channel('auto_publish');
      const approved = await draft(c, ['scheduled'], { approved: 1 });
      const never = await draft(c, ['scheduled']);
      const edited = await draft(c, ['scheduled'], { revisions: 2, approved: 1 });
      const published = await draft(c, ['scheduled', 'dispatching', 'published']);
      const rejected = await inMode(c, 'review_first', () => draft(c, ['awaiting_review', 'rejected']));
      const other = await channel('auto_publish');
      const elsewhere = await draft(other, ['scheduled']);
      const jobs = {
        approved: await enqueue(approved, 1),
        never: await enqueue(never, 1),
        edited: await enqueue(edited, 2),
        elsewhere: await enqueue(elsewhere, 1),
      };

      const result = await setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: owner, reason: 'Checking every post this week' });

      expect(result.pulledBack.sort((a, b) => a.draftId.localeCompare(b.draftId))).toEqual(
        [
          { draftId: never, revision: 1 },
          { draftId: edited, revision: 2 },
        ].sort((a, b) => a.draftId.localeCompare(b.draftId)),
      );
      expect(result.cancelledJobs).toBe(2);
      expect(await statusOf(approved)).toBe('scheduled');
      expect(await statusOf(never)).toBe('awaiting_review');
      expect(await statusOf(edited)).toBe('awaiting_review');
      expect(await statusOf(published)).toBe('published');
      expect(await statusOf(rejected)).toBe('rejected');
      expect(await statusOf(elsewhere)).toBe('scheduled');
      expect(await jobState(jobs.never)).toBe('cancelled');
      expect(await jobState(jobs.edited)).toBe('cancelled');
      expect(await jobState(jobs.approved)).toBe('created');
      expect(await jobState(jobs.elsewhere)).toBe('created');
      expect(await modeRows(c.id)).toEqual([
        { from_mode: 'auto_publish', to_mode: 'review_first', actor_kind: 'owner', actor_id: OWNER, reason: 'Checking every post this week' },
      ]);
      expect((await db.pool.query('select review_mode from channels where id = $1', [c.id])).rows[0].review_mode).toBe('review_first');
      const audit = await db.pool.query(
        `select subject_id, actor_kind, actor, details from audit_log where action = 'draft.transition' and details->>'to' = 'awaiting_review' and channel_id = $1 and details->>'from' = 'scheduled'`,
        [c.id],
      );
      expect(audit.rows.map((r) => r.subject_id).sort()).toEqual([never, edited].sort());
      for (const row of audit.rows) expect(row).toMatchObject({ actor_kind: 'owner', actor: OWNER });
    });

    it('a system switch for a platform warning records the system actor and the warning', async () => {
      const c = await channel('auto_publish');
      const warning = (
        await db.pool.query<{ id: string }>(
          `insert into platform_warnings (channel_id, observed_at, source, platform_message, recorded_by) values ($1, now(), 'owner_entry', 'Policy notice', $2) returning id`,
          [c.id, OWNER],
        )
      ).rows[0]!.id;
      const d = await draft(c, ['scheduled']);
      const result = await setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: { kind: 'system' }, reason: `platform_warning:${warning}`, warningId: warning });
      expect(result).toEqual({ pulledBack: [{ draftId: d, revision: 1 }], cancelledJobs: 0 });
      expect(await modeRows(c.id)).toEqual([{ from_mode: 'auto_publish', to_mode: 'review_first', actor_kind: 'system', actor_id: null, reason: `platform_warning:${warning}` }]);
      const audit = await db.pool.query(`select actor_kind, actor from audit_log where action = 'draft.transition' and subject_id = $1 and details->>'from' = 'scheduled'`, [d]);
      expect(audit.rows).toEqual([{ actor_kind: 'system', actor: 'system' }]);
    });

    it('→ auto_publish approves nothing waiting and pulls nothing back', async () => {
      const c = await channel('review_first');
      const waiting = await draft(c, ['awaiting_review']);
      // Scheduled without approval: left from an earlier auto_publish period. Only → review_first pulls back.
      const unapproved = await inMode(c, 'auto_publish', () => draft(c, ['scheduled']));
      const result = await setReviewMode(app, { channelId: c.id, mode: 'auto_publish', actor: owner, reason: 'Trusted again' });
      expect(result).toEqual({ pulledBack: [], cancelledJobs: 0 });
      expect(await statusOf(waiting)).toBe('awaiting_review');
      expect(await statusOf(unapproved)).toBe('scheduled');
    });

    it('the same mode is refused (22023) and nothing is written; an unknown channel is not found; a blank reason is refused', async () => {
      const c = await channel('review_first');
      await expect(setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: owner, reason: 'again' })).rejects.toBeInstanceOf(ReviewModeUnchangedError);
      await expect(app.query(`select * from set_review_mode($1, 'review_first', 'owner', $2, 'again')`, [c.id, OWNER])).rejects.toMatchObject({ code: '22023' });
      expect(await modeRows(c.id)).toEqual([]);
      await expect(setReviewMode(app, { channelId: randomUUID(), mode: 'auto_publish', actor: owner, reason: 'x' })).rejects.toBeInstanceOf(ChannelNotFoundError);
      await expect(setReviewMode(app, { channelId: c.id, mode: 'auto_publish', actor: owner, reason: '  ' })).rejects.toMatchObject({
        code: CHECK,
        constraint: 'channel_mode_changes_reason_not_blank',
      });
      expect((await db.pool.query('select review_mode from channels where id = $1', [c.id])).rows[0].review_mode).toBe('review_first');
    });

    it('app cannot change review_mode directly (42501)', async () => {
      const c = await channel('review_first');
      await expect(app.query(`update channels set review_mode = 'auto_publish' where id = $1`, [c.id])).rejects.toMatchObject({ code: DENIED });
    });

    it('a switch waits for one in progress on the channel, then sees the new mode (22023)', async () => {
      const c = await channel('auto_publish');
      const first = await app.connect();
      const second = await app.connect();
      try {
        await first.query('begin');
        await first.query(`select * from set_review_mode($1, 'review_first', 'owner', $2, 'first')`, [c.id, OWNER]);
        const waiting = second.query(`select * from set_review_mode($1, 'review_first', 'owner', $2, 'second')`, [c.id, OWNER]).then(
          () => 'switched',
          (e: { code?: string }) => e.code,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await first.query('commit');
        expect(await waiting).toBe('22023');
      } finally {
        first.release();
        second.release();
      }
      expect(await modeRows(c.id)).toEqual([expect.objectContaining({ reason: 'first' })]);
    });

    it('a draft scheduled while a switch to review_first starts: the switch waits for it, then pulls it back (TL, FOR SHARE)', async () => {
      const c = await channel('auto_publish');
      const id = await draft(c);
      const editor = await app.connect();
      try {
        await editor.query('begin');
        await editor.query(`update channel_drafts set status = 'scheduled' where id = $1`, [id]);
        let finished = false;
        const switching = setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: owner, reason: 'race' }).finally(() => {
          finished = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(finished).toBe(false); // blocked on the draft's share lock on the channel
        await editor.query('commit');
        await switching;
      } finally {
        editor.release();
      }
      expect(await statusOf(id)).toBe('awaiting_review');
      expect(
        (await db.pool.query(`select count(*)::int as n from channel_drafts where channel_id = $1 and status = 'scheduled' and approved_revision is distinct from current_revision`, [c.id]))
          .rows[0].n,
      ).toBe(0);
      expect(await modeRows(c.id)).toHaveLength(1);
    });

    it('a switch to review_first in progress makes drafting → scheduled wait, then refuses it (23514)', async () => {
      const c = await channel('auto_publish');
      const id = await draft(c);
      const owner1 = await app.connect();
      try {
        await owner1.query('begin');
        await owner1.query(`select * from set_review_mode($1, 'review_first', 'owner', $2, 'switch')`, [c.id, OWNER]);
        const scheduling = app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [id]).then(
          () => 'scheduled',
          (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await owner1.query('commit');
        expect(await scheduling).toBe('23514 channel_drafts_transition_condition');
      } finally {
        owner1.release();
      }
      expect(await statusOf(id)).toBe('drafting');
    });

    it('concurrent switches: one wins, the others see the new mode; exactly one change row', async () => {
      const c = await channel('auto_publish');
      await draft(c, ['scheduled']);
      const results = await Promise.allSettled([1, 2, 3, 4].map(() => setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: owner, reason: 'race' })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ReviewModeUnchangedError);
      expect(await modeRows(c.id)).toHaveLength(1);
    });
  });

  describe('the state machine', () => {
    it('a rejected draft never moves again, for the owner too', async () => {
      const c = await channel('review_first');
      const d = await draft(c, ['awaiting_review', 'rejected']);
      for (const to of ['drafting', 'awaiting_review', 'scheduled', 'dispatching', 'published', 'missed', 'held', 'failed', 'manual_required']) {
        await expect(app.query('update channel_drafts set status = $2 where id = $1', [d, to])).rejects.toMatchObject(TRANSITION);
        await expect(db.pool.query('update channel_drafts set status = $2 where id = $1', [d, to])).rejects.toMatchObject(TRANSITION);
      }
      expect(await statusOf(d)).toBe('rejected');
    });

    it('a pair outside the table is refused', async () => {
      const c = await channel('review_first');
      const d = await draft(c);
      for (const to of ['published', 'dispatching', 'rejected', 'missed', 'failed', 'manual_required']) {
        await expect(app.query('update channel_drafts set status = $2 where id = $1', [d, to])).rejects.toMatchObject(TRANSITION);
      }
      const waiting = await draft(c, ['awaiting_review']);
      await expect(app.query(`update channel_drafts set status = 'drafting' where id = $1`, [waiting])).rejects.toMatchObject(TRANSITION);
      await expect(app.query(`update channel_drafts set status = 'published' where id = $1`, [waiting])).rejects.toMatchObject(TRANSITION);
    });

    it('every allowed transition works and writes exactly one audit_log row, with the actor the app set', async () => {
      const pairs = (await db.pool.query<{ from_status: string; to_status: string }>('select from_status, to_status from draft_transitions where from_status <> to_status')).rows;
      expect(pairs).toHaveLength(16);
      const review = await channel('review_first');
      // held → scheduled needs a usable token on the channel (TL ruling on #94).
      await storeToken(app, { channelId: review.id, platform: 'facebook', token: `t-${randomUUID()}`, scopes: [], expiresAt: null }, kek);
      const auto = await channel('auto_publish');
      // A route into each from-state, then the pair itself. drafting → scheduled is only for an
      // auto_publish channel and drafting → awaiting_review only for a review_first one.
      const routes: Record<string, string[]> = {
        drafting: [],
        awaiting_review: ['awaiting_review'],
        missed: ['awaiting_review', 'missed'],
        scheduled: ['awaiting_review', 'scheduled'],
        dispatching: ['awaiting_review', 'scheduled', 'dispatching'],
        manual_required: ['awaiting_review', 'scheduled', 'dispatching', 'manual_required'],
        held: ['awaiting_review', 'scheduled'],
      };
      for (const { from_status, to_status } of pairs) {
        const c = from_status === 'drafting' && to_status === 'scheduled' ? auto : review;
        const d = await draft(c, routes[from_status]!);
        // A token hold, released below: scheduled → held needs a reason, and a release clears it.
        if (from_status === 'held') await app.query(`update channel_drafts set status = 'held', hold_reason = 'token' where id = $1`, [d]);
        const approve =
          from_status === 'awaiting_review' && to_status === 'scheduled'
            ? ', approved_revision = current_revision'
            : to_status === 'held'
              ? ", hold_reason = 'token'"
              : from_status === 'held'
                ? ', hold_reason = null'
                : '';
        const client = await app.connect();
        try {
          await client.query('begin');
          await client.query(`select set_config('nuoikenh.actor_kind', 'owner', true), set_config('nuoikenh.actor', $1, true)`, [OWNER]);
          await client.query(`update channel_drafts set status = $2${approve} where id = $1`, [d, to_status]);
          await client.query('commit');
        } finally {
          client.release();
        }
        const audit = await db.pool.query(`select actor_kind, actor, details from audit_log where action = 'draft.transition' and subject_id = $1 and details->>'from' = $2`, [d, from_status]);
        expect(audit.rows, `${from_status} → ${to_status}`).toEqual([{ actor_kind: 'owner', actor: OWNER, details: { from: from_status, to: to_status, revision: 1 } }]);
      }
    });

    it('without an actor set, the audit row names the system and the login', async () => {
      const c = await channel('review_first');
      const d = await draft(c, ['awaiting_review']);
      const audit = await db.pool.query(`select actor_kind, actor, details->>'from' as from from audit_log where action = 'draft.transition' and subject_id = $1 order by details->>'from' nulls first`, [d]);
      // The insert (as the owner login, in this test) and the transition (as app_rw).
      const ownerLogin = (await db.pool.query<{ u: string }>('select session_user as u')).rows[0]!.u;
      expect(audit.rows).toEqual([
        { actor_kind: 'system', actor: ownerLogin, from: null },
        { actor_kind: 'system', actor: 'app_rw', from: 'drafting' },
      ]);
    });

    it('a status update that changes nothing writes nothing', async () => {
      const c = await channel('review_first');
      const d = await draft(c, ['awaiting_review']);
      await app.query(`update channel_drafts set status = 'awaiting_review' where id = $1`, [d]);
      expect((await db.pool.query(`select 1 from audit_log where action = 'draft.transition' and subject_id = $1`, [d])).rowCount).toBe(2); // insert + one move
    });
  });

  describe('the review rule on the pairs that decide review (TL, review of #94)', () => {
    const CONDITION = { code: CHECK, constraint: 'channel_drafts_transition_condition' };

    it('on a review_first channel, drafting → scheduled is refused, for app and the owner', async () => {
      const c = await channel('review_first');
      const d = await draft(c);
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [d])).rejects.toMatchObject(CONDITION);
      await expect(app.query(`update channel_drafts set status = 'scheduled', approved_revision = 1 where id = $1`, [d])).rejects.toMatchObject(CONDITION);
      await expect(db.pool.query(`update channel_drafts set status = 'scheduled' where id = $1`, [d])).rejects.toMatchObject(CONDITION);
      expect(await statusOf(d)).toBe('drafting');
    });

    it('on an auto_publish channel, drafting → scheduled is allowed and drafting → awaiting_review is refused', async () => {
      const c = await channel('auto_publish');
      await expect(app.query(`update channel_drafts set status = 'awaiting_review' where id = $1`, [await draft(c)])).rejects.toMatchObject(CONDITION);
      const d = await draft(c);
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [d])).resolves.toMatchObject({ rowCount: 1 });
    });

    it('awaiting_review → scheduled needs approved_revision = current_revision', async () => {
      const c = await channel('review_first');
      const none = await draft(c, ['awaiting_review']);
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [none])).rejects.toMatchObject(CONDITION);
      const older = await draft(c, ['awaiting_review'], { revisions: 2, approved: 1 });
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [older])).rejects.toMatchObject(CONDITION);
      await expect(app.query(`update channel_drafts set status = 'scheduled', approved_revision = 1 where id = $1`, [older])).rejects.toMatchObject(CONDITION);
      await expect(app.query(`update channel_drafts set status = 'scheduled', approved_revision = 2 where id = $1`, [older])).resolves.toMatchObject({ rowCount: 1 });
      // Approving first, then scheduling in a second statement, is the same thing.
      const twoStep = await draft(c, ['awaiting_review']);
      await app.query(`update channel_drafts set approved_revision = current_revision where id = $1`, [twoStep]);
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [twoStep])).resolves.toMatchObject({ rowCount: 1 });
      expect([await statusOf(none), await statusOf(older), await statusOf(twoStep)]).toEqual(['awaiting_review', 'scheduled', 'scheduled']);
    });

    it('a pulled-back draft (scheduled → awaiting_review) and missed → awaiting_review need no condition', async () => {
      const c = await channel('review_first');
      const d = await draft(c, ['awaiting_review', 'scheduled', 'awaiting_review', 'missed', 'awaiting_review']);
      expect(await statusOf(d)).toBe('awaiting_review');
    });
  });

  describe('a new draft (TL, review of #94)', () => {
    const STARTS = { code: CHECK, constraint: 'channel_drafts_starts_drafting' };
    const insert = async (client: { query: typeof app.query }, c: { id: string; ccv: string }, status: string, approved: number | null = null) => {
      const at = await nextSlot(c.id);
      return client.query(
        `insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status, approved_revision) values ($1, $2, 'post', $3, $4, $5) returning id`,
        [c.id, c.ccv, at, status, approved],
      );
    };

    it('starts in drafting with no approved revision, for app and the owner', async () => {
      const c = await channel('auto_publish');
      for (const status of ['scheduled', 'awaiting_review', 'published', 'rejected']) {
        await expect(insert(app, c, status)).rejects.toMatchObject(STARTS);
        await expect(insert(db.pool, c, status)).rejects.toMatchObject(STARTS);
      }
      await expect(insert(app, c, 'drafting', 1)).rejects.toMatchObject(STARTS);
      expect((await db.pool.query('select count(*)::int as n from channel_drafts where channel_id = $1', [c.id])).rows[0].n).toBe(0);
    });

    it('writes one draft.transition audit row from null, with the actor the app set', async () => {
      const c = await channel('review_first');
      const client = await app.connect();
      let id: string;
      try {
        await client.query('begin');
        await client.query(`select set_config('nuoikenh.actor_kind', 'job', true), set_config('nuoikenh.actor', 'draft.adapt', true)`);
        id = (await insert(client, c, 'drafting')).rows[0].id;
        await client.query('commit');
      } finally {
        client.release();
      }
      const audit = await db.pool.query(`select actor_kind, actor, channel_id, details from audit_log where action = 'draft.transition' and subject_id = $1`, [id]);
      expect(audit.rows).toEqual([{ actor_kind: 'job', actor: 'draft.adapt', channel_id: c.id, details: { from: null, to: 'drafting', revision: 1 } }]);
    });
  });

  describe('current_revision guard (TL, review of #74)', () => {
    it('only forward, only to the latest revision of this draft', async () => {
      const c = await channel('review_first');
      const d = await draft(c, [], { revisions: 2 });
      const other = await draft(c, [], { revisions: 5 });
      await expect(app.query('update channel_drafts set current_revision = 1 where id = $1', [d])).rejects.toMatchObject(LATEST);
      await expect(app.query('update channel_drafts set current_revision = 3 where id = $1', [d])).rejects.toMatchObject(LATEST);
      await expect(app.query('update channel_drafts set current_revision = 5 where id = $1', [d])).rejects.toMatchObject(LATEST);
      await expect(db.pool.query('update channel_drafts set current_revision = 1 where id = $1', [d])).rejects.toMatchObject(LATEST);
      await addRevision(c, d, 3);
      await addRevision(c, d, 4);
      await expect(app.query('update channel_drafts set current_revision = 3 where id = $1', [d])).rejects.toMatchObject(LATEST);
      await expect(app.query('update channel_drafts set current_revision = 4 where id = $1', [d])).resolves.toMatchObject({ rowCount: 1 });
      expect((await db.pool.query('select current_revision from channel_drafts where id = any($1) order by current_revision', [[d, other]])).rows).toEqual([
        { current_revision: 4 },
        { current_revision: 5 },
      ]);
    });

    it('a draft with no revision row cannot move its current revision', async () => {
      const c = await channel('review_first');
      const d = await draft(c, [], { revisions: 0 });
      await expect(app.query('update channel_drafts set current_revision = 2 where id = $1', [d])).rejects.toMatchObject(LATEST);
    });
  });

  describe('search_path (the #84 rule)', () => {
    it("temp tables on the caller's session cannot stand in for ours, in the switch or the trigger", async () => {
      const c = await channel('auto_publish');
      const rejected = await inMode(c, 'review_first', () => draft(c, ['awaiting_review', 'rejected']));
      const scheduled = await draft(c, ['scheduled']);
      const waiting = await inMode(c, 'review_first', () => draft(c));
      const client = await app.connect();
      try {
        // The shadows claim the channel is already review_first, and that rejected → scheduled is allowed.
        await client.query(`create temp table channels (id uuid, review_mode text)`);
        await client.query(`insert into pg_temp.channels values ($1, 'review_first')`, [c.id]);
        await client.query(`create temp table draft_transitions (from_status text, to_status text)`);
        await client.query(`insert into pg_temp.draft_transitions values ('rejected', 'scheduled')`);
        await client.query(`create temp table channel_mode_changes (channel_id uuid)`);
        await client.query(`create temp table audit_log (action text)`);
        await expect(client.query(`update public.channel_drafts set status = 'scheduled' where id = $1`, [rejected])).rejects.toMatchObject(TRANSITION);
        // The trigger reads the real channel (auto_publish), not the shadow's review_first.
        await expect(client.query(`update public.channel_drafts set status = 'awaiting_review' where id = $1`, [waiting])).rejects.toMatchObject({
          code: CHECK,
          constraint: 'channel_drafts_transition_condition',
        });
        await expect(client.query(`select * from set_review_mode($1, 'review_first', 'owner', $2, 'shadowed')`, [c.id, OWNER])).resolves.toMatchObject({ rows: [{ draft_id: scheduled, revision: 1 }] });
        expect((await client.query('select count(*)::int as n from pg_temp.channel_mode_changes')).rows[0].n).toBe(0);
        expect((await client.query('select count(*)::int as n from pg_temp.audit_log')).rows[0].n).toBe(0);
      } finally {
        client.release(true);
      }
      expect(await modeRows(c.id)).toHaveLength(1);
      expect(await statusOf(scheduled)).toBe('awaiting_review');
      expect(await statusOf(rejected)).toBe('rejected');
    });

    it('every SECURITY DEFINER function in public pins search_path with pg_temp last', async () => {
      const { rows } = await db.pool.query<{ name: string; config: string[] | null }>(
        `select p.oid::regprocedure::text as name, p.proconfig as config from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef`,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const { name, config } of rows) {
        const path = config?.find((entry) => entry.startsWith('search_path='));
        expect(path, name).toBeDefined();
        const parts = path!.slice('search_path='.length).split(',').map((s) => s.trim());
        expect(parts[0], name).toBe('pg_catalog');
        expect(parts.at(-1), name).toBe('pg_temp');
      }
    });

    it('draft_transitions is read-only for app; set_review_mode is not executable by PUBLIC', async () => {
      await expect(app.query(`insert into draft_transitions values ('rejected', 'scheduled')`)).rejects.toMatchObject({ code: DENIED });
      await expect(app.query(`delete from draft_transitions`)).rejects.toMatchObject({ code: DENIED });
      const { rows } = await db.pool.query(
        `select has_function_privilege('public', 'set_review_mode(uuid, review_mode, text, uuid, text, uuid)', 'EXECUTE') as public_exec,
                has_function_privilege('app', 'set_review_mode(uuid, review_mode, text, uuid, text, uuid)', 'EXECUTE') as app_exec`,
      );
      expect(rows[0]).toEqual({ public_exec: false, app_exec: true });
    });
  });
  describe('token holds (TL ruling on #94, 2026-12-20)', () => {
    const CONDITION = { code: CHECK, constraint: 'channel_drafts_transition_condition' };
    const KEPT = { code: CHECK, constraint: 'channel_drafts_hold_reason_kept' };
    /** A channel with a stored (valid) token. */
    const withToken = async (mode: 'review_first' | 'auto_publish') => {
      const c = await channel(mode);
      await storeToken(app, { channelId: c.id, platform: 'facebook', token: `t-${randomUUID()}`, scopes: [], expiresAt: null }, kek);
      return c;
    };
    const holdOf = async (id: string) =>
      (await db.pool.query<{ status: string; hold_reason: string | null }>('select status, hold_reason from channel_drafts where id = $1', [id])).rows[0];
    const transitions = async (id: string) =>
      (await db.pool.query(`select details->>'from' as "from", details->>'to' as "to" from audit_log where subject_id = $1 and action = 'draft.transition' order by occurred_at, id`, [id])).rows;
    /** An approved scheduled draft and an unapproved one (scheduled while the channel published automatically). */
    const pair = async (c: { id: string }) => ({
      approved: await draft(c as { id: string; ccv: string }, ['awaiting_review', 'scheduled']),
      unapproved: await inMode(c, 'auto_publish', () => draft(c as { id: string; ccv: string }, ['scheduled'])),
    });

    it('holdDispatchForToken moves scheduled drafts to held with the reason, one audit row each; others are left', async () => {
      const c = await withToken('review_first');
      const { approved, unapproved } = await pair(c);
      const inReview = await draft(c, ['awaiting_review']);
      await markTokenFailed(app, c.id, 'token_invalid');
      await expect(holdDispatchForToken(app, c.id)).resolves.toBe(2);
      expect(await holdOf(approved)).toEqual({ status: 'held', hold_reason: 'token' });
      expect(await holdOf(unapproved)).toEqual({ status: 'held', hold_reason: 'token' });
      expect(await holdOf(inReview)).toEqual({ status: 'awaiting_review', hold_reason: null });
      expect((await transitions(approved)).at(-1)).toEqual({ from: 'scheduled', to: 'held' });
      expect((await transitions(unapproved)).filter((t) => t.to === 'held')).toHaveLength(1);
      await expect(holdDispatchForToken(app, c.id)).resolves.toBe(0);
    });

    it('scheduled → held needs a reason, for app and the owner', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      for (const client of [app, db.pool]) {
        await expect(client.query(`update channel_drafts set status = 'held' where id = $1`, [id])).rejects.toMatchObject(CONDITION);
      }
      expect(await statusOf(id)).toBe('scheduled');
    });

    it('on a review_first channel, a release schedules the approved draft and sends the unapproved one to review', async () => {
      const c = await withToken('review_first');
      const { approved, unapproved } = await pair(c);
      await markTokenFailed(app, c.id, 'token_invalid');
      await holdDispatchForToken(app, c.id);
      await storeToken(app, { channelId: c.id, platform: 'facebook', token: `t-${randomUUID()}`, scopes: [], expiresAt: null }, kek);
      await expect(releaseTokenHolds(app, c.id)).resolves.toEqual({ scheduled: 1, awaitingReview: 1 });
      expect(await holdOf(approved)).toEqual({ status: 'scheduled', hold_reason: null });
      expect(await holdOf(unapproved)).toEqual({ status: 'awaiting_review', hold_reason: null });
      expect((await transitions(approved)).at(-1)).toEqual({ from: 'held', to: 'scheduled' });
      expect((await transitions(unapproved)).at(-1)).toEqual({ from: 'held', to: 'awaiting_review' });
    });

    it('on an auto_publish channel, a release schedules every held draft', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      await markTokenFailed(app, c.id, 'token_invalid');
      await holdDispatchForToken(app, c.id);
      await markTokenOk(app, c.id);
      await expect(releaseTokenHolds(app, c.id)).resolves.toEqual({ scheduled: 1, awaitingReview: 0 });
      expect(await holdOf(id)).toEqual({ status: 'scheduled', hold_reason: null });
    });

    it('held → scheduled is refused while the token is failed or expired, for app and the owner', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      await markTokenFailed(app, c.id, 'token_invalid');
      await holdDispatchForToken(app, c.id);
      const release = `update channel_drafts set status = 'scheduled', hold_reason = null where id = $1`;
      for (const client of [app, db.pool]) await expect(client.query(release, [id])).rejects.toMatchObject(CONDITION);
      await expect(releaseTokenHolds(app, c.id)).rejects.toMatchObject(CONDITION);
      await markTokenOk(app, c.id);
      await db.pool.query(`update channel_tokens set expires_at = now() - interval '1 minute' where channel_id = $1`, [c.id]);
      for (const client of [app, db.pool]) await expect(client.query(release, [id])).rejects.toMatchObject(CONDITION);
      expect(await holdOf(id)).toEqual({ status: 'held', hold_reason: 'token' });
      await db.pool.query(`update channel_tokens set expires_at = now() + interval '1 day' where channel_id = $1`, [c.id]);
      await app.query(release, [id]);
      expect(await statusOf(id)).toBe('scheduled');
    });

    it('a held draft never approved cannot be scheduled after a switch to review_first; it goes to review', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      await markTokenFailed(app, c.id, 'token_invalid');
      await holdDispatchForToken(app, c.id);
      await setReviewMode(app, { channelId: c.id, mode: 'review_first', actor: { kind: 'owner', id: OWNER }, reason: 'token trouble' });
      await markTokenOk(app, c.id);
      const release = `update channel_drafts set status = 'scheduled', hold_reason = null where id = $1`;
      for (const client of [app, db.pool]) await expect(client.query(release, [id])).rejects.toMatchObject(CONDITION);
      await expect(releaseTokenHolds(app, c.id)).resolves.toEqual({ scheduled: 0, awaitingReview: 1 });
      expect(await holdOf(id)).toEqual({ status: 'awaiting_review', hold_reason: null });
    });

    it('held → awaiting_review is only for a review_first channel', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      await holdDispatchForToken(app, c.id);
      for (const client of [app, db.pool]) {
        await expect(client.query(`update channel_drafts set status = 'awaiting_review', hold_reason = null where id = $1`, [id])).rejects.toMatchObject(CONDITION);
      }
    });

    it('only a token hold is released: a collision hold cannot leave, nor be relabelled token', async () => {
      const c = await withToken('review_first');
      const id = await draft(c);
      await app.query(`update channel_drafts set status = 'held', hold_reason = 'collision' where id = $1`, [id]);
      for (const client of [app, db.pool]) {
        for (const to of ['scheduled', 'awaiting_review']) {
          await expect(client.query(`update channel_drafts set status = $2, hold_reason = null where id = $1`, [id, to])).rejects.toMatchObject(CONDITION);
        }
        await expect(client.query(`update channel_drafts set hold_reason = 'token' where id = $1`, [id])).rejects.toMatchObject(KEPT);
      }
      await expect(releaseTokenHolds(app, c.id)).resolves.toEqual({ scheduled: 0, awaitingReview: 0 });
      expect(await holdOf(id)).toEqual({ status: 'held', hold_reason: 'collision' });
    });

    it('a release must clear the reason', async () => {
      const c = await withToken('auto_publish');
      const id = await draft(c, ['scheduled']);
      await holdDispatchForToken(app, c.id);
      await expect(app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [id])).rejects.toMatchObject(CONDITION);
    });

    it('a held draft whose slot has passed stays held', async () => {
      const c = await withToken('auto_publish');
      const id = (
        await db.pool.query<{ id: string }>(
          `with s as (insert into schedule_slots (channel_id, kind, slot_at, local_day)
                      values ($1::uuid, 'post', date_trunc('second', now()) - interval '1 hour', current_date) returning slot_at)
           insert into channel_drafts (channel_id, core_content_version_id, kind, slot_at, status)
           select $1::uuid, $2::uuid, 'post', s.slot_at, 'drafting' from s returning id`,
          [c.id, c.ccv],
        )
      ).rows[0]!.id;
      await app.query(`update channel_drafts set status = 'scheduled' where id = $1`, [id]);
      await holdDispatchForToken(app, c.id);
      await expect(releaseTokenHolds(app, c.id)).resolves.toEqual({ scheduled: 0, awaitingReview: 0 });
      expect(await holdOf(id)).toEqual({ status: 'held', hold_reason: 'token' });
    });
  });
});
