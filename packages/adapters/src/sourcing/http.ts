/**
 * Plain HTTP GET for feeds, sitemaps and robots.txt (nuoikenh#103). Pages go through Crawl4AI
 * (`crawl4ai.ts`) instead. Every request names the tool generically (design #62 §5), follows redirects,
 * has a timeout and a size cap, and reports the final URL.
 */

/** The User-Agent of every sourcing request: the tool, generically; nothing about the owner. */
export const SOURCING_USER_AGENT = 'nuoikenh-fetcher/1.0';

export interface HttpResponse {
  status: number;
  /** The final URL after redirects. */
  url: string;
  body: string;
  contentType: string | null;
}

export interface HttpClient {
  get(url: string): Promise<HttpResponse>;
}

/** The site could not be reached at all (DNS, connection, timeout, a body over the cap). */
export class FetchError extends Error {
  constructor(
    public readonly url: string,
    message: string,
  ) {
    super(`${message} (${url})`);
    this.name = 'FetchError';
  }
}

export interface FetchHttpOptions {
  userAgent?: string;
  timeoutMs?: number;
  /** Bodies above this many bytes are refused. */
  maxBytes?: number;
  fetch?: typeof fetch;
}

async function readCapped(res: Response, maxBytes: number, url: string): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new FetchError(url, `body larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function fetchHttpClient(options: FetchHttpOptions = {}): HttpClient {
  const doFetch = options.fetch ?? fetch;
  const userAgent = options.userAgent ?? SOURCING_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBytes = options.maxBytes ?? 5_000_000;
  return {
    async get(url) {
      let res: Response;
      try {
        res = await doFetch(url, {
          redirect: 'follow',
          headers: { 'user-agent': userAgent, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/plain, */*;q=0.5' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new FetchError(url, error instanceof Error ? error.message : String(error));
      }
      const body = await readCapped(res, maxBytes, url);
      return { status: res.status, url: res.url || url, body, contentType: res.headers.get('content-type') };
    },
  };
}
