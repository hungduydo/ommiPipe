import type { DbHealth, TransactionalDb } from '@nuoikenh/db';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { registerReviewModeRoutes } from './routes/review-mode.js';

export interface AppDeps {
  checkDb: () => Promise<DbHealth>;
  logger?: FastifyServerOptions['logger'];
  /** The app_rw pool. Without it only /healthz is served (the unit tests of the health check). */
  db?: TransactionalDb;
}

export interface HealthBody {
  status: 'ok' | 'error';
  service: 'api';
  db: 'up' | 'down';
}

export function buildApp({ checkDb, logger = false, db }: AppDeps) {
  const app = Fastify({ logger });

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

  if (db) registerReviewModeRoutes(app, db);

  return app;
}
