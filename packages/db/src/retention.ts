import type { SqlClient } from './sql.js';

/**
 * Deletes audit_log rows past `retention.audit_months` that no active legal hold covers, logs the
 * count in audit_log and returns it. `now` is the fake clock in tests; production passes the time
 * the job runs. Postgres refuses (22023) a `now` more than 5 minutes ahead of its own clock, and a
 * `retention.audit_months` under 24, and then deletes nothing.
 */
export async function purgeAuditLog(db: SqlClient, now: Date): Promise<number> {
  const { rows } = await db.query<{ deleted: number }>('select retention_audit_purge($1) as deleted', [now]);
  return rows[0]!.deleted;
}
