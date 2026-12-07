import { purgeAuditLog, type SqlClient } from '@nuoikenh/db';
import type { CronJob } from './types.js';

/**
 * The retention-job framework (NFR rows 1, 11, 13, 14). A retention job deletes what has passed its
 * retention period as of `now`, logs the deletion in audit_log itself, and returns the count. The
 * job runs it on a daily cron; `now` is the pg-boss clock, so a test drives it with a fake clock.
 * Further jobs (`retention.metrics`, `retention.commenters`, `retention.excerpts`,
 * `seed.dispose_evidence`) are added to `retentionJobs` by the cards that own their tables.
 */
export interface RetentionJob {
  name: `retention.${string}` | `seed.${string}`;
  cron: string;
  purge(db: SqlClient, now: Date): Promise<number>;
}

export const toCronJob = (job: RetentionJob): CronJob => ({
  name: job.name,
  cron: job.cron,
  async run({ db, log, now }) {
    const at = now();
    const deleted = await job.purge(db, at);
    log('info', 'retention job done', { job: job.name, deleted, now: at.toISOString() });
    return { deleted, now: at.toISOString() };
  },
});

/** NFR row 11: audit_log rows older than `retention.audit_months` with no active legal hold. */
export const retentionAudit: RetentionJob = {
  name: 'retention.audit',
  cron: '17 3 * * *', // daily at 03:17 UTC, after the 02:00 backup
  purge: purgeAuditLog,
};

export const retentionJobs: RetentionJob[] = [retentionAudit];
