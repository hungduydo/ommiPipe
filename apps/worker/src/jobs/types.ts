import type { SqlClient } from '@nuoikenh/db';
import type { Log } from '../log.js';

/** What every job handler gets. `now()` comes from the pg-boss clock, so tests can fake it. */
export interface JobContext {
  db: SqlClient;
  log: Log;
  now(): Date;
}

/** A job pg-boss sends on a cron schedule. One job is sent per occurrence, however many workers run. */
export interface CronJob {
  /** Queue name, `<module>.<action>` (architecture.md §3), e.g. `retention.audit`. */
  name: string;
  /** Five-field cron expression, evaluated in UTC. */
  cron: string;
  /** Returns a small summary that pg-boss stores as the job's output. */
  run(ctx: JobContext): Promise<object>;
}
