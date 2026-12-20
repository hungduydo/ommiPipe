import * as Sentry from '@sentry/node';
import type { Log } from './log.js';

// The worker's only calls to Sentry (nuoikenh#97, TL design): a job that failed or escalated goes
// through reportJobFailure, an error that belongs to no job through reportWorkerError. Both tag
// `service: worker`, so the owner's alert rule matches either. Without a DSN Sentry is not initialised
// and these send nothing; the callers still log. A test checks no other file calls Sentry.

/**
 * Reports a failed or escalated job run (nuoikenh#80, AC6), tagged with the job name and any context
 * (for example the attempt id), with the pg-boss job id as extra data.
 */
export function reportJobFailure(job: string, jobId: string | undefined, error: unknown, context: Record<string, string> = {}): void {
  Sentry.captureException(error, { tags: { ...context, service: 'worker', job }, extra: { jobId } });
}

/** Reports and logs an error that belongs to no job, such as pg-boss's own `error` event. */
export function reportWorkerError(source: string, error: unknown, log: Log): void {
  log('error', `${source} error`, { source, err: error instanceof Error ? error.message : String(error) });
  Sentry.captureException(error, { tags: { service: 'worker', source } });
}

/**
 * `ReconcileDeps.report` in the worker: a reconcile escalation (an attempt still uncertain, a deletion
 * still unclear) is a job failure. The context carries the job name and the pg-boss job id
 * (registerReconcile adds it); the rest (attempt or publication id, channel id) become tags.
 */
export function reportReconcileEscalation(error: Error, context: Record<string, string>): void {
  const { job = 'unknown', jobId, ...rest } = context;
  reportJobFailure(job, jobId, error, rest);
}

/** Sends pg-boss's `error` events to reportWorkerError. */
export function watchBossErrors(boss: { on(event: 'error', listener: (error: Error) => void): unknown }, log: Log): void {
  boss.on('error', (error) => reportWorkerError('pg-boss', error, log));
}

/** Logs once at start when error reporting is off, so a missing SENTRY_DSN is visible. */
export function logErrorReportingState(log: Log, enabled: boolean = Sentry.isInitialized()): void {
  if (!enabled) log('warn', 'error reporting off (no SENTRY_DSN)');
}
