import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FacebookConfig, ThreadsConfig } from './meta-oauth.js';
import { CrawlerUnavailableError, type FetchedPage, type PageFetcher } from './sourcing/crawl4ai.js';
import type { Clock } from './sourcing/etiquette.js';
import { FetchError, type HttpClient } from './sourcing/http.js';

/**
 * A fake Meta (Facebook Graph and Threads) for tests (nuoikenh#86): the OAuth endpoints that
 * `facebookProvider` and `threadsProvider` call, on a local HTTP server. It hands out random tokens,
 * checks the app id and secret, Bearer tokens and `appsecret_proof`, and records every request so a
 * test can see what was sent. Stands in for WireMock; the real round trip is the owner's smoke test.
 */

export interface FakeRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization?: string;
  body: Record<string, string>;
}

interface TokenInfo {
  platform: 'facebook' | 'threads';
  /** user: a Facebook user token; page: a Page token; threads: a Threads user token. */
  kind: 'short' | 'user' | 'page' | 'threads';
  login: string;
  accountId?: string;
  revoked: boolean;
}

interface FacebookLogin {
  scopes: string[];
  pages: Array<{ id: string; name: string }>;
}
interface ThreadsLogin {
  scopes: string[];
  user: { id: string; username: string };
}

const APP_ID = 'fake-app-id';
const APP_SECRET = 'fake-app-secret-for-tests-only';
const GRAPH_VERSION = 'v23.0';
const THREADS_VERSION = 'v1.0';
const SIXTY_DAYS = 60 * 24 * 3600;

export class FakeMeta {
  readonly requests: FakeRequest[] = [];
  private readonly tokens = new Map<string, TokenInfo>();
  private readonly codes = new Map<string, { platform: 'facebook' | 'threads'; login: string }>();
  private readonly facebookLogins = new Map<string, FacebookLogin>();
  private readonly threadsLogins = new Map<string, ThreadsLogin>();
  /** Answer every request with this HTTP status (a Meta outage), when set. */
  failWith?: number;

  private readonly server: Server;
  private address = '';

  private constructor() {
    this.server = createServer((req, res) => {
      void this.handle(req).then(({ status, body }) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
    });
  }

  get url(): string {
    return this.address;
  }

  static async start(): Promise<FakeMeta> {
    const fake = new FakeMeta();
    await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    fake.address = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
    return fake;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => this.server.close((error) => (error ? reject(error) : resolve())));
  }

  get facebookConfig(): FacebookConfig {
    return { appId: APP_ID, appSecret: APP_SECRET, graphVersion: GRAPH_VERSION, dialogBase: `${this.url}/fb-dialog`, graphBase: `${this.url}/fb` };
  }

  get threadsConfig(): ThreadsConfig {
    return { appId: APP_ID, appSecret: APP_SECRET, apiVersion: THREADS_VERSION, authBase: `${this.url}/th-auth`, graphBase: `${this.url}/th` };
  }

  /** A Facebook login the owner completes: returns the authorization code the callback receives. */
  facebookLogin(login: FacebookLogin): string {
    const id = randomBytes(6).toString('hex');
    this.facebookLogins.set(id, login);
    return this.code('facebook', id);
  }

  threadsLogin(login: ThreadsLogin): string {
    const id = randomBytes(6).toString('hex');
    this.threadsLogins.set(id, login);
    return this.code('threads', id);
  }

  /** Every token handed out so far, for "no token in the log" assertions. */
  issuedTokens(): string[] {
    return [...this.tokens.keys()];
  }

  /** The token Meta gave for this Page or Threads account (the latest one). */
  tokenOf(accountId: string): string | undefined {
    return [...this.tokens.entries()].filter(([, t]) => t.accountId === accountId).at(-1)?.[0];
  }

  revoke(token: string): void {
    this.tokens.get(token)!.revoked = true;
  }

  private code(platform: 'facebook' | 'threads', login: string): string {
    const code = `code-${randomBytes(12).toString('hex')}`;
    this.codes.set(code, { platform, login });
    return code;
  }

  private issue(info: Omit<TokenInfo, 'revoked'>): string {
    const token = `${info.platform === 'facebook' ? 'EAAB' : 'THQ'}${info.kind}${randomBytes(24).toString('base64url')}`;
    this.tokens.set(token, { ...info, revoked: false });
    return token;
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const record: FakeRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: req.headers.authorization,
      body: Object.fromEntries(new URLSearchParams(raw)),
    };
    this.requests.push(record);
    if (this.failWith) return { status: this.failWith, body: { error: { message: 'unavailable', code: 2 } } };

    const error = (status: number, code: number) => ({ status, body: { error: { message: 'fake error', code } } });
    const bearer = () => {
      const token = record.authorization?.replace(/^Bearer /, '') ?? '';
      const info = this.tokens.get(token);
      return info && !info.revoked ? { token, info } : undefined;
    };
    const { body, query } = record;
    const params = { ...query, ...body };
    const appOk = params.client_id === APP_ID && params.client_secret === APP_SECRET;
    const fb = `/fb/${GRAPH_VERSION}`;
    const th = `/th/${THREADS_VERSION}`;

    switch (`${record.method} ${record.path}`) {
      case `POST ${fb}/oauth/access_token`: {
        if (!appOk) return error(400, 101);
        if (params.grant_type === 'fb_exchange_token') {
          const short = this.tokens.get(params.fb_exchange_token ?? '');
          if (!short || short.kind !== 'short' || short.platform !== 'facebook') return error(400, 190);
          return { status: 200, body: { access_token: this.issue({ platform: 'facebook', kind: 'user', login: short.login }), token_type: 'bearer', expires_in: SIXTY_DAYS } };
        }
        const code = this.codes.get(params.code ?? '');
        if (!code || code.platform !== 'facebook') return error(400, 100);
        this.codes.delete(params.code!);
        return { status: 200, body: { access_token: this.issue({ platform: 'facebook', kind: 'short', login: code.login }), token_type: 'bearer', expires_in: 3600 } };
      }
      case `GET ${fb}/me/permissions`:
      case `GET ${fb}/me/accounts`:
      case `GET ${fb}/me`: {
        const auth = bearer();
        if (!auth) return error(400, 190);
        if (query.appsecret_proof !== createHmac('sha256', APP_SECRET).update(auth.token).digest('hex')) return error(400, 100);
        if (record.path.endsWith('/me')) return { status: 200, body: { id: auth.info.accountId ?? auth.info.login } };
        const login = this.facebookLogins.get(auth.info.login)!;
        if (record.path.endsWith('/permissions')) {
          return { status: 200, body: { data: login.scopes.map((permission) => ({ permission, status: 'granted' })) } };
        }
        return {
          status: 200,
          body: { data: login.pages.map((p) => ({ ...p, access_token: this.issue({ platform: 'facebook', kind: 'page', login: auth.info.login, accountId: p.id }) })) },
        };
      }
      case 'POST /th/oauth/access_token': {
        if (!appOk || params.grant_type !== 'authorization_code') return error(400, 101);
        const code = this.codes.get(params.code ?? '');
        if (!code || code.platform !== 'threads') return error(400, 100);
        this.codes.delete(params.code!);
        const user = this.threadsLogins.get(code.login)!.user;
        return { status: 200, body: { access_token: this.issue({ platform: 'threads', kind: 'short', login: code.login, accountId: user.id }), user_id: user.id } };
      }
      case 'GET /th/access_token': {
        const short = this.tokens.get(query.access_token ?? '');
        if (query.grant_type !== 'th_exchange_token' || query.client_secret !== APP_SECRET || !short || short.kind !== 'short') return error(400, 190);
        return { status: 200, body: { access_token: this.issue({ platform: 'threads', kind: 'threads', login: short.login, accountId: short.accountId }), token_type: 'bearer', expires_in: SIXTY_DAYS } };
      }
      case 'GET /th/refresh_access_token': {
        const auth = bearer();
        if (!auth || query.grant_type !== 'th_refresh_token' || auth.info.kind !== 'threads') return error(400, 190);
        return { status: 200, body: { access_token: this.issue({ ...auth.info }), token_type: 'bearer', expires_in: SIXTY_DAYS } };
      }
      case `GET ${th}/me`: {
        const auth = bearer();
        if (!auth) return error(400, 190);
        const login = this.threadsLogins.get(auth.info.login)!;
        return { status: 200, body: { id: login.user.id, username: login.user.username } };
      }
      case `GET ${th}/debug_token`: {
        const auth = bearer();
        if (!auth || query.input_token !== auth.token) return error(400, 190);
        return { status: 200, body: { data: { is_valid: true, scopes: this.threadsLogins.get(auth.info.login)!.scopes } } };
      }
      default:
        return error(404, 803);
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// The fixture web for source.discover (nuoikenh#103): every sourcing test runs on it, never the network.

/** A clock that only moves when something sleeps on it (or `advance` is called). */
export function fakeClock(startMs = Date.parse('2026-12-21T12:00:00Z')): Clock & { advance(ms: number): void } {
  let now = startMs;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += Math.max(0, ms);
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

/** A feed, sitemap or robots.txt. Unlisted URLs answer 404 with an empty body. */
export interface FixtureResource {
  status?: number;
  body?: string;
  contentType?: string;
  /** The URL after redirects. */
  finalUrl?: string;
  /** No answer at all (connection refused). */
  unreachable?: boolean;
}

/** A page as Crawl4AI returns it. Unlisted URLs are a 404 with no text. */
export interface FixturePage {
  status?: number;
  text?: string;
  title?: string;
  publishedAt?: string;
  canonical?: string;
  finalUrl?: string;
  /** The crawler itself is down for this request. */
  crawlerDown?: boolean;
}

export interface FixtureRequest {
  /** The fake clock when the request went out. */
  at: number;
  kind: 'http' | 'page';
  url: string;
}

export function fixtureWeb(options: {
  clock: Clock;
  resources?: Record<string, FixtureResource>;
  pages?: Record<string, FixturePage>;
}): { http: HttpClient; pages: PageFetcher; requests: FixtureRequest[] } {
  const requests: FixtureRequest[] = [];
  const http: HttpClient = {
    async get(url) {
      requests.push({ at: options.clock.now(), kind: 'http', url });
      const resource = options.resources?.[url];
      if (resource?.unreachable) throw new FetchError(url, 'connect ECONNREFUSED');
      return {
        status: resource?.status ?? (resource ? 200 : 404),
        url: resource?.finalUrl ?? url,
        body: resource?.body ?? '',
        contentType: resource?.contentType ?? null,
      };
    },
  };
  const pages: PageFetcher = {
    async fetchPage(url): Promise<FetchedPage> {
      requests.push({ at: options.clock.now(), kind: 'page', url });
      const page = options.pages?.[url];
      if (page?.crawlerDown) throw new CrawlerUnavailableError('crawler not reachable: connect ECONNREFUSED');
      return {
        url: page?.finalUrl ?? url,
        status: page?.status ?? (page ? 200 : 404),
        text: page?.text ?? '',
        title: page?.title ?? null,
        publishedAt: page?.publishedAt ?? null,
        canonical: page?.canonical ?? null,
      };
    },
  };
  return { http, pages, requests };
}
