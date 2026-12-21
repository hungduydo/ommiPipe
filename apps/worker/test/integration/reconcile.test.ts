import { createHash, randomUUID } from 'node:crypto';
import { confirmAttempt, createPool, getAttempt, startAttempt } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { PgBoss, TestClock } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { bossStorage } from '../../src/boss.js';
import {
  onAttemptUncertain,
  onDeletionUnclear,
  RECONCILE_QUEUE,
  registerReconcile,
  type LookupResult,
  type PlatformLookup,
  type ReconcileDeps,
} from '../../src/jobs/reconcile.js';
import type { Log } from '../../src/log.js';

// nuoikenh#82: publish.reconcile on pg-boss, with the app_rw login and a fake platform lookup.
const quiet: Log = () => {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest();
/** The TL schedule, +2, +10 and +60 minutes, on the fake clock. */
const delays = [120, 600, 3600];

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(50);
  }
}

type AttemptPost = { externalId: string; publishedAt: Date };
/** A lookup that answers each step from a script, in order, and records the calls. */
const scripted = (attempt: Array<LookupResult<AttemptPost> | Error>, publication: Array<LookupResult<{ externalId: string }> | Error> = []) => {
  const calls: string[] = [];
  const next = <T>(list: Array<T | Error>, kind: string) => {
    calls.push(kind);
    const answer = list.shift();
    if (answer === undefined) throw new Error(`no scripted answer for ${kind}`);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(answer);
  };
  const lookup: PlatformLookup = {
    findAttemptPost: () => next(attempt, 'attempt'),
    findPublication: () => next(publication, 'publication'),
  };
  return { lookup, calls };
};

describe('publish.reconcile (nuoikenh#82)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  const bosses: PgBoss[] = [];
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
  });
  afterEach(async () => {
    await Promise.all(bosses.splice(0).map((boss) => boss.stop({ graceful: false, timeout: 1_000 })));
  });
  afterAll(async () => {
    await rw.end();
    await db.drop();
  });

  const insert = async (table: string, row: Record<string, unknown>) => {
    // Every draft sits in a schedule slot (channel_drafts_slot_fk, nuoikenh#85), so a draft's slot is made first.
    if (table === 'channel_drafts') {
      await db.pool.query(
        `insert into schedule_slots (channel_id, kind, slot_at, local_day) values ($1, $2, $3, ($3::timestamptz at time zone 'UTC')::date) on conflict do nothing`,
        [row.channel_id, row.kind, row.slot_at],
      );
    }
    const columns = Object.keys(row);
    const { rows } = await db.pool.query(
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      Object.values(row),
    );
    return rows[0] as { id: string };
  };
  let slot = Date.parse('2027-01-01T00:00:00Z');
  const pendingAttempt = async () => {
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
    const draft = await insert('channel_drafts', { channel_id: channel.id, core_content_version_id: ccv.id, kind: 'post', slot_at: new Date((slot += 3_600_000)), status: 'approved' });
    const body = `post ${randomUUID()}`;
    await insert('draft_revisions', { channel_id: channel.id, draft_id: draft.id, revision: 1, body: { text: body }, body_sha256: sha(body), created_by: 'system' });
    return startAttempt(rw, { draftId: draft.id, revision: 1, eligibilitySnapshot: { eligible: true } });
  };

  const startWorker = async (lookup: PlatformLookup) => {
    // pg-boss sets start_after from the database clock, so the fake clock starts at real time.
    const clock = new TestClock(Date.now());
    const boss = new PgBoss({ connectionString: db.runtimeUrl, ...bossStorage, clock, instanceName: `reconcile-${randomUUID()}`, max: 3 });
    boss.on('error', (error) => console.error(error));
    await boss.start();
    bosses.push(boss);
    const report = vi.fn<ReconcileDeps['report']>();
    await registerReconcile(boss, { pool: rw, lookup, log: quiet, report, delaysSeconds: delays, now: () => new Date(clock.now()) });
    return { boss, clock, report };
  };
  /** Moves the fake clock past a step and waits for that step's job to finish. */
  const runStep = async (boss: PgBoss, clock: TestClock, key: string, seconds: number) => {
    await clock.tick(seconds * 1000 + 2_000);
    let output: unknown;
    await until(async () => {
      await clock.tick(500);
      await sleep(20);
      const [job] = await boss.findJobs(RECONCILE_QUEUE, { key });
      if (job?.state === 'completed') output = job.output;
      return job?.state === 'completed';
    });
    return output;
  };
  const jobs = async (target: string) =>
    (
      await db.pool.query<{ key: string; start_after: Date }>(
        `select singleton_key as key, start_after from pgboss.job where name = $1 and singleton_key like $2 order by start_after`,
        [RECONCILE_QUEUE, `%${target}%`],
      )
    ).rows;

  it('AC 6: a timeout queues +2/+10/+60 min steps; the post found at +10 succeeds once and +60 does nothing', async () => {
    const found = { status: 'found', post: { externalId: `fb_${randomUUID()}`, publishedAt: new Date('2027-01-02T09:00:05Z') } } as const;
    const { lookup, calls } = scripted([{ status: 'unknown', reason: 'not indexed yet' }, found]);
    const { boss, clock, report } = await startWorker(lookup);
    const attempt = await pendingAttempt();
    await onAttemptUncertain(boss, rw, { attemptId: attempt.id, error: { status: 504 } }, delays);

    const queued = await jobs(attempt.id);
    expect(queued.map((j) => j.key)).toEqual([0, 1, 2].map((step) => `attempt:${attempt.id}:${step}`));
    // Within a few seconds of +2, +10 and +60 min (the database and the test clock tick apart).
    queued.forEach((j, i) => expect(Math.abs((j.start_after.getTime() - clock.now()) / 1000 - delays[i]!)).toBeLessThan(5));

    // The attempt is uncertain once: a second timeout report is refused and queues nothing more.
    await expect(onAttemptUncertain(boss, rw, { attemptId: attempt.id, error: {} }, delays)).rejects.toThrow(/is not pending/);
    expect(await jobs(attempt.id)).toHaveLength(3);

    expect(await runStep(boss, clock, `attempt:${attempt.id}:0`, 120)).toEqual({ unknown: 'not indexed yet', next: 1 });
    expect(await getAttempt(rw, attempt.id)).toMatchObject({ outcome: 'uncertain' });
    expect(await runStep(boss, clock, `attempt:${attempt.id}:1`, 480)).toEqual({ resolved: 'succeeded' });
    expect(await runStep(boss, clock, `attempt:${attempt.id}:2`, 3000)).toEqual({ skipped: 'succeeded' });

    expect(calls).toEqual(['attempt', 'attempt']);
    expect(await getAttempt(rw, attempt.id)).toMatchObject({ outcome: 'succeeded', externalId: found.post.externalId });
    const pubs = await db.pool.query(`select external_id from publications where attempt_id = $1`, [attempt.id]);
    expect(pubs.rows).toEqual([{ external_id: found.post.externalId }]);
    expect(report).not.toHaveBeenCalled();
  });

  it('a post proven absent fails the attempt, so a retry may start', async () => {
    const { lookup } = scripted([{ status: 'absent', evidence: { searched: '09:00-09:05' } }]);
    const { boss, clock } = await startWorker(lookup);
    const attempt = await pendingAttempt();
    await onAttemptUncertain(boss, rw, { attemptId: attempt.id, error: { status: 502 } }, delays);
    expect(await runStep(boss, clock, `attempt:${attempt.id}:0`, 120)).toEqual({ resolved: 'failed' });
    const row = await db.pool.query(`select outcome, error from publish_attempts where id = $1`, [attempt.id]);
    expect(row.rows).toEqual([{ outcome: 'failed', error: { reconciled: 'absent', step: 0, evidence: { searched: '09:00-09:05' } } }]);
    await expect(startAttempt(rw, { draftId: attempt.draftId, revision: 1, eligibilitySnapshot: { eligible: true } })).resolves.toMatchObject({ attemptNo: 2 });
  });

  it('still unknown after +60 min: escalated once, reported, and left uncertain; a failing lookup counts as unknown', async () => {
    const { lookup } = scripted([{ status: 'unknown', reason: 'a' }, new Error('platform 500'), { status: 'unknown', reason: 'rate limited' }]);
    const { boss, clock, report } = await startWorker(lookup);
    const attempt = await pendingAttempt();
    const timedOutAt = clock.now();
    await onAttemptUncertain(boss, rw, { attemptId: attempt.id, error: { status: 504 } }, delays);
    await runStep(boss, clock, `attempt:${attempt.id}:0`, 120);
    expect(await runStep(boss, clock, `attempt:${attempt.id}:1`, 480)).toEqual({ unknown: 'lookup failed: platform 500', next: 2 });
    expect(await runStep(boss, clock, `attempt:${attempt.id}:2`, 3000)).toEqual({ escalated: true });

    const after = await getAttempt(rw, attempt.id);
    expect(after).toMatchObject({ outcome: 'uncertain' });
    expect(after?.escalatedAt?.getTime()).toBeGreaterThanOrEqual(timedOutAt + 3600_000);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![1]).toEqual({ job: RECONCILE_QUEUE, attemptId: attempt.id, channelId: attempt.channelId });
    const audit = await db.pool.query(`select details->>'reason' as reason from audit_log where action = 'attempt.escalated' and subject_id = $1`, [attempt.id]);
    expect(audit.rows).toEqual([{ reason: 'rate limited' }]);
  });

  describe('deletion checks', () => {
    const publication = async (boss: PgBoss) => {
      const attempt = await pendingAttempt();
      await onAttemptUncertain(boss, rw, { attemptId: attempt.id, error: { status: 504 } }, []);
      return (await confirmAttempt(rw, { attemptId: attempt.id, externalId: `fb_${randomUUID()}`, publishedAt: new Date(), actor: 'platform' })).publicationId;
    };
    const deletedAt = async (id: string) => (await db.pool.query(`select deleted_at from publications where id = $1`, [id])).rows[0].deleted_at as Date | null;
    const events = async (id: string) => (await db.pool.query(`select kind from publication_events where publication_id = $1 order by created_at, observed_at`, [id])).rows.map((r) => r.kind);

    it('AC 7: a 403 is only an observation; a 404 on reconcile confirms the deletion once', async () => {
      const { lookup } = scripted([], [{ status: 'absent', evidence: { status: 404 } }]);
      const { boss, clock } = await startWorker(lookup);
      const id = await publication(boss);
      await onDeletionUnclear(boss, rw, { publicationId: id, kind: 'observed_forbidden', observedAt: new Date(clock.now()), payload: { status: 403 } }, delays);
      expect(await deletedAt(id)).toBeNull();
      expect(await runStep(boss, clock, `deletion:${id}:0`, 120)).toEqual({ resolved: 'deleted' });
      expect(await deletedAt(id)).not.toBeNull();
      expect(await runStep(boss, clock, `deletion:${id}:1`, 480)).toEqual({ skipped: 'deleted' });
      expect(await events(id)).toEqual(['confirmed', 'observed_forbidden', 'deletion_confirmed']);
    });

    it('a timeout, then the post found live: one reconciled event, later steps do nothing', async () => {
      const { lookup, calls } = scripted([], [{ status: 'found', post: { externalId: 'x' } }]);
      const { boss, clock } = await startWorker(lookup);
      const id = await publication(boss);
      await onDeletionUnclear(boss, rw, { publicationId: id, kind: 'observed_timeout', observedAt: new Date(clock.now()) }, delays);
      expect(await runStep(boss, clock, `deletion:${id}:0`, 120)).toEqual({ resolved: 'live' });
      expect(await runStep(boss, clock, `deletion:${id}:1`, 480)).toEqual({ skipped: 'live' });
      expect(calls).toEqual(['publication']);
      expect(await deletedAt(id)).toBeNull();
      expect(await events(id)).toEqual(['confirmed', 'observed_timeout', 'reconciled']);
    });

    it('still unclear after the last step: reported, deleted_at stays null', async () => {
      const unknown = { status: 'unknown', reason: 'still 403' } as const;
      const { lookup } = scripted([], [unknown, unknown, unknown]);
      const { boss, clock, report } = await startWorker(lookup);
      const id = await publication(boss);
      await onDeletionUnclear(boss, rw, { publicationId: id, kind: 'observed_forbidden', observedAt: new Date(clock.now()) }, delays);
      await runStep(boss, clock, `deletion:${id}:0`, 120);
      await runStep(boss, clock, `deletion:${id}:1`, 480);
      expect(await runStep(boss, clock, `deletion:${id}:2`, 3000)).toEqual({ unresolved: true });
      expect(report).toHaveBeenCalledTimes(1);
      expect(await deletedAt(id)).toBeNull();
    });
  });
});
