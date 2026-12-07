// Loaded with `node --import` before main.ts so Sentry can instrument Fastify and pg.
import { initSentry } from '@nuoikenh/shared';

initSentry({
  dsn: process.env.SENTRY_DSN || undefined,
  environment: process.env.SENTRY_ENVIRONMENT || 'local',
  release: process.env.RELEASE || undefined,
  service: 'api',
});
