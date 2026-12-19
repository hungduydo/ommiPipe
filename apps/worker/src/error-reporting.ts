import * as Sentry from '@sentry/node';
import type { Log } from './log.js';

/**
 * Reports a failed job run to Sentry (nuoikenh#80, AC6), tagged with the job name, so a retention
 * job that stops (for example on a refused period) is seen, not only logged. Without a DSN Sentry is
 * not initialised and this does nothing; the failure is still logged by the caller.
 */
export function reportJobFailure(job: string, jobId: string | undefined, error: unknown): void {
  Sentry.captureException(error, { tags: { job }, extra: { jobId } });
}

/** Logs once at start when error reporting is off, so a missing SENTRY_DSN is visible. */
export function logErrorReportingState(log: Log, enabled: boolean = Sentry.isInitialized()): void {
  if (!enabled) log('warn', 'error reporting off (no SENTRY_DSN)');
}
