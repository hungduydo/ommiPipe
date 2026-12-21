import { OAuthProviderError, type OAuthProvider } from '@nuoikenh/adapters';
import { connectChannel, isKnownTimezone, recordChannelConnected, releaseTokenHolds, storeToken, UnknownNicheError, useOAuthState, type SqlClient, type TokenKey } from '@nuoikenh/db';
import { isOAuthPlatform, missingScopes, oauthStartQuerySchema, type OAuthPlatform } from '@nuoikenh/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { actorOf } from '../auth.js';
import { createState, verifyState } from '../oauth/state.js';

/**
 * Connecting a Facebook Page or a Threads account (nuoikenh#86, design #61 §1, §4).
 *
 * `GET /oauth/:platform/start?niche_id=&timezone=` sends the owner to the platform with a signed state.
 * `GET /oauth/:platform/callback` checks the state (signature, platform, expiry, then single use),
 * exchanges the code, refuses a token with fewer scopes than the channel needs, then creates or finds
 * the channel for each account and stores its token, envelope-encrypted. Nothing is written for a bad
 * state, a refused login, a provider error or missing scopes. Token values, the code and the state
 * never reach a log line or a response.
 *
 * `start` needs the service token and an actor like every other route (nuoikenh#87, ADR-021); the
 * callback is on the allow-list, protected by the signed, single-use state alone.
 */
export interface OAuthDeps {
  /** One per platform whose Meta app is configured; a platform without one answers 503. */
  providers: Partial<Record<OAuthPlatform, OAuthProvider>>;
  kek: TokenKey;
  stateKey: Buffer;
  /** `OAUTH_REDIRECT_BASE`: the callback is `${redirectBase}/oauth/<platform>/callback`. */
  redirectBase: string;
  now?: () => Date;
}

export type OAuthErrorCode =
  | 'unknown_platform'
  | 'platform_not_configured'
  | 'invalid_request'
  | 'unknown_niche'
  | 'invalid_state'
  | 'state_reused'
  | 'oauth_denied'
  | 'provider_error'
  | 'scope_missing'
  | 'no_accounts';

export interface OAuthErrorBody {
  error: OAuthErrorCode;
  message: string;
  reasons?: string[];
  issues?: Array<{ path: string; message: string }>;
}

const fail = (reply: FastifyReply, status: number, body: OAuthErrorBody) => reply.code(status).send(body);

export function registerOAuthRoutes(app: FastifyInstance, db: SqlClient, deps: OAuthDeps) {
  const now = deps.now ?? (() => new Date());
  const redirectUri = (platform: OAuthPlatform) => `${deps.redirectBase.replace(/\/+$/, '')}/oauth/${platform}/callback`;

  /** The platform's provider, or the reply already sent (404 or 503). */
  const providerFor = (platform: string, reply: FastifyReply): OAuthProvider | FastifyReply => {
    if (!isOAuthPlatform(platform)) {
      return fail(reply, 404, { error: 'unknown_platform', message: 'only facebook and threads can be connected here' });
    }
    const provider = deps.providers[platform];
    if (!provider) return fail(reply, 503, { error: 'platform_not_configured', message: `the ${platform} app is not configured` });
    return provider;
  };
  const isProvider = (value: OAuthProvider | FastifyReply): value is OAuthProvider => 'exchangeCode' in value;

  app.get<{ Params: { platform: string } }>('/oauth/:platform/start', async (request, reply) => {
    const provider = providerFor(request.params.platform, reply);
    if (!isProvider(provider)) return provider;
    const query = oauthStartQuerySchema.safeParse(request.query ?? {});
    if (!query.success) {
      return fail(reply, 422, {
        error: 'invalid_request',
        message: 'start needs niche_id and timezone',
        issues: query.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
    }
    const { niche_id: nicheId, timezone } = query.data;
    if (!(await isKnownTimezone(db, timezone))) {
      return fail(reply, 422, { error: 'invalid_request', message: 'unknown time zone', issues: [{ path: 'timezone', message: 'Postgres does not know this time zone' }] });
    }
    const niche = await db.query(`select 1 from niches where id = $1`, [nicheId]);
    if (niche.rows.length === 0) {
      return fail(reply, 422, { error: 'unknown_niche', message: `niche ${nicheId} does not exist`, issues: [{ path: 'niche_id', message: 'no such niche' }] });
    }
    const state = createState(deps.stateKey, { platform: provider.platform, nicheId, timezone, actorId: actorOf(request).id }, now());
    return reply.redirect(provider.authorizeUrl({ state, redirectUri: redirectUri(provider.platform) }), 302);
  });

  app.get<{ Params: { platform: string }; Querystring: Record<string, string | undefined> }>('/oauth/:platform/callback', async (request, reply) => {
    const provider = providerFor(request.params.platform, reply);
    if (!isProvider(provider)) return provider;
    const { platform } = provider;
    const query = request.query ?? {};

    const checked = verifyState(deps.stateKey, query.state, platform, now());
    if (!checked.ok) {
      request.log.warn({ platform, reason: checked.reason }, 'oauth callback refused: bad state');
      return fail(reply, 400, { error: 'invalid_state', message: 'the sign-in link is not valid or has expired; start again' });
    }
    const { state } = checked;
    if (!(await useOAuthState(db, { nonce: state.nonce, platform }))) {
      request.log.warn({ platform }, 'oauth callback refused: state used before');
      return fail(reply, 400, { error: 'state_reused', message: 'this sign-in link was already used; start again' });
    }
    if (query.error || !query.code) {
      request.log.info({ platform, error: query.error ?? 'no_code' }, 'oauth callback without a code');
      return query.error
        ? fail(reply, 400, { error: 'oauth_denied', message: `${platform} did not grant access` })
        : fail(reply, 400, { error: 'invalid_request', message: 'the callback has no code' });
    }

    let result;
    try {
      result = await provider.exchangeCode({ code: query.code, redirectUri: redirectUri(platform) });
    } catch (error) {
      const detail = error instanceof OAuthProviderError ? { step: error.step, status: error.status, code: error.code } : { reason: (error as Error).name };
      request.log.error({ platform, ...detail }, 'oauth code exchange failed');
      return fail(reply, 502, { error: 'provider_error', message: `${platform} did not complete the sign-in; try again later` });
    }

    const reasons = missingScopes(platform, result.grantedScopes);
    if (reasons.length > 0) {
      request.log.info({ platform, reasons }, 'oauth callback refused: scopes missing');
      return fail(reply, 422, { error: 'scope_missing', message: 'grant every permission the channel needs, then connect again', reasons });
    }
    if (result.accounts.length === 0) {
      return fail(reply, 422, { error: 'no_accounts', message: `no ${platform === 'facebook' ? 'Page' : 'account'} was shared; pick one and connect again` });
    }

    const channels = [];
    for (const account of result.accounts) {
      try {
        const { channel, created } = await connectChannel(db, {
          platform,
          externalAccountId: account.externalAccountId,
          displayName: account.displayName,
          nicheId: state.nicheId,
          timezone: state.timezone,
        });
        await storeToken(db, { channelId: channel.id, platform, token: account.token, scopes: result.grantedScopes, expiresAt: account.expiresAt }, deps.kek);
        // Reconnecting releases the drafts a token problem held, under the review rule (TL on #94).
        await releaseTokenHolds(db, channel.id);
        await recordChannelConnected(db, { channelId: channel.id, platform, created }, { kind: 'owner', id: state.actorId });
        channels.push({ ...channel, created });
      } catch (error) {
        if (error instanceof UnknownNicheError) {
          return fail(reply, 422, { error: 'unknown_niche', message: error.message });
        }
        throw error;
      }
    }
    request.log.info({ platform, channels: channels.map((c) => ({ id: c.id, created: c.created })) }, 'channels connected');
    return { channels };
  });
}
