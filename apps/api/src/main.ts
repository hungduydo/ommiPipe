import * as Sentry from '@sentry/node';
import { facebookProvider, threadsProvider } from '@nuoikenh/adapters';
import { checkDatabase, createPool, DatabaseLoginError, parseTokenKey, TokenKeyError, waitForDatabaseLogin } from '@nuoikenh/db';
import { buildApp } from './app.js';
import { loadApiEnv } from './env.js';
import { stateKeyFrom } from './oauth/state.js';
import type { OAuthDeps } from './routes/oauth.js';

const env = loadApiEnv();

// The token key (design #61 §2): required in production (the env check), checked here before
// anything starts. Without it outside production, the OAuth routes are simply not served.
let oauth: OAuthDeps | undefined;
let oauthError: string | undefined;
if (env.TOKEN_KEK) {
  try {
    const kek = parseTokenKey(env.TOKEN_KEK);
    oauth = {
      kek,
      stateKey: stateKeyFrom(kek.key),
      redirectBase: env.OAUTH_REDIRECT_BASE ?? '',
      providers: {
        ...(env.META_APP_ID && env.META_APP_SECRET
          ? { facebook: facebookProvider({ appId: env.META_APP_ID, appSecret: env.META_APP_SECRET, graphVersion: env.META_GRAPH_VERSION }) }
          : {}),
        ...(env.THREADS_APP_ID && env.THREADS_APP_SECRET
          ? { threads: threadsProvider({ appId: env.THREADS_APP_ID, appSecret: env.THREADS_APP_SECRET, apiVersion: env.THREADS_API_VERSION }) }
          : {}),
      },
    };
  } catch (error) {
    if (!(error instanceof TokenKeyError)) throw error;
    oauthError = error.message;
  }
}

const app = buildApp({
  logger: { level: env.LOG_LEVEL },
  serviceToken: env.API_SERVICE_TOKEN,
  checkDb: () => checkDatabase(pool),
  // Read lazily: the pool is created below, and no request is served before the login is verified.
  db: { query: (text, values) => pool.query(text, values), connect: () => pool.connect() },
  oauth,
});
if (oauthError) {
  app.log.error(oauthError);
  process.exit(1);
}
const pool = createPool(env.DATABASE_URL, {
  // Log the reason only: the pg error carries the whole client object.
  onError: (error) =>
    app.log.error({ reason: error.message, code: (error as { code?: string }).code }, 'idle database client error'),
});
Sentry.setupFastifyErrorHandler(app);

// Nothing uses the pool before the login is verified (nuoikenh#78, AC5): the api does not listen
// until then. A refused login, the owner role in production, or no database within 60 s stops it.
try {
  const login = await waitForDatabaseLogin(pool, {
    restricted: env.NODE_ENV === 'production',
    onRetry: (attempt, delayMs) => app.log.warn({ attempt, delayMs }, 'database not reachable, login not verified yet'),
  });
  app.log.info({ user: login.user }, 'database login');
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
app.log.info({ adaptersMode: env.ADAPTERS_MODE, oauth: oauth ? Object.keys(oauth.providers) : 'off (no TOKEN_KEK)' }, 'api ready');
