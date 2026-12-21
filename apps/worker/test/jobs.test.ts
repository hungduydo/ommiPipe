import * as Sentry from '@sentry/node';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadWorkerEnv } from '../src/env.js';
import { logErrorReportingState, reportWorkerError, watchBossErrors } from '../src/error-reporting.js';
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

  it('the worker runs the sample cron job, schedule.plan and every retention job', () => {
    expect(cronJobs.map((j) => [j.name, j.cron])).toEqual([
      ['system.cron_check', '* * * * *'],
      // Sweeps every 5 minutes; each channel is planned once per local day from 00:05 (nuoikenh#85).
      ['schedule.plan', '*/5 * * * *'],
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

describe('error reporting (nuoikenh#80, AC6)', () => {
  // A stub transport records what would be sent to Sentry; nothing leaves the machine.
  const sent: Array<{ type: string; job?: string; source?: string; service?: string; message?: string }> = [];
  beforeAll(() => {
    Sentry.init({
      dsn: 'https://public@sentry.invalid/1',
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope) => {
          for (const [header, payload] of envelope[1]) {
            const event = payload as { tags?: Record<string, string>; exception?: { values?: Array<{ value?: string }> } };
            sent.push({ type: String(header.type), job: event.tags?.job, source: event.tags?.source, service: event.tags?.service, message: event.exception?.values?.[0]?.value });
          }
          return {};
        },
        flush: async () => true,
      }),
    });
  });
  afterAll(async () => {
    await Sentry.close();
  });

  it('a failed retention run reaches Sentry with the job name and the error, and is still logged and rethrown', async () => {
    const handlers = new Map<string, (jobs: Array<{ id: string }>) => Promise<unknown>>();
    const boss = {
      createQueue: vi.fn(async () => {}),
      schedule: vi.fn(async () => {}),
      work: vi.fn(async (name: string, handler: (jobs: Array<{ id: string }>) => Promise<unknown>) => void handlers.set(name, handler)),
    };
    const log = vi.fn<Log>();
    const refused = new Error('policy retention.audit_months is 1, under the 24-month minimum (NFR row 11)');
    const job = toCronJob({ name: 'retention.audit', cron: '17 3 * * *', purge: vi.fn<RetentionJob['purge']>().mockRejectedValue(refused) });
    await registerCronJobs(boss as unknown as PgBoss, [job], { db, log }, () => at);

    await expect(handlers.get('retention.audit')!([{ id: 'j3' }])).rejects.toBe(refused);
    await Sentry.flush(2000);

    expect(sent).toContainEqual({ type: 'event', job: 'retention.audit', source: undefined, service: 'worker', message: refused.message });
    expect(log).toHaveBeenCalledWith('error', 'job failed', { job: 'retention.audit', id: 'j3', err: refused.message });
  });

  it("a pg-boss 'error' event reaches reportWorkerError once: one Sentry event tagged source pg-boss, one log line (nuoikenh#97)", async () => {
    const boss = new EventEmitter();
    const log = vi.fn<Log>();
    watchBossErrors(boss, log);
    const before = sent.length;
    boss.emit('error', new Error('connection terminated'));
    await Sentry.flush(2000);
    expect(sent.slice(before)).toEqual([{ type: 'event', job: undefined, source: 'pg-boss', service: 'worker', message: 'connection terminated' }]);
    expect(log).toHaveBeenCalledExactlyOnceWith('error', 'pg-boss error', { source: 'pg-boss', err: 'connection terminated' });
  });

  it('reportWorkerError logs a non-Error value as text', () => {
    const log = vi.fn<Log>();
    reportWorkerError('supervisor', 'gone', log);
    expect(log).toHaveBeenCalledExactlyOnceWith('error', 'supervisor error', { source: 'supervisor', err: 'gone' });
  });

  it('AC2: only error-reporting.ts calls Sentry.captureException or captureMessage; no exceptions (nuoikenh#97)', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|js|mjs)$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    const callers = files.filter((f) => /\bcapture(Exception|Message)\s*\(/.test(readFileSync(join(src, f), 'utf8'))).map((f) => relative(src, join(src, f)));
    expect(callers).toEqual(['error-reporting.ts']);
  });

  it('logs once at start when no DSN is set, and stays quiet when reporting is on', () => {
    const log = vi.fn<Log>();
    logErrorReportingState(log, false);
    expect(log).toHaveBeenCalledExactlyOnceWith('warn', 'error reporting off (no SENTRY_DSN)');
    log.mockClear();
    logErrorReportingState(log, true);
    expect(log).not.toHaveBeenCalled();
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
