import robotsParser from 'robots-parser';
import type { FetchedPage, PageFetcher } from './crawl4ai.js';
import { FetchError, type HttpClient, type HttpResponse } from './http.js';

/**
 * Fetch etiquette (design #62 §5, nuoikenh#103): robots.txt is obeyed, and a host gets at most one
 * request every 2 seconds, robots.txt and the Crawl4AI fetch of its pages included. The clock is
 * injected, so tests can check the spacing without waiting.
 */

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The least time between two requests to one host. */
export const MIN_HOST_INTERVAL_MS = 2000;

/** Spaces requests per host (`host` includes a non-default port). Calls for one host run one at a time. */
export class HostRateLimiter {
  private readonly last = new Map<string, number>();
  private readonly queue = new Map<string, Promise<void>>();

  constructor(
    private readonly clock: Clock,
    private readonly intervalMs = MIN_HOST_INTERVAL_MS,
  ) {}

  /** Resolves when a request to `url`'s host may go out, and counts it as sent. */
  wait(url: string): Promise<void> {
    const host = new URL(url).host.toLowerCase();
    const turn = (this.queue.get(host) ?? Promise.resolve()).then(async () => {
      const last = this.last.get(host);
      if (last !== undefined) {
        const due = last + this.intervalMs - this.clock.now();
        if (due > 0) await this.clock.sleep(due);
      }
      this.last.set(host, this.clock.now());
    });
    this.queue.set(
      host,
      turn.catch(() => undefined),
    );
    return turn;
  }
}

/** robots.txt disallows the URL for our User-Agent; it is not requested. */
export class RobotsDisallowedError extends Error {
  constructor(public readonly url: string) {
    super(`robots.txt disallows ${url}`);
    this.name = 'RobotsDisallowedError';
  }
}

type RobotsRule = { kind: 'parsed'; isAllowed(url: string): boolean } | { kind: 'allow-all' } | { kind: 'disallow-all' };

/**
 * robots.txt per origin, read once per gate (one `source.discover` run), as RFC 9309 §2.3.1 says:
 * a 2xx file is parsed; 4xx (none there) allows everything; 5xx or no answer disallows everything.
 */
export class RobotsGate {
  private readonly rules = new Map<string, Promise<RobotsRule>>();

  constructor(
    private readonly http: HttpClient,
    private readonly limiter: HostRateLimiter,
    private readonly userAgent: string,
  ) {}

  private load(origin: string): Promise<RobotsRule> {
    let rule = this.rules.get(origin);
    if (!rule) {
      const robotsUrl = `${origin}/robots.txt`;
      rule = (async (): Promise<RobotsRule> => {
        await this.limiter.wait(robotsUrl);
        let res: HttpResponse;
        try {
          res = await this.http.get(robotsUrl);
        } catch (error) {
          if (error instanceof FetchError) return { kind: 'disallow-all' };
          throw error;
        }
        if (res.status >= 200 && res.status < 300) {
          const robot = robotsParser(robotsUrl, res.body);
          return { kind: 'parsed', isAllowed: (url) => robot.isAllowed(url, this.userAgent) !== false };
        }
        if (res.status >= 400 && res.status < 500) return { kind: 'allow-all' };
        return { kind: 'disallow-all' };
      })();
      this.rules.set(origin, rule);
    }
    return rule;
  }

  async isAllowed(url: string): Promise<boolean> {
    const rule = await this.load(new URL(url).origin);
    if (rule.kind === 'allow-all') return true;
    if (rule.kind === 'disallow-all') return false;
    return rule.isAllowed(url);
  }
}

/** What `source.discover` fetches through: feeds and sitemaps by HTTP, pages by Crawl4AI. */
export interface SourcingWeb {
  /** GET a feed or sitemap. Throws {@link RobotsDisallowedError} or {@link FetchError}. */
  get(url: string): Promise<HttpResponse>;
  /** Fetch a page's text. Throws {@link RobotsDisallowedError}, or the crawler's own errors. */
  fetchPage(url: string): Promise<FetchedPage>;
}

export interface PoliteWebOptions {
  http: HttpClient;
  pages: PageFetcher;
  clock?: Clock;
  userAgent: string;
  intervalMs?: number;
  /**
   * A limiter to share, so runs in one process keep the spacing between them too. robots.txt is still
   * read once per `politeWeb`, that is once per run.
   */
  limiter?: HostRateLimiter;
}

/** The fetchers with robots.txt and the per-host spacing in front of every request. */
export function politeWeb(options: PoliteWebOptions): SourcingWeb {
  const limiter = options.limiter ?? new HostRateLimiter(options.clock ?? systemClock, options.intervalMs);
  const robots = new RobotsGate(options.http, limiter, options.userAgent);
  const admit = async (url: string) => {
    if (!(await robots.isAllowed(url))) throw new RobotsDisallowedError(url);
    await limiter.wait(url);
  };
  return {
    async get(url) {
      await admit(url);
      return options.http.get(url);
    },
    async fetchPage(url) {
      await admit(url);
      return options.pages.fetchPage(url);
    },
  };
}
