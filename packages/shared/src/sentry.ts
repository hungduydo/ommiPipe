import * as Sentry from '@sentry/node';

export interface SentryOptions {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
  service: 'api' | 'worker';
  tracesSampleRate?: number;
}

/**
 * Starts Sentry (free plan, ADR-011) when a DSN is set. Without a DSN nothing is sent,
 * which is the default for local runs. Returns whether Sentry was started.
 */
export function initSentry(options: SentryOptions): boolean {
  if (!options.dsn) return false;
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    ...(options.release ? { release: options.release } : {}),
    tracesSampleRate: options.tracesSampleRate ?? 0.1,
    initialScope: { tags: { service: options.service } },
  });
  return true;
}
