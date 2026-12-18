import type { PgBoss } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';
import { loadWorkerEnv } from '../src/env.js';
import { cronJobs, registerCronJobs } from '../src/jobs/register.js';
import { retentionAudit, retentionJobs, toCronJob, type RetentionJob } from '../src/jobs/retention.js';
import type { CronJob, JobContext } from '../src/jobs/types.js';
import type { Log } from '../src/log.js';

const db = { query: vi.fn() } as unknown as JobContext['db'];
const at = new Date('2026-12-07T03:17:00Z');

describe('retention jobs', () => {
  it('a retention job purges as of the job clock and reports the count', async () => {
    const purge = vi.fn<RetentionJob['purge']>().mockResolvedValue(3);
    const log = vi.fn<Log>();
    const job = toCronJob({ name: 'retention.test', cron: '0 3 * * *', purge });
    await expect(job.run({ db, log, now: () => at })).resolves.toEqual({ deleted: 3, now: '2026-12-07T03:17:00.000Z' });
    expect(purge).toHaveBeenCalledWith(db, at);
    expect(log).toHaveBeenCalledWith('info', 'retention job done', { job: 'retention.test', deleted: 3, now: '2026-12-07T03:17:00.000Z' });
  });

  it('retention.audit runs daily after the backup', () => {
    expect(retentionAudit).toMatchObject({ name: 'retention.audit', cron: '17 3 * * *' });
    expect(retentionJobs.map((j) => j.name)).toEqual(['retention.audit']);
  });

  it('the worker runs the sample cron job and every retention job', () => {
    expect(cronJobs.map((j) => [j.name, j.cron])).toEqual([
      ['system.cron_check', '* * * * *'],
      ['retention.audit', '17 3 * * *'],
    ]);
  });
});

describe('registerCronJobs', () => {
  const fakeBoss = () => {
    const handlers = new Map<string, (jobs: Array<{ id: string }>) => Promise<unknown>>();
    const boss = {
      createQueue: vi.fn(async () => {}),
      schedule: vi.fn(async () => {}),
      work: vi.fn(async (name: string, handler: (jobs: Array<{ id: string }>) => Promise<unknown>) => {
        handlers.set(name, handler);
        return 'worker-id';
      }),
    };
    return { boss, handlers };
  };

  it('creates a singleton queue, schedules it in UTC and starts a handler for each job', async () => {
    const { boss } = fakeBoss();
    const job: CronJob = { name: 'system.x', cron: '*/5 * * * *', run: async () => ({}) };
    await registerCronJobs(boss as unknown as PgBoss, [job], { db, log: vi.fn() }, () => at);
    expect(boss.createQueue).toHaveBeenCalledWith('system.x', expect.objectContaining({ policy: 'singleton' }));
    expect(boss.schedule).toHaveBeenCalledWith('system.x', '*/5 * * * *', null, { tz: 'UTC' });
    expect(boss.work).toHaveBeenCalledWith('system.x', expect.any(Function));
  });

  it('a handler runs the job with the clock and returns its summary', async () => {
    const { boss, handlers } = fakeBoss();
    const run = vi.fn<CronJob['run']>().mockResolvedValue({ ok: true });
    await registerCronJobs(boss as unknown as PgBoss, [{ name: 'system.y', cron: '* * * * *', run }], { db, log: vi.fn() }, () => at);
    await expect(handlers.get('system.y')!([{ id: 'j1' }])).resolves.toEqual({ ok: true });
    expect(run.mock.calls[0]![0].now()).toBe(at);
  });

  it('a failing job is logged and rethrown, so pg-boss retries it', async () => {
    const { boss, handlers } = fakeBoss();
    const log = vi.fn<Log>();
    const run = vi.fn<CronJob['run']>().mockRejectedValue(new Error('db gone'));
    await registerCronJobs(boss as unknown as PgBoss, [{ name: 'system.z', cron: '* * * * *', run }], { db, log }, () => at);
    await expect(handlers.get('system.z')!([{ id: 'j2' }])).rejects.toThrow('db gone');
    expect(log).toHaveBeenCalledWith('error', 'job failed', { job: 'system.z', id: 'j2', err: 'db gone' });
  });
});

describe('worker env for the token jobs (nuoikenh#86)', () => {
  const DATABASE_URL = 'postgres://app_rw:x@localhost:5432/nuoikenh';
  const CONNECTOR_DATABASE_URL = 'postgres://connector_rw:x@localhost:5432/nuoikenh';
  const TOKEN_KEK = Buffer.alloc(32, 7).toString('base64');

  it('production needs TOKEN_KEK and CONNECTOR_DATABASE_URL', () => {
    expect(() => loadWorkerEnv({ DATABASE_URL, NODE_ENV: 'production' })).toThrow(/TOKEN_KEK[\s\S]*CONNECTOR_DATABASE_URL/);
    expect(loadWorkerEnv({ DATABASE_URL, NODE_ENV: 'production', TOKEN_KEK, CONNECTOR_DATABASE_URL })).toMatchObject({ CONNECTOR_DATABASE_URL });
  });

  it('outside production both are optional, and an app id still needs its secret', () => {
    expect(loadWorkerEnv({ DATABASE_URL }).CONNECTOR_DATABASE_URL).toBeUndefined();
    expect(() => loadWorkerEnv({ DATABASE_URL, THREADS_APP_ID: '1' })).toThrow(/THREADS_APP_SECRET/);
    expect(() => loadWorkerEnv({ DATABASE_URL, CONNECTOR_DATABASE_URL: 'http://x' })).toThrow(/CONNECTOR_DATABASE_URL/);
  });
});
