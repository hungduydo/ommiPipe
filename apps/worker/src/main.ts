import * as Sentry from '@sentry/node';
import { checkDatabase, createPool } from '@nuoikenh/db';
import { createHealthServer, evaluateHealth, type Heartbeat } from './health.js';
import { loadWorkerEnv } from './env.js';

// Jobs (pg-boss) arrive in nuoikenh#71. Until then the worker only keeps a heartbeat against
// the database so Compose can tell whether it is alive.
const env = loadWorkerEnv();
const log = (level: 'info' | 'warn' | 'error', msg: string, extra: object = {}) =>
  console[level](JSON.stringify({ level, time: new Date().toISOString(), service: 'worker', msg, ...extra }));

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

const shutdown = async (signal: string) => {
  log('info', 'shutting down', { signal });
  clearInterval(timer);
  server.close();
  await pool.end();
  await Sentry.flush(2000);
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

log('info', 'worker ready', { healthPort: env.HEALTH_PORT, adaptersMode: env.ADAPTERS_MODE });
