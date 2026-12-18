/**
 * Directus endpoint extension `/nuoikenh/api/*` (nuoikenh#87, ADR-021, deployment.md §2).
 *
 * The owner's only way into the api. It runs inside Directus, on the server:
 * - it answers 403, and never calls the api, unless the request has a signed-in Directus user with the
 *   admin role (`req.accountability`, which Directus fills from the session or access token);
 * - it calls the api over the internal network with `API_SERVICE_TOKEN` and `X-Actor` set to that
 *   user's id. Nothing the browser sends as `X-Actor`, `Authorization` or an actor field is forwarded:
 *   only the method, the path with its query and the JSON body;
 * - it hands back the api's status and body, or its redirect (OAuth `start`). The token is never in a
 *   response or a log line, and this is a server-only extension, so it is not in the app bundle.
 *
 * Plain JavaScript with no dependencies, so Directus loads it from the mounted folder without a build.
 */

/** Values published in the repository, never a valid token (same list as apps/api/src/auth.ts; a test checks). */
export const PUBLISHED_SERVICE_TOKENS = ['local-only-api-service-token-not-for-production'];

const forbidden = (res) => res.status(403).json({ error: 'forbidden', message: 'sign in to Directus as the owner' });

export function createApiProxy({ apiUrl, token, fetch: fetchImpl = globalThis.fetch, log }) {
  return async (req, res) => {
    const who = req.accountability;
    if (!who || typeof who.user !== 'string' || who.user === '' || who.admin !== true) return forbidden(res);
    if (!apiUrl || !token || PUBLISHED_SERVICE_TOKENS.includes(token)) {
      log?.error('nuoikenh api proxy: NUOIKENH_API_URL or API_SERVICE_TOKEN is not set, or the token is a published value');
      return res.status(503).json({ error: 'api_not_configured' });
    }

    const headers = { authorization: `Bearer ${token}`, 'x-actor': who.user, accept: 'application/json' };
    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined && req.body !== null) {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      headers['content-type'] = 'application/json';
    }

    let upstream;
    try {
      upstream = await fetchImpl(`${apiUrl.replace(/\/+$/, '')}${req.url.startsWith('/') ? '' : '/'}${req.url}`, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      log?.warn(`nuoikenh api proxy: api not reachable (${error?.name ?? 'error'})`);
      return res.status(502).json({ error: 'api_unreachable' });
    }

    const location = upstream.headers.get('location');
    if (upstream.status >= 300 && upstream.status < 400 && location) return res.redirect(upstream.status, location);
    const contentType = upstream.headers.get('content-type');
    res.status(upstream.status);
    if (contentType) res.type(contentType);
    return res.send(await upstream.text());
  };
}

export default {
  id: 'nuoikenh',
  handler: (router, context) => {
    router.use(
      '/api',
      createApiProxy({
        apiUrl: process.env.NUOIKENH_API_URL,
        token: process.env.API_SERVICE_TOKEN,
        log: context?.logger,
      }),
    );
  },
};
