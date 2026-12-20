import { createHash, timingSafeEqual } from 'node:crypto';
import type { Actor } from '@nuoikenh/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * api authentication (nuoikenh#87, ADR-021, deployment.md §2): one service token, default deny.
 *
 * A root `onRequest` hook runs before routing and before any body is read. Every request outside the
 * allow-list needs `Authorization: Bearer <API_SERVICE_TOKEN>`, compared as SHA-256 digests with
 * `timingSafeEqual`; anything else is a 401 with no detail, including a path that does not exist, so a
 * scanner learns nothing. Only after the token is accepted is `X-Actor` read: the owner's Directus user
 * id, set by the Directus extension from the server-checked session. It must be a uuid; it becomes the
 * actor of every audit row the request writes. There is no switch to turn this off.
 */

/** The only routes reachable without the token: the health check and the platforms' OAuth redirects. */
export const OPEN_ROUTES: ReadonlyArray<{ method: string; url: string }> = [
  { method: 'GET', url: '/healthz' },
  { method: 'GET', url: '/oauth/:platform/callback' },
];

/**
 * Values published in this repository, so never a valid token in any mode (TL review of nuoikenh#87).
 * The first is the fallback docker-compose.yml had until then. Compose now has no fallback: the local
 * stack runs with NODE_ENV=production too, and the VPS uses the same file, so any default there would
 * reach production. The Directus extension keeps the same list (a test checks they match).
 */
export const PUBLISHED_SERVICE_TOKENS: readonly string[] = ['local-only-api-service-token-not-for-production'];

/** The token must hold at least 32 random bytes (ADR-021); measured as UTF-8 bytes of the value. */
export const MIN_TOKEN_BYTES = 32;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook on every request outside the allow-list; undefined on the open routes. */
    actor?: Actor;
  }
}

export const isOpenRoute = (method: string, url: string | undefined) =>
  url !== undefined && OPEN_ROUTES.some((route) => route.method === method && route.url === url);

/** The actor of an authenticated request. Every route outside the allow-list has one. */
export const actorOf = (request: FastifyRequest): Actor => {
  if (!request.actor) throw new Error('no actor on an authenticated request');
  return request.actor;
};

export function registerAuth(app: FastifyInstance, serviceToken: string) {
  if (Buffer.byteLength(serviceToken, 'utf8') < MIN_TOKEN_BYTES) {
    throw new Error(`API_SERVICE_TOKEN must be at least ${MIN_TOKEN_BYTES} bytes`);
  }
  if (PUBLISHED_SERVICE_TOKENS.includes(serviceToken)) throw new Error('API_SERVICE_TOKEN is a value published in the repository');
  const expected = digest(serviceToken);
  app.decorateRequest('actor', undefined);

  const refuse = (request: FastifyRequest, reply: FastifyReply, status: 400 | 401, error: string, reason: string) => {
    // Probing stays visible: route, method, source address and reason; never a header value.
    request.log.warn({ method: request.method, route: request.routeOptions.url ?? null, ip: request.ip, reason }, 'api call refused');
    if (status === 401) void reply.header('www-authenticate', 'Bearer');
    return reply.code(status).send({ error });
  };

  app.addHook('onRequest', async (request, reply) => {
    if (isOpenRoute(request.method, request.routeOptions.url)) return;

    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([^\s]+)$/.exec(header) : null;
    if (!match || !timingSafeEqual(digest(match[1]!), expected)) {
      return refuse(request, reply, 401, 'unauthorized', header === undefined ? 'no_token' : 'bad_token');
    }

    const actor = request.headers['x-actor'];
    if (actor === undefined) return refuse(request, reply, 400, 'actor_required', 'no_actor');
    if (typeof actor !== 'string' || !UUID.test(actor)) return refuse(request, reply, 400, 'invalid_actor', 'bad_actor');
    request.actor = { kind: 'owner', id: actor.toLowerCase() };
  });
}
