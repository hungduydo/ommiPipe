import type { DbHealth, TransactionalDb } from '@nuoikenh/db';
import Fastify, { type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { registerAuth } from './auth.js';
import { registerActivationRoutes } from './routes/activation.js';
import { registerChannelRoutes } from './routes/channels.js';
import { registerDraftRoutes } from './routes/drafts.js';
import { registerOAuthRoutes, type OAuthDeps } from './routes/oauth.js';
import { registerReviewModeRoutes } from './routes/review-mode.js';

export interface AppDeps {
  checkDb: () => Promise<DbHealth>;
  /** `API_SERVICE_TOKEN` (nuoikenh#87, ADR-021). Required: the api has no unauthenticated mode. */
  serviceToken: string;
  logger?: FastifyServerOptions['logger'];
  /** The app_rw pool. Without it only /healthz is served (the unit tests of the health check). */
  db?: TransactionalDb;
  /** Meta OAuth (nuoikenh#86). Without it the OAuth routes are not served. Needs `db`. */
  oauth?: OAuthDeps;
  /** The clock of the activation checks and `nurtured_from` (nuoikenh#91); tests pass a fake one. */
  now?: () => Date;
}

/**
 * Request URLs are logged with every query value replaced: an OAuth callback carries the code and
 * the state there (nuoikenh#86), and no other route needs its query values in a log line.
 */
export const redactUrl = (url: string): string => {
  const at = url.indexOf('?');
  if (at < 0) return url;
  const names = [...new URLSearchParams(url.slice(at + 1)).keys()];
  return `${url.slice(0, at)}?${names.map((name) => `${encodeURIComponent(name)}=[redacted]`).join('&')}`;
};

const requestSerializer = (request: FastifyRequest) => ({
  method: request.method,
  url: redactUrl(request.url),
  host: request.host,
  remoteAddress: request.ip,
});

export interface HealthBody {
  status: 'ok' | 'error';
  service: 'api';
  db: 'up' | 'down';
}

/** A registered route, as the route-enumeration test reads them (nuoikenh#87, AC1). */
export interface RegisteredRoute {
  method: string;
  url: string;
}

export function buildApp({ checkDb, serviceToken, logger = false, db, oauth, now }: AppDeps) {
  const app = Fastify({
    logger: logger && { ...(logger === true ? {} : logger), serializers: { ...(logger === true ? {} : logger.serializers), req: requestSerializer } },
  });
  const routes: RegisteredRoute[] = [];
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) routes.push({ method, url: route.url });
  });
  app.decorate('registeredRoutes', routes);

  // Before any route: default deny for every route outside the allow-list (auth.ts).
  registerAuth(app, serviceToken);

  // 200 when the database answers, 503 otherwise. The failure reason is logged, not returned,
  // because /healthz is reachable from outside once the VPS exists (deployment.md §2).
  app.get('/healthz', async (request, reply) => {
    let db: DbHealth;
    try {
      db = await checkDb();
    } catch (error) {
      db = { status: 'down', error: error instanceof Error ? error.message : String(error) };
    }
    if (db.status === 'down') request.log.warn({ reason: db.error }, 'database health check failed');
    const body: HealthBody = { status: db.status === 'up' ? 'ok' : 'error', service: 'api', db: db.status };
    return reply.code(db.status === 'up' ? 200 : 503).send(body);
  });

  if (db) registerChannelRoutes(app, db);
  if (db) registerActivationRoutes(app, db, now);
  if (db && oauth) registerOAuthRoutes(app, db, oauth);
  if (db) registerReviewModeRoutes(app, db);
  if (db) registerDraftRoutes(app, db, now);

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Every route with its method, including the HEAD routes Fastify adds for GET. */
    registeredRoutes: RegisteredRoute[];
  }
}
