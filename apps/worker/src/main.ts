import { hostname } from 'node:os';
import * as Sentry from '@sentry/node';
import { checkDatabase, createPool } from '@nuoikenh/db';
import { PgBoss } from 'pg-boss';
import { createHealthServer, evaluateHealth, type Heartbeat } from './health.js';
import { loadWorkerEnv } from './env.js';
import { cronJobs, registerCronJobs } from './jobs/register.js';
import { jsonLog as log } from './log.js';

// Runs the pg-boss jobs (ADR-004) and keeps a heartbeat against the database so Compose can tell
// whether it is alive. The schema is migrated by the one-shot `migrate` service before this starts.
const env = loadWorkerEnv();

const pool = createPool(env.DATABASE_URL, {
  onError: (error) => log('error', 'idle database client error', { err: error.message }),
});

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

// pg-boss keeps its own tables in the `pgboss` schema and migrates them on start.
const boss = new PgBoss({ connectionString: env.DATABASE_URL, max: 5, instanceName: `worker-${hostname()}` });
boss.on('error', (error) => {
  log('error', 'pg-boss error', { err: error.message });
  Sentry.captureException(error);
});
await boss.start();
await registerCronJobs(boss, cronJobs, { db: pool, log }, () => new Date());

const shutdown = async (signal: string) => {
  log('info', 'shutting down', { signal });
  clearInterval(timer);
  server.close();
  await boss.stop({ graceful: true, timeout: 20_000 });
  await pool.end();
  await Sentry.flush(2000);
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

log('info', 'worker ready', {
  healthPort: env.HEALTH_PORT,
  adaptersMode: env.ADAPTERS_MODE,
  jobs: cronJobs.map((job) => `${job.name} ${job.cron}`),
});
