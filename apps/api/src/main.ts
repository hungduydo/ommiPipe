import * as Sentry from '@sentry/node';
import { checkDatabase, createPool } from '@nuoikenh/db';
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
