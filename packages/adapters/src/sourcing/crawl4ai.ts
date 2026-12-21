import { SOURCING_USER_AGENT } from './http.js';

/**
 * Page text through Crawl4AI, the `crawl4ai` Compose service (design #62 §7, nuoikenh#103). It renders the
 * page and returns its text as markdown; nothing on the page (images, video) is downloaded or stored (D1).
 */

export interface FetchedPage {
  /** The URL the page was served from, after redirects. */
  url: string;
  /** The page's HTTP status; 0 when the site gave no answer. */
  status: number;
  /** The readable text; empty when the page has none. */
  text: string;
  title: string | null;
  /** `article:published_time` or a similar page date, as the page states it. */
  publishedAt: string | null;
  /** `<link rel="canonical">`, as written on the page. */
  canonical: string | null;
}

export interface PageFetcher {
  fetchPage(url: string): Promise<FetchedPage>;
}

/** The crawler itself failed (not reachable, an error status, an answer we cannot read). Nothing about the page. */
export class CrawlerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrawlerUnavailableError';
  }
}

export interface Crawl4aiOptions {
  /** e.g. `http://crawl4ai:11235` */
  baseUrl: string;
  /** Crawl4AI's API token, when its security is on. */
  apiToken?: string;
  userAgent?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface Crawl4aiResult {
  url?: string;
  success?: boolean;
  status_code?: number | null;
  redirected_url?: string | null;
  html?: string | null;
  markdown?: string | { raw_markdown?: string | null } | null;
  metadata?: Record<string, unknown> | null;
  error_message?: string | null;
}

/** Meta keys that carry a publication date, best first. */
const DATE_KEYS = ['article:published_time', 'og:article:published_time', 'article:published', 'datepublished', 'pubdate', 'publishdate', 'dc.date.issued'];

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function pageDate(metadata: Record<string, unknown>): string | null {
  const lower = new Map(Object.entries(metadata).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of DATE_KEYS) {
    const value = str(lower.get(key));
    if (value) return value;
  }
  return null;
}

/** `<link rel="canonical" href="...">`, attributes in any order. */
export function canonicalLink(html: string | null | undefined): string | null {
  if (!html) return null;
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /\brel\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (rel?.toLowerCase() !== 'canonical') continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = href?.[1] ?? href?.[2] ?? href?.[3];
    if (value?.trim()) return value.trim();
  }
  return null;
}

/** Markdown to plain text: images dropped, links reduced to their text. */
export function markdownText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function markdownOf(result: Crawl4aiResult): string {
  const md = result.markdown;
  if (typeof md === 'string') return md;
  return md?.raw_markdown ?? '';
}

export function crawl4aiPageFetcher(options: Crawl4aiOptions): PageFetcher {
  const doFetch = options.fetch ?? fetch;
  const endpoint = new URL('/crawl', options.baseUrl).toString();
  const timeoutMs = options.timeoutMs ?? 60_000;
  return {
    async fetchPage(url) {
      let res: Response;
      try {
        res = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(options.apiToken ? { authorization: `Bearer ${options.apiToken}` } : {}),
          },
          body: JSON.stringify({
            urls: [url],
            browser_config: { type: 'BrowserConfig', params: { headless: true, user_agent: options.userAgent ?? SOURCING_USER_AGENT } },
            crawler_config: { type: 'CrawlerRunConfig', params: { cache_mode: 'bypass', stream: false } },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new CrawlerUnavailableError(`crawler not reachable: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!res.ok) throw new CrawlerUnavailableError(`crawler returned HTTP ${res.status}`);
      let payload: { results?: Crawl4aiResult[] };
      try {
        payload = (await res.json()) as { results?: Crawl4aiResult[] };
      } catch {
        throw new CrawlerUnavailableError('crawler answer is not JSON');
      }
      const result = payload.results?.[0];
      if (!result) throw new CrawlerUnavailableError('crawler answer has no result');
      const metadata = result.metadata ?? {};
      const status = typeof result.status_code === 'number' ? result.status_code : result.success ? 200 : 0;
      return {
        url: str(result.redirected_url) ?? str(result.url) ?? url,
        status,
        text: result.success === false ? '' : markdownText(markdownOf(result)),
        title: str(metadata['title']),
        publishedAt: pageDate(metadata),
        canonical: canonicalLink(result.html),
      };
    },
  };
}
