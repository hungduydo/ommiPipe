import { describe, expect, it, vi } from 'vitest';
import {
  canonicalLink,
  chunkText,
  crawl4aiPageFetcher,
  CrawlerUnavailableError,
  ELD_DATABASE,
  eldLanguageDetector,
  FetchError,
  fetchHttpClient,
  HostRateLimiter,
  markdownText,
  noSearchProvider,
  parseFeed,
  parseSitemap,
  politeWeb,
  RobotsDisallowedError,
  SearchProviderError,
  SOURCING_USER_AGENT,
} from '../src/index.js';
import { fakeClock, fixtureWeb } from '../src/testing.js';

// nuoikenh#103 (design #62 §5, §7): the fetch layer of source.discover.

describe('HostRateLimiter', () => {
  it('spaces two requests to one host by at least 2 s, and lets another host go at once', async () => {
    const clock = fakeClock(0);
    const limiter = new HostRateLimiter(clock);
    const at: Record<string, number> = {};
    await limiter.wait('https://a.example/1');
    at.a1 = clock.now();
    await limiter.wait('https://b.example/1');
    at.b1 = clock.now();
    await limiter.wait('https://a.example/2');
    at.a2 = clock.now();
    expect(at).toEqual({ a1: 0, b1: 0, a2: 2000 });
  });
  it('waits only for what is left of the interval', async () => {
    const clock = fakeClock(0);
    const limiter = new HostRateLimiter(clock);
    await limiter.wait('https://a.example/1');
    clock.advance(1500);
    await limiter.wait('https://a.example/2');
    expect(clock.now()).toBe(2000);
  });
  it('treats the host case-insensitively and a port as another host', async () => {
    const clock = fakeClock(0);
    const limiter = new HostRateLimiter(clock);
    await limiter.wait('https://A.example/1');
    await limiter.wait('https://a.example/2');
    expect(clock.now()).toBe(2000);
    await limiter.wait('https://a.example:8443/3');
    expect(clock.now()).toBe(2000);
  });
  it('keeps the spacing when calls overlap', async () => {
    const clock = fakeClock(0);
    const limiter = new HostRateLimiter(clock);
    const times: number[] = [];
    await Promise.all([1, 2, 3].map(async (n) => {
      await limiter.wait(`https://a.example/${n}`);
      times.push(clock.now());
    }));
    expect(times).toEqual([0, 2000, 4000]);
  });
});

describe('politeWeb: robots.txt (RFC 9309) and spacing', () => {
  const robots = (body: string, status = 200) => ({ 'https://site.example/robots.txt': { status, body } });

  it('does not request a disallowed URL', async () => {
    const clock = fakeClock(0);
    const fx = fixtureWeb({
      clock,
      resources: { ...robots('User-agent: *\nDisallow: /private/\n'), 'https://site.example/feed.xml': { body: '<rss/>' } },
    });
    const web = politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT });
    await expect(web.fetchPage('https://site.example/private/a')).rejects.toBeInstanceOf(RobotsDisallowedError);
    await expect(web.get('https://site.example/private/feed')).rejects.toBeInstanceOf(RobotsDisallowedError);
    await web.get('https://site.example/feed.xml');
    expect(fx.requests.map((r) => r.url)).toEqual(['https://site.example/robots.txt', 'https://site.example/feed.xml']);
  });
  it('obeys a group for our User-Agent', async () => {
    const clock = fakeClock(0);
    const fx = fixtureWeb({ clock, resources: robots('User-agent: nuoikenh-fetcher\nDisallow: /\n\nUser-agent: *\nAllow: /\n') });
    const web = politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT });
    await expect(web.fetchPage('https://site.example/a')).rejects.toBeInstanceOf(RobotsDisallowedError);
  });
  it('allows everything when robots.txt is missing (4xx)', async () => {
    const clock = fakeClock(0);
    const fx = fixtureWeb({ clock, pages: { 'https://site.example/a': { text: 'hello' } } });
    const web = politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT });
    expect((await web.fetchPage('https://site.example/a')).text).toBe('hello');
  });
  it.each([
    ['a 5xx', { status: 503, body: '' }],
    ['no answer', { unreachable: true }],
  ])('disallows everything when robots.txt gives %s', async (_name, resource) => {
    const clock = fakeClock(0);
    const fx = fixtureWeb({ clock, resources: { 'https://site.example/robots.txt': resource }, pages: { 'https://site.example/a': { text: 'x' } } });
    const web = politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT });
    await expect(web.fetchPage('https://site.example/a')).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(fx.requests.filter((r) => r.kind === 'page')).toEqual([]);
  });
  it('reads robots.txt once per origin, and counts it in the spacing (AC5)', async () => {
    const clock = fakeClock(0);
    const fx = fixtureWeb({ clock, pages: { 'https://site.example/a': { text: 'a' }, 'https://site.example/b': { text: 'b' } } });
    const web = politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT });
    await web.fetchPage('https://site.example/a');
    await web.fetchPage('https://site.example/b');
    expect(fx.requests).toEqual([
      { at: 0, kind: 'http', url: 'https://site.example/robots.txt' },
      { at: 2000, kind: 'page', url: 'https://site.example/a' },
      { at: 4000, kind: 'page', url: 'https://site.example/b' },
    ]);
  });
});

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Desk</title>
  <item><title>First</title><link>https://site.example/a?utm_source=rss</link><pubDate>Mon, 21 Dec 2026 09:30:00 GMT</pubDate></item>
  <item><title>No date</title><link>https://site.example/b</link></item>
  <item><title>No link</title><guid isPermaLink="false">tag:x</guid></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Desk</title>
  <entry><title>Atom one</title><link href="https://site.example/atom-1"/><updated>2026-12-20T08:00:00Z</updated><published>2026-12-20T07:00:00Z</published></entry>
</feed>`;

describe('parseFeed', () => {
  it('lists RSS items with their link, title and date', async () => {
    expect(await parseFeed(RSS)).toEqual([
      { url: 'https://site.example/a?utm_source=rss', title: 'First', publishedAt: '2026-12-21T09:30:00.000Z' },
      { url: 'https://site.example/b', title: 'No date', publishedAt: null },
      { url: 'tag:x', title: 'No link', publishedAt: null },
    ]);
  });
  it('lists Atom entries', async () => {
    const [entry] = await parseFeed(ATOM);
    expect(entry).toMatchObject({ url: 'https://site.example/atom-1', title: 'Atom one' });
    expect(entry?.publishedAt).toMatch(/^2026-12-20T0[78]:00:00/);
  });
  it('throws on something that is not a feed', async () => {
    await expect(parseFeed('<html><body>hi</body></html>')).rejects.toThrow();
  });
});

describe('parseSitemap', () => {
  it('lists URLs with the news publication date, never lastmod', () => {
    const body = `<?xml version="1.0"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url><loc>https://site.example/n1</loc><lastmod>2026-12-21</lastmod><news:news><news:publication_date>2026-12-20T10:00:00Z</news:publication_date><news:title>N1 &amp; more</news:title></news:news></url>
  <url><loc>https://site.example/p2</loc><lastmod>2026-12-21</lastmod></url>
</urlset>`;
    expect(parseSitemap(body)).toEqual({
      items: [
        { url: 'https://site.example/n1', title: 'N1 & more', publishedAt: '2026-12-20T10:00:00Z' },
        { url: 'https://site.example/p2', title: null, publishedAt: null },
      ],
      sitemaps: [],
    });
  });
  it('lists the child sitemaps of an index', () => {
    const body = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://site.example/s1.xml</loc></sitemap></sitemapindex>`;
    expect(parseSitemap(body)).toEqual({ items: [], sitemaps: ['https://site.example/s1.xml'] });
  });
  it('throws on something that is not a sitemap', () => {
    expect(() => parseSitemap('<html/>')).toThrow(/not a sitemap/);
  });
});

describe('crawl4aiPageFetcher', () => {
  const answer = (result: object, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify({ success: true, results: [result] }), { status, headers: { 'content-type': 'application/json' } }));

  it('asks Crawl4AI for one URL, uncached, with our User-Agent', async () => {
    const fetchMock = answer({ url: 'https://site.example/a', success: true, status_code: 200, markdown: { raw_markdown: 'Hi' } });
    await crawl4aiPageFetcher({ baseUrl: 'http://crawl4ai:11235', fetch: fetchMock }).fetchPage('https://site.example/a');
    const [endpoint, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(endpoint).toBe('http://crawl4ai:11235/crawl');
    expect(JSON.parse(init.body as string)).toEqual({
      urls: ['https://site.example/a'],
      browser_config: { type: 'BrowserConfig', params: { headless: true, user_agent: SOURCING_USER_AGENT } },
      crawler_config: { type: 'CrawlerRunConfig', params: { cache_mode: 'bypass', stream: false } },
    });
  });
  it('maps the result: final URL, text without images, title, date and canonical link', async () => {
    const fetchMock = answer({
      url: 'https://site.example/a',
      redirected_url: 'https://www.site.example/a',
      success: true,
      status_code: 200,
      html: '<head><link href="https://www.site.example/a/" rel="canonical"></head>',
      markdown: { raw_markdown: '# Title\n\n![a cat](https://img.example/cat.jpg)\nRead [the report](https://x.example).' },
      metadata: { title: 'A title', 'article:published_time': '2026-12-20T10:00:00Z' },
    });
    expect(await crawl4aiPageFetcher({ baseUrl: 'http://c', fetch: fetchMock }).fetchPage('https://site.example/a')).toEqual({
      url: 'https://www.site.example/a',
      status: 200,
      text: '# Title\n\n \nRead the report.',
      title: 'A title',
      publishedAt: '2026-12-20T10:00:00Z',
      canonical: 'https://www.site.example/a/',
    });
  });
  it('reads a markdown string, and a failed page as its status with no text', async () => {
    const ok = answer({ success: true, status_code: 200, markdown: 'Plain' });
    expect((await crawl4aiPageFetcher({ baseUrl: 'http://c', fetch: ok }).fetchPage('https://s.example/')).text).toBe('Plain');
    const gone = answer({ success: false, status_code: 404, markdown: 'Not found page', error_message: 'HTTP 404' });
    expect(await crawl4aiPageFetcher({ baseUrl: 'http://c', fetch: gone }).fetchPage('https://s.example/x')).toMatchObject({ status: 404, text: '' });
    const silent = answer({ success: false, status_code: null, error_message: 'timeout' });
    expect(await crawl4aiPageFetcher({ baseUrl: 'http://c', fetch: silent }).fetchPage('https://s.example/y')).toMatchObject({ status: 0, text: '' });
  });
  it('sends the API token when one is set', async () => {
    const fetchMock = answer({ success: true, status_code: 200, markdown: 'x' });
    await crawl4aiPageFetcher({ baseUrl: 'http://c', apiToken: 'local-test-token', fetch: fetchMock }).fetchPage('https://s.example/');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer local-test-token');
  });
  it.each([
    ['an error status', vi.fn(async () => new Response('boom', { status: 500 })), /HTTP 500/],
    ['no answer', vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))), /not reachable/],
    ['not JSON', vi.fn(async () => new Response('<html>', { status: 200 })), /not JSON/],
    ['no result', vi.fn(async () => new Response('{"results":[]}', { status: 200 })), /no result/],
  ])('is CrawlerUnavailableError on %s', async (_name, fetchMock, message) => {
    const error = await crawl4aiPageFetcher({ baseUrl: 'http://c', fetch: fetchMock }).fetchPage('https://s.example/').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CrawlerUnavailableError);
    expect((error as Error).message).toMatch(message);
  });
});

describe('canonicalLink and markdownText', () => {
  it.each([
    ['<link rel="canonical" href="https://a.example/x">', 'https://a.example/x'],
    ["<LINK HREF='/x' REL='Canonical'>", '/x'],
    ['<link rel=canonical href=https://a.example/y>', 'https://a.example/y'],
    ['<link rel="alternate" href="https://a.example/amp"><link rel="canonical" href="https://a.example/z">', 'https://a.example/z'],
    ['<link rel="stylesheet" href="/s.css">', null],
    ['', null],
  ])('reads %s', (html, expected) => {
    expect(canonicalLink(html)).toBe(expected);
  });
  it('drops images and keeps link text', () => {
    expect(markdownText('A ![x](u) [b](v) c')).toBe('A b c');
  });
});

describe('fetchHttpClient', () => {
  it('sends our User-Agent and returns the final URL', async () => {
    const fetchMock = vi.fn(async () => {
      const res = new Response('<rss/>', { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      Object.defineProperty(res, 'url', { value: 'https://site.example/feed-final.xml' });
      return res;
    });
    const res = await fetchHttpClient({ fetch: fetchMock }).get('https://site.example/feed.xml');
    expect(res).toEqual({ status: 200, url: 'https://site.example/feed-final.xml', body: '<rss/>', contentType: 'application/rss+xml' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['user-agent']).toBe(SOURCING_USER_AGENT);
  });
  it('refuses a body over the cap, and turns no answer into FetchError', async () => {
    const big = vi.fn(async () => new Response('x'.repeat(2000)));
    await expect(fetchHttpClient({ fetch: big, maxBytes: 1000 }).get('https://s.example/f')).rejects.toBeInstanceOf(FetchError);
    const down = vi.fn(async () => Promise.reject(new Error('ENOTFOUND')));
    await expect(fetchHttpClient({ fetch: down }).get('https://s.example/f')).rejects.toThrow(/ENOTFOUND/);
  });
});

describe('noSearchProvider', () => {
  it('is the default until a provider is chosen (nuoikenh#106): every search fails, naming why', async () => {
    expect(noSearchProvider.name).toBe('none');
    const error = await noSearchProvider.search('q', 'en').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SearchProviderError);
    expect((error as Error).message).toBe('search provider not configured');
  });
});

describe('language detection (eld, chunk vote)', () => {
  const en = 'The city council approved a new budget on Tuesday that adds funding for public transport and road repairs. ';
  const fr = 'Le conseil municipal a approuvé mardi un nouveau budget qui augmente le financement des transports publics. ';

  it('cuts text into chunks of at least 120 characters, a short tail joining the last one', () => {
    const long = `${'word '.repeat(25).trim()}.`; // 125 characters
    const short = `${'word '.repeat(10).trim()}.`; // 50 characters
    expect(chunkText(`${long} ${long} End.`)).toEqual([long, `${long} End.`]);
    expect(chunkText(`${short} ${short} ${short}`)).toEqual([`${short} ${short} ${short}`]);
    expect(chunkText(`${long} ${short} ${short}`)).toEqual([long, `${short} ${short}`]);
    expect(chunkText('')).toEqual([]);
  });
  it('is English with full confidence for an English page, French for a French one', async () => {
    const detector = await eldLanguageDetector();
    expect(detector.detect(en.repeat(4))).toEqual({ language: 'en', confidence: 1 });
    expect(detector.detect(fr.repeat(4))).toEqual({ language: 'fr', confidence: 1 });
  });
  it('gives a mixed page a confidence below 0.9', async () => {
    const guess = (await eldLanguageDetector()).detect(en.repeat(2) + fr.repeat(2));
    expect(guess.confidence).toBeLessThan(0.9);
  });
  it('detects nothing in empty text', async () => {
    expect((await eldLanguageDetector()).detect('   ')).toEqual({ language: null, confidence: 0 });
  });
  it('places a short English text (under one 120-character chunk) as English', async () => {
    expect((await eldLanguageDetector()).detect('Officials said the plan takes effect next month.')).toEqual({ language: 'en', confidence: 1 });
  });
  it('places English with code and quotes as English', async () => {
    const text =
      'To install the tool, run `npm install --save-dev typescript@5.4` and then add "strict": true to tsconfig.json. ' +
      'The compiler will report every implicit any, which makes refactoring much safer in large codebases.\n' +
      '```js\nconst x = await fetch(url, { method: "POST" });\nif (!x.ok) throw new Error(x.statusText);\n```\n' +
      '"We shipped it on Friday," the lead engineer said, "and nobody noticed until Monday morning." ' +
      'The team now runs the full test suite before every release.';
    const guess = (await eldLanguageDetector()).detect(text);
    expect(guess.language).toBe('en');
    expect(guess.confidence).toBeGreaterThanOrEqual(0.9);
  });
  it('uses the smallest eld database, extrasmall, loaded once per process (TL on nuoikenh#103)', async () => {
    expect(ELD_DATABASE).toBe('extrasmall');
    const first = eldLanguageDetector();
    expect(eldLanguageDetector()).toBe(first);
    expect(await eldLanguageDetector()).toBe(await first);
  });
});
