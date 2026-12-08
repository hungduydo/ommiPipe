import * as Sentry from '@sentry/node';
import { checkDatabase, createPool, DatabaseLoginError, verifyDatabaseLogin } from '@nuoikenh/db';
import { buildApp } from './app.js';
import { loadApiEnv } from './env.js';

const env = loadApiEnv();
const app = buildApp({
  logger: { level: env.LOG_LEVEL },
  checkDb: () => checkDatabase(pool),
});
const pool = createPool(env.DATABASE_URL, {
  // Log the reason only: the pg error carries the whole client object.
  onError: (error) =>
    app.log.error({ reason: error.message, code: (error as { code?: string }).code }, 'idle database client error'),
});
Sentry.setupFastifyErrorHandler(app);

// A refused login (missing role, wrong password) or, in production, the owner role stops the api
// here: it never falls back to another role (nuoikenh#78, AC5).
try {
  const login = await verifyDatabaseLogin(pool, { restricted: env.NODE_ENV === 'production' });
  app.log.info({ user: login?.user ?? 'unknown: database not reachable yet' }, 'database login');
} catch (error) {
  if (!(error instanceof DatabaseLoginError)) throw error;
  app.log.error({ code: error.code }, error.message);
  await pool.end();
  process.exit(1);
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await pool.end();
  await Sentry.flush(2000);
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: env.HOST, port: env.PORT });
app.log.info({ adaptersMode: env.ADAPTERS_MODE }, 'api ready');
