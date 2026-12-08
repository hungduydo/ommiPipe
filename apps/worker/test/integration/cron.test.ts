import { createPool } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { PgBoss, TestClock } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bossStorage } from '../../src/boss.js';
import { registerCronJobs } from '../../src/jobs/register.js';
import { retentionAudit, toCronJob } from '../../src/jobs/retention.js';
import { cronCheckJob } from '../../src/jobs/system.js';
import type { CronJob } from '../../src/jobs/types.js';
import type { Log } from '../../src/log.js';

const quiet: Log = () => {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Moves the fake clock in poll-sized steps, giving handlers real time to finish between steps. */
async function advance(clock: TestClock, ms: number, step = 2_000) {
  for (let done = 0; done < ms; done += step) {
    await clock.tick(Math.min(step, ms - done));
    await sleep(20);
  }
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(50);
  }
}

describe('cron jobs with pg-boss', () => {
  let db: TestDatabase;
  /** The jobs' own pool, on the app_rw login as in Compose; `db.pool` (owner) only seeds and checks. */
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

  const startWorker = async (clock: TestClock, name: string) => {
    // As the worker runs in Compose: the app_rw login, pg-boss in the schema it owns (nuoikenh#78, AC4).
    const boss = new PgBoss({ connectionString: db.runtimeUrl, ...bossStorage, clock, instanceName: name, max: 3 });
    boss.on('error', (error) => console.error(name, error));
    await boss.start();
    bosses.push(boss);
    return boss;
  };

  it('a cron job registered by two workers runs once per minute', async () => {
    const clock = new TestClock('2026-12-07T10:00:30Z');
    const runs: Array<{ worker: string; at: string }> = [];
    const counted = (worker: string): CronJob => ({
      ...cronCheckJob,
      async run(ctx) {
        const out = await cronCheckJob.run(ctx);
        runs.push({ worker, at: ctx.now().toISOString() });
        return out;
      },
    });
    const now = () => new Date(clock.now());
    for (const worker of ['worker-a', 'worker-b']) {
      const boss = await startWorker(clock, worker);
      await registerCronJobs(boss, [counted(worker)], { db: rw, log: quiet }, now);
    }

    await advance(clock, 40_000); // past 10:01:00
    await until(() => runs.length >= 1);
    await advance(clock, 10_000); // give a second send or a second worker every chance
    await sleep(300);
    expect(runs).toHaveLength(1);

    await advance(clock, 60_000); // past 10:02:00
    await until(() => runs.length >= 2);
    await advance(clock, 10_000);
    await sleep(300);
    expect(runs).toHaveLength(2);

    const sent = await db.pool.query(`select count(*)::int as n from pgboss.job where name = 'system.cron_check'`);
    expect(sent.rows[0]).toEqual({ n: 2 });
  });

  it('retention.audit deletes on the worker clock and returns the count', async () => {
    const clock = new TestClock(Date.now());
    const boss = await startWorker(clock, 'worker-r');
    const job = toCronJob(retentionAudit);
    await registerCronJobs(boss, [job], { db: rw, log: quiet }, () => new Date(clock.now()));

    // A row 25 months old on the fake clock, plus one a month old.
    const month = 31 * 86_400_000;
    await db.pool.query(
      `insert into audit_log (occurred_at, actor_kind, actor, action, subject_type) values ($1, 'system', 'test', 'old', 'x'), ($2, 'system', 'test', 'new', 'x')`,
      [new Date(clock.now() - 25 * month), new Date(clock.now() - month)],
    );
    const id = await boss.send(job.name, {});
    expect(id).toBeTruthy();
    await advance(clock, 4_000);
    await until(async () => (await boss.getJobById(job.name, id!))?.state === 'completed');
    const done = await boss.getJobById(job.name, id!);
    expect(done?.output).toMatchObject({ deleted: 1 });
    const left = await db.pool.query(`select action from audit_log where actor = 'test'`);
    expect(left.rows).toEqual([{ action: 'new' }]);
  });
});
