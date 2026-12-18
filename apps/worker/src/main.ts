import { hostname } from 'node:os';
import * as Sentry from '@sentry/node';
import { facebookProvider, threadsProvider } from '@nuoikenh/adapters';
import { checkDatabase, CONNECTOR_ROLE, createPool, DatabaseLoginError, parseTokenKey, TokenKeyError, waitForDatabaseLogin } from '@nuoikenh/db';
import { PgBoss } from 'pg-boss';
import { bossStorage } from './boss.js';
import { createHealthServer, evaluateHealth, type Heartbeat } from './health.js';
import { loadWorkerEnv } from './env.js';
import { logErrorReportingState } from './error-reporting.js';
import { RECONCILE_QUEUE, registerReconcile, unconfiguredLookup } from './jobs/reconcile.js';
import { cronJobs, registerCronJobs } from './jobs/register.js';
import { tokenJobs } from './jobs/tokens.js';
import type { CronJob } from './jobs/types.js';
import { jsonLog as log } from './log.js';

// Runs the pg-boss jobs (ADR-004) and keeps a heartbeat against the database so Compose can tell
// whether it is alive. The schema is migrated by the one-shot `migrate` service before this starts.
const env = loadWorkerEnv();
logErrorReportingState(log);

const pool = createPool(env.DATABASE_URL, {
  onError: (error) => log('error', 'idle database client error', { err: error.message }),
});

// Nothing uses the pool before the login is verified (nuoikenh#78, AC5). A refused login, the
// owner role in production, or no database within 60 s stops the worker; Compose restarts it.
try {
  const login = await waitForDatabaseLogin(pool, {
    restricted: env.NODE_ENV === 'production',
    onRetry: (attempt, delayMs) => log('warn', 'database not reachable, login not verified yet', { attempt, delayMs }),
  });
  log('info', 'database login', { user: login.user });
} catch (error) {
  if (!(error instanceof DatabaseLoginError)) throw error;
  log('error', error.message, { code: error.code });
  await pool.end();
  process.exit(1);
}

// The token jobs (nuoikenh#86): on the connector_rw login, with TOKEN_KEK. Production requires both
// (the env check); elsewhere the jobs are off without them. A bad key or login stops the worker.
let connectorPool: ReturnType<typeof createPool> | undefined;
let jobs: CronJob[] = cronJobs;
if (env.TOKEN_KEK && env.CONNECTOR_DATABASE_URL) {
  try {
    const kek = parseTokenKey(env.TOKEN_KEK);
    connectorPool = createPool(env.CONNECTOR_DATABASE_URL, {
      onError: (error) => log('error', 'idle connector database client error', { err: error.message }),
    });
    const login = await waitForDatabaseLogin(connectorPool, { restricted: env.NODE_ENV === 'production' });
    if (env.NODE_ENV === 'production' && login.user !== CONNECTOR_ROLE) {
      throw new DatabaseLoginError(`CONNECTOR_DATABASE_URL logs in as ${login.user}; set it to the ${CONNECTOR_ROLE} login`, 'wrong_role');
    }
    log('info', 'connector database login', { user: login.user });
    jobs = [
      ...cronJobs,
      ...tokenJobs({
        db: connectorPool,
        keys: [kek],
        providers: {
          ...(env.META_APP_ID && env.META_APP_SECRET
            ? { facebook: facebookProvider({ appId: env.META_APP_ID, appSecret: env.META_APP_SECRET, graphVersion: env.META_GRAPH_VERSION }) }
            : {}),
          ...(env.THREADS_APP_ID && env.THREADS_APP_SECRET
            ? { threads: threadsProvider({ appId: env.THREADS_APP_ID, appSecret: env.THREADS_APP_SECRET, apiVersion: env.THREADS_API_VERSION }) }
            : {}),
        },
      }),
    ];
  } catch (error) {
    if (!(error instanceof DatabaseLoginError) && !(error instanceof TokenKeyError)) throw error;
    log('error', error.message, error instanceof DatabaseLoginError ? { code: error.code } : {});
    await Promise.all([pool.end(), connectorPool?.end()]);
    process.exit(1);
  }
} else {
  log('info', 'token jobs off: TOKEN_KEK or CONNECTOR_DATABASE_URL is not set');
}

let last: Heartbeat | undefined;
const beat = async () => {
  const db = await checkDatabase(pool);
  if (db.status === 'down' && last?.db.status !== 'down') log('warn', 'database down', { reason: db.error });
  if (db.status === 'up' && last?.db.status === 'down') log('info', 'database back up');
  last = { at: Date.now(), db };
};

await beat();
const timer = setInterval(() => void beat(), env.HEARTBEAT_INTERVAL_MS);
const server = createHealthServer(() => evaluateHealth(last, Date.now(), env.HEARTBEAT_INTERVAL_MS * 3));
server.listen(env.HEALTH_PORT);

// pg-boss keeps its own tables in the `pgboss` schema and migrates them on start (see bossStorage).
const boss = new PgBoss({ connectionString: env.DATABASE_URL, ...bossStorage, max: 5, instanceName: `worker-${hostname()}` });
boss.on('error', (error) => {
  log('error', 'pg-boss error', { err: error.message });
  Sentry.captureException(error);
});
await boss.start();
await registerCronJobs(boss, jobs, { db: pool, log }, () => new Date());
await registerReconcile(boss, {
  pool,
  lookup: unconfiguredLookup,
  log,
  report: (error, context) => Sentry.captureException(error, { tags: context }),
  delaysSeconds: env.RECONCILE_DELAYS_SECONDS,
  now: () => new Date(),
});

const shutdown = async (signal: string) => {
  log('info', 'shutting down', { signal });
  clearInterval(timer);
  server.close();
  await boss.stop({ graceful: true, timeout: 20_000 });
  await Promise.all([pool.end(), connectorPool?.end()]);
  await Sentry.flush(2000);
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

log('info', 'worker ready', {
  healthPort: env.HEALTH_PORT,
  adaptersMode: env.ADAPTERS_MODE,
  jobs: jobs.map((job) => `${job.name} ${job.cron}`),
  queues: [RECONCILE_QUEUE],
  reconcileDelaysSeconds: env.RECONCILE_DELAYS_SECONDS,
});
