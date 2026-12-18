import { createHmac } from 'node:crypto';
import { REQUIRED_SCOPES, type OAuthPlatform } from '@nuoikenh/domain';

/**
 * Meta OAuth for Facebook Pages and Threads (nuoikenh#86, design #61 §3). Each provider builds the
 * authorize URL, exchanges the code for long-lived tokens and checks or refreshes a stored token.
 * Base URLs and the API version come from config, so the tests point them at a fake provider; the
 * real round trip is the owner's smoke test (#68).
 *
 * Tokens are never put in a URL we build when the API accepts them elsewhere, and never in an error
 * message: errors carry the HTTP status and Meta's error code only.
 */

export interface ConnectedAccount {
  externalAccountId: string;
  displayName: string;
  token: string;
  /** Null for a token that does not expire (a Page token from a long-lived user token). */
  expiresAt: Date | null;
}

export interface OAuthResult {
  accounts: ConnectedAccount[];
  grantedScopes: string[];
}

export type TokenCheck = { ok: true } | { ok: false; reason: string };

export interface OAuthProvider {
  readonly platform: OAuthPlatform;
  authorizeUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<OAuthResult>;
  /** `ok: false` only when the platform says the token is invalid or revoked; anything else throws. */
  checkToken(token: string): Promise<TokenCheck>;
  /** Present when the platform refreshes long-lived tokens (Threads). */
  refreshToken?(token: string): Promise<{ token: string; expiresAt: Date | null }>;
}

export class OAuthProviderError extends Error {
  constructor(
    public readonly platform: OAuthPlatform,
    public readonly step: string,
    public readonly status: number,
    public readonly code?: number,
  ) {
    super(`${platform} ${step} failed: HTTP ${status}${code === undefined ? '' : `, Meta error ${code}`}`);
    this.name = 'OAuthProviderError';
  }
}

/** Meta's error code for an expired, revoked or otherwise invalid token. */
const INVALID_TOKEN = 190;
const TIMEOUT_MS = 30_000;

type Json = Record<string, unknown>;

async function request(platform: OAuthPlatform, step: string, url: string, init: RequestInit = {}): Promise<Json> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) {
    const code = (body.error as { code?: unknown } | undefined)?.code;
    throw new OAuthProviderError(platform, step, res.status, typeof code === 'number' ? code : undefined);
  }
  return body;
}

const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const expiry = (expiresIn: unknown, now: Date) => (typeof expiresIn === 'number' ? new Date(now.getTime() + expiresIn * 1000) : null);
const str = (value: unknown, what: string) => {
  if (typeof value !== 'string' || value === '') throw new Error(`unexpected response: no ${what}`);
  return value;
};

export interface FacebookConfig {
  appId: string;
  appSecret: string;
  graphVersion: string;
  dialogBase?: string;
  graphBase?: string;
  now?: () => Date;
}

/** Facebook Login → long-lived user token → `/me/accounts` → one Page token per granted Page. */
export function facebookProvider(config: FacebookConfig): OAuthProvider {
  const dialog = `${config.dialogBase ?? 'https://www.facebook.com'}/${config.graphVersion}`;
  const graph = `${config.graphBase ?? 'https://graph.facebook.com'}/${config.graphVersion}`;
  const proof = (token: string) => createHmac('sha256', config.appSecret).update(token).digest('hex');
  const get = (step: string, path: string, token: string) =>
    request('facebook', step, `${graph}${path}${path.includes('?') ? '&' : '?'}appsecret_proof=${proof(token)}`, bearer(token));

  return {
    platform: 'facebook',
    authorizeUrl: ({ state, redirectUri }) =>
      `${dialog}/dialog/oauth?${new URLSearchParams({
        client_id: config.appId,
        redirect_uri: redirectUri,
        state,
        response_type: 'code',
        scope: REQUIRED_SCOPES.facebook.join(','),
      })}`,

    async exchangeCode({ code, redirectUri }) {
      const short = await request('facebook', 'code exchange', `${graph}/oauth/access_token`, form({
        client_id: config.appId,
        client_secret: config.appSecret,
        redirect_uri: redirectUri,
        code,
      }));
      const long = await request('facebook', 'long-lived exchange', `${graph}/oauth/access_token`, form({
        grant_type: 'fb_exchange_token',
        client_id: config.appId,
        client_secret: config.appSecret,
        fb_exchange_token: str(short.access_token, 'access_token'),
      }));
      const userToken = str(long.access_token, 'access_token');
      const permissions = (await get('permissions', '/me/permissions', userToken)).data as Array<{ permission: string; status: string }> | undefined;
      const pages = (await get('pages', '/me/accounts?fields=id,name,access_token', userToken)).data as Array<Json> | undefined;
      return {
        grantedScopes: (permissions ?? []).filter((p) => p.status === 'granted').map((p) => p.permission),
        accounts: (pages ?? []).map((page) => ({
          externalAccountId: str(page.id, 'page id'),
          displayName: str(page.name, 'page name'),
          token: str(page.access_token, 'page token'),
          expiresAt: null,
        })),
      };
    },

    async checkToken(token) {
      try {
        await get('token check', '/me?fields=id', token);
        return { ok: true };
      } catch (error) {
        if (error instanceof OAuthProviderError && error.code === INVALID_TOKEN) return { ok: false, reason: 'token_invalid' };
        throw error;
      }
    },
  };
}

export interface ThreadsConfig {
  appId: string;
  appSecret: string;
  apiVersion: string;
  authBase?: string;
  graphBase?: string;
  now?: () => Date;
}

/** Threads OAuth → short-lived token → long-lived token (60 days), refreshed from day 50. */
export function threadsProvider(config: ThreadsConfig): OAuthProvider {
  const auth = config.authBase ?? 'https://threads.net';
  const root = config.graphBase ?? 'https://graph.threads.net';
  const graph = `${root}/${config.apiVersion}`;
  const now = config.now ?? (() => new Date());

  return {
    platform: 'threads',
    authorizeUrl: ({ state, redirectUri }) =>
      `${auth}/oauth/authorize?${new URLSearchParams({
        client_id: config.appId,
        redirect_uri: redirectUri,
        scope: REQUIRED_SCOPES.threads.join(','),
        response_type: 'code',
        state,
      })}`,

    async exchangeCode({ code, redirectUri }) {
      const short = await request('threads', 'code exchange', `${root}/oauth/access_token`, form({
        client_id: config.appId,
        client_secret: config.appSecret,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
      }));
      // Meta documents the long-lived exchange as a GET with the secret and token as parameters.
      const long = await request(
        'threads',
        'long-lived exchange',
        `${root}/access_token?${new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: config.appSecret, access_token: str(short.access_token, 'access_token') })}`,
      );
      const token = str(long.access_token, 'access_token');
      const me = await request('threads', 'profile', `${graph}/me?fields=id,username`, bearer(token));
      // debug_token names the token it inspects in the query (Meta's API); nothing here logs URLs.
      const debug = await request('threads', 'scopes', `${graph}/debug_token?${new URLSearchParams({ input_token: token })}`, bearer(token));
      return {
        grantedScopes: ((debug.data as { scopes?: unknown } | undefined)?.scopes as string[] | undefined) ?? [],
        accounts: [{ externalAccountId: str(me.id, 'user id'), displayName: str(me.username, 'username'), token, expiresAt: expiry(long.expires_in, now()) }],
      };
    },

    async checkToken(token) {
      try {
        await request('threads', 'token check', `${graph}/me?fields=id`, bearer(token));
        return { ok: true };
      } catch (error) {
        if (error instanceof OAuthProviderError && error.code === INVALID_TOKEN) return { ok: false, reason: 'token_invalid' };
        throw error;
      }
    },

    async refreshToken(token) {
      const res = await request('threads', 'refresh', `${root}/refresh_access_token?grant_type=th_refresh_token`, bearer(token));
      return { token: str(res.access_token, 'access_token'), expiresAt: expiry(res.expires_in, now()) };
    },
  };
}
