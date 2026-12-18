import type { PgBoss } from 'pg-boss';
import type { JobContext, CronJob } from './types.js';
import { cronCheckJob } from './system.js';
import { retentionJobs, toCronJob } from './retention.js';
import { schedulePlanJob } from './schedule.js';

/** Every cron job the worker runs. */
export const cronJobs: CronJob[] = [cronCheckJob, schedulePlanJob, ...retentionJobs.map(toCronJob)];

/**
 * Creates each job's queue, schedules it and starts a handler. Safe to run on every worker at
 * start: the queue and the schedule are upserts, and pg-boss sends one job per cron occurrence
 * (its singleton key per occurrence), however many workers have scheduled it. The queue policy
 * `singleton` also keeps a second run of the same job from starting while one is active.
 */
export async function registerCronJobs(boss: PgBoss, jobs: CronJob[], ctx: Omit<JobContext, 'now'>, now: () => Date): Promise<void> {
  for (const job of jobs) {
    await boss.createQueue(job.name, { policy: 'singleton', retryLimit: 2, retryDelay: 60, retryBackoff: true });
    await boss.schedule(job.name, job.cron, null, { tz: 'UTC' });
    await boss.work(job.name, async ([pending]) => {
      try {
        return await job.run({ ...ctx, now });
      } catch (error) {
        ctx.log('error', 'job failed', { job: job.name, id: pending?.id, err: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    });
  }
}
