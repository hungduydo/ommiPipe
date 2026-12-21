import { randomUUID } from 'node:crypto';
import { eldLanguageDetector, politeWeb, SOURCING_USER_AGENT, type LanguageDetector, type SearchProvider } from '@nuoikenh/adapters';
import { fakeClock, fixtureWeb, type FixturePage, type FixtureResource } from '@nuoikenh/adapters/testing';
import { createPool } from '@nuoikenh/db';
import { createTestDatabase, type TestDatabase } from '@nuoikenh/db/testing';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { bossStorage } from '../../src/boss.js';
import { DISCOVER_QUEUE, DiscoverInputError, discoverSources, queueDiscover, registerDiscover, sweepDiscover, type DiscoverDeps } from '../../src/jobs/discover.js';
import type { Log } from '../../src/log.js';

// nuoikenh#103 (design #62 §2–§6): source.discover on the app_rw login, as in Compose, against a fixture
// web (feeds, robots.txt and Crawl4AI pages) with a fake clock. Nothing here touches the network.

const NOW = new Date('2026-12-21T12:00:00Z');
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toUTCString();
const EN =
  'The city council approved a new budget on Tuesday that adds funding for public transport and road repairs. ' +
  'Officials said the plan would take effect next month after a final review by the mayor and the finance committee. ';
const FR =
  'Le conseil municipal a approuvé mardi un nouveau budget qui augmente le financement des transports publics. ' +
  'Les responsables ont déclaré que le plan entrerait en vigueur le mois prochain après un dernier examen. ';

const rss = (items: Array<{ link?: string; title?: string; date?: string }>) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Desk</title>${items
    .map((i) => `<item>${i.title ? `<title>${i.title}</title>` : ''}${i.link ? `<link>${i.link}</link>` : ''}${i.date ? `<pubDate>${i.date}</pubDate>` : ''}</item>`)
    .join('')}</channel></rss>`;

interface Logged {
  level: string;
  msg: string;
  extra?: Record<string, unknown>;
}

describe('source.discover (nuoikenh#103)', () => {
  let db: TestDatabase;
  let rw: ReturnType<typeof createPool>;
  let detector: LanguageDetector;
  let logs: Logged[] = [];
  const log: Log = (level, msg, extra) => void logs.push({ level, msg, extra: extra as Record<string, unknown> });
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = createPool(db.runtimeUrl);
    detector = await eldLanguageDetector();
  });
  beforeEach(() => {
    // AC8: nothing in source.discover calls out on its own (no LLM, no translation, no real fetch).
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    logs = [];
  });
  afterAll(async () => {
    await rw.end();
    await db.drop();
  });

  const host = () => `https://${randomUUID().slice(0, 8)}.news.example`;
  const niche = async () => (await db.pool.query<{ id: string }>(`insert into niches (name) values ($1) returning id`, [`niche ${randomUUID()}`])).rows[0]!.id;
  const source = async (nicheId: string, kind: string, locator: string, sourceType = 'news') =>
    (
      await db.pool.query<{ id: string }>(
        `insert into source_registry (niche_id, language, kind, locator, source_type, added_by) values ($1, 'en', $2, $3, $4, 'owner') returning id`,
        [nicheId, kind, locator, sourceType],
      )
    ).rows[0]!.id;

  const setup = (web: { resources?: Record<string, FixtureResource>; pages?: Record<string, FixturePage> }, extra: Partial<DiscoverDeps> = {}) => {
    const clock = fakeClock(NOW.getTime());
    const fx = fixtureWeb({ clock, ...web });
    const deps: DiscoverDeps = {
      db: rw,
      log,
      now: () => NOW,
      web: () => politeWeb({ http: fx.http, pages: fx.pages, clock, userAgent: SOURCING_USER_AGENT }),
      detector,
      ...extra,
    };
    return { fx, deps, run: (payload: unknown) => discoverSources(deps, payload) };
  };

  const candidates = async (nicheId: string) =>
    (
      await db.pool.query<{ url: string; status: string; reject_reason: string | null; detected_language: string | null; published_at: string | null }>(
        `select c.url, c.status, c.reject_reason, c.detected_language,
                to_char(c.published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as published_at
           from source_candidates c join source_registry r on r.id = c.registry_id
          where r.niche_id = $1 order by c.url`,
        [nicheId],
      )
    ).rows;
  const registryRow = async (id: string) =>
    (await db.pool.query<{ last_ok_at: Date | null; last_error: string | null }>(`select last_ok_at, last_error from source_registry where id = $1`, [id])).rows[0]!;
  const zero = { wrong_language: 0, stale: 0, fetch_failed: 0, unverifiable: 0, off_niche: 0, duplicate: 0 };

  it('AC1: a 5-day-old news item, a French one and an empty page are each rejected with their reason', async () => {
    const id = await niche();
    const h = host();
    const reg = await source(id, 'rss', `${h}/feed.xml`);
    const { run } = setup({
      resources: {
        [`${h}/feed.xml`]: {
          body: rss([
            { link: `${h}/old`, title: 'Old', date: ago(5 * 24 * HOUR) },
            { link: `${h}/french`, title: 'French', date: ago(HOUR) },
            { link: `${h}/empty`, title: 'Empty', date: ago(HOUR) },
          ]),
        },
      },
      pages: { [`${h}/old`]: { text: EN }, [`${h}/french`]: { text: FR }, [`${h}/empty`]: { text: '   ' } },
    });
    const out = await run({ nicheId: id, language: 'en' });
    expect(out).toEqual({ fetched: 3, eligible: 0, rejected: { ...zero, stale: 1, wrong_language: 1, fetch_failed: 1 } });
    expect((await candidates(id)).map((c) => [c.url, c.status, c.reject_reason, c.detected_language])).toEqual([
      [`${h}/empty`, 'rejected', 'fetch_failed', null],
      [`${h}/french`, 'rejected', 'wrong_language', 'fr'],
      [`${h}/old`, 'rejected', 'stale', 'en'],
    ]);
    expect((await registryRow(reg)).last_error).toBeNull();
    expect((await registryRow(reg)).last_ok_at).toEqual(NOW);
  });

  it('a page detected as English below 0.9 confidence is wrong_language, never translated', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'site', `${h}/mixed`);
    const { run } = setup({ pages: { [`${h}/mixed`]: { text: EN + EN + FR + FR, publishedAt: new Date(NOW.getTime() - HOUR).toISOString() } } });
    expect(await run({ nicheId: id, language: 'en' })).toEqual({ fetched: 1, eligible: 0, rejected: { ...zero, wrong_language: 1 } });
    const [row] = (await db.pool.query<{ lang_confidence: number }>(`select c.lang_confidence from source_candidates c join source_registry r on r.id = c.registry_id where r.niche_id = $1`, [id])).rows;
    expect(row!.lang_confidence).toBeLessThan(0.9);
  });

  it('AC2: exactly 72 h old is eligible, one second older is stale, and no date is stale', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const { run } = setup({
      resources: {
        [`${h}/feed.xml`]: {
          body: rss([
            { link: `${h}/at-cutoff`, date: ago(72 * HOUR) },
            { link: `${h}/past-cutoff`, date: ago(72 * HOUR + 1000) },
            { link: `${h}/no-date` },
            { link: `${h}/page-date` },
          ]),
        },
      },
      pages: {
        [`${h}/at-cutoff`]: { text: EN },
        [`${h}/past-cutoff`]: { text: EN },
        [`${h}/no-date`]: { text: EN },
        // No date in the feed: the page's own article:published_time is used.
        [`${h}/page-date`]: { text: EN, publishedAt: new Date(NOW.getTime() - 2 * HOUR).toISOString() },
      },
    });
    const out = await run({ nicheId: id, language: 'en' });
    expect(out).toEqual({ fetched: 4, eligible: 2, rejected: { ...zero, stale: 2 } });
    expect((await candidates(id)).map((c) => [c.url.slice(h.length), c.status, c.reject_reason, c.published_at])).toEqual([
      ['/at-cutoff', 'eligible', null, '2026-12-18T12:00:00Z'],
      ['/no-date', 'rejected', 'stale', null],
      ['/page-date', 'eligible', null, '2026-12-21T10:00:00Z'],
      ['/past-cutoff', 'rejected', 'stale', '2026-12-18T11:59:59Z'],
    ]);
  });

  it('AC2: a reference source uses the 365-day window', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`, 'reference');
    const { run } = setup({
      resources: { [`${h}/feed.xml`]: { body: rss([{ link: `${h}/guide`, date: ago(300 * 24 * HOUR) }, { link: `${h}/ancient`, date: ago(400 * 24 * HOUR) }]) } },
      pages: { [`${h}/guide`]: { text: EN }, [`${h}/ancient`]: { text: EN } },
    });
    expect(await run({ nicheId: id, language: 'en' })).toEqual({ fetched: 2, eligible: 1, rejected: { ...zero, stale: 1 } });
  });

  it('AC3: one article under several URLs gives one candidate, stored under its canonical URL', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const fresh = ago(HOUR);
    const { run, fx } = setup({
      resources: {
        [`${h}/feed.xml`]: {
          body: rss([
            { link: `${h}/story?utm_source=rss&amp;utm_medium=feed`, date: fresh },
            { link: `${h}/story/#comments`, date: fresh },
            { link: `${h.toUpperCase().replace('HTTPS', 'https')}/story/`, date: fresh },
            // Redirects to the same story.
            { link: `${h}/s/123`, date: fresh },
            // Its page declares a same-site canonical URL.
            { link: `${h}/amp/other`, date: fresh },
          ]),
        },
      },
      pages: {
        [`${h}/story`]: { text: EN },
        [`${h}/s/123`]: { text: EN, finalUrl: `${h}/story/?utm_campaign=x` },
        [`${h}/amp/other`]: { text: EN, canonical: `${h}/other/` },
      },
    });
    const out = await run({ nicheId: id, language: 'en' });
    expect(out).toEqual({ fetched: 2, eligible: 2, rejected: zero });
    expect((await candidates(id)).map((c) => c.url)).toEqual([`${h}/other`, `${h}/story`]);
    // The canonical form is fetched once; the second and third forms are known before any request.
    expect(fx.requests.filter((r) => r.kind === 'page').map((r) => r.url.slice(h.length))).toEqual(['/story', '/s/123', '/amp/other']);
  });

  it('AC3: a rerun stores nothing new and requests no page again', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const web = { resources: { [`${h}/feed.xml`]: { body: rss([{ link: `${h}/a`, date: ago(HOUR) }, { link: `${h}/b`, date: ago(HOUR) }]) } }, pages: { [`${h}/a`]: { text: EN }, [`${h}/b`]: { text: FR } } };
    expect((await setup(web).run({ nicheId: id, language: 'en' })).fetched).toBe(2);
    const again = setup(web);
    expect(await again.run({ nicheId: id, language: 'en' })).toEqual({ fetched: 0, eligible: 0, rejected: zero });
    expect(again.fx.requests.filter((r) => r.kind === 'page')).toEqual([]);
  });

  it('AC4: a page with images creates no asset, and no image is requested', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'site', `${h}/gallery`);
    const before = (await db.pool.query<{ n: number }>('select count(*)::int as n from assets')).rows[0]!.n;
    const { run, fx } = setup({ pages: { [`${h}/gallery`]: { text: EN, publishedAt: new Date(NOW.getTime() - HOUR).toISOString() } } });
    expect((await run({ nicheId: id, language: 'en' })).eligible).toBe(1);
    expect((await db.pool.query<{ n: number }>('select count(*)::int as n from assets')).rows[0]!.n).toBe(before);
    expect(fx.requests.map((r) => r.url)).toEqual([`${h}/robots.txt`, `${h}/gallery`]);
  });

  it('AC5: robots.txt is obeyed, and one host gets at least 2 s between requests', async () => {
    const id = await niche();
    const h = host();
    const other = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const fresh = ago(HOUR);
    const { run, fx } = setup({
      resources: {
        [`${h}/robots.txt`]: { body: 'User-agent: *\nDisallow: /private/\n' },
        [`${h}/feed.xml`]: { body: rss([{ link: `${h}/private/a`, date: fresh }, { link: `${h}/b`, date: fresh }, { link: `${other}/c`, date: fresh }, { link: `${h}/d`, date: fresh }]) },
      },
      pages: { [`${h}/private/a`]: { text: EN }, [`${h}/b`]: { text: EN }, [`${other}/c`]: { text: EN }, [`${h}/d`]: { text: EN } },
    });
    const out = await run({ nicheId: id, language: 'en' });
    expect(out).toEqual({ fetched: 4, eligible: 3, rejected: { ...zero, fetch_failed: 1 } });
    expect((await candidates(id)).find((c) => c.url === `${h}/private/a`)).toMatchObject({ status: 'rejected', reject_reason: 'fetch_failed' });
    expect(fx.requests.some((r) => r.url === `${h}/private/a`)).toBe(false);
    for (const origin of [h, other]) {
      const times = fx.requests.filter((r) => r.url.startsWith(origin)).map((r) => r.at);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(2000);
    }
    // robots.txt, the feed and two pages on the first host: four requests, 2 s apart.
    expect(fx.requests.filter((r) => r.url.startsWith(h)).map((r) => r.at - NOW.getTime())).toEqual([0, 2000, 4000, 6000]);
  });

  it('AC6: a failing source records its error and the others still produce candidates', async () => {
    const id = await niche();
    const [down, ok, crawlerless, serpless] = [host(), host(), host(), 'knife sharpening'];
    const downId = await source(id, 'rss', `${down}/feed.xml`);
    const okId = await source(id, 'rss', `${ok}/feed.xml`);
    const crawlerId = await source(id, 'rss', `${crawlerless}/feed.xml`);
    const serpId = await source(id, 'serp_query', serpless);
    const { run } = setup({
      resources: {
        [`${down}/robots.txt`]: { status: 404 },
        [`${down}/feed.xml`]: { unreachable: true },
        [`${ok}/feed.xml`]: { body: rss([{ link: `${ok}/a`, date: ago(HOUR) }]) },
        [`${crawlerless}/feed.xml`]: { body: rss([{ link: `${crawlerless}/a`, date: ago(HOUR) }]) },
      },
      pages: { [`${ok}/a`]: { text: EN }, [`${crawlerless}/a`]: { crawlerDown: true } },
    });
    const out = await run({ nicheId: id, language: 'en' });
    expect(out).toEqual({ fetched: 1, eligible: 1, rejected: zero });
    expect((await candidates(id)).map((c) => c.url)).toEqual([`${ok}/a`]);
    expect(await registryRow(okId)).toEqual({ last_ok_at: NOW, last_error: null });
    expect((await registryRow(downId)).last_error).toMatch(/ECONNREFUSED/);
    expect((await registryRow(crawlerId)).last_error).toMatch(/^crawler: crawler not reachable/);
    expect((await registryRow(serpId)).last_error).toBe('search provider not configured');
    for (const failed of [downId, crawlerId, serpId]) expect((await registryRow(failed)).last_ok_at).toBeNull();
    expect(logs.filter((l) => l.msg === 'source failed')).toHaveLength(3);
  });

  it('AC6: a working source clears an earlier error', async () => {
    const id = await niche();
    const h = host();
    const reg = await source(id, 'rss', `${h}/feed.xml`);
    await db.pool.query(`update source_registry set last_error = 'old failure' where id = $1`, [reg]);
    await setup({ resources: { [`${h}/feed.xml`]: { body: rss([]) } } }).run({ nicheId: id, language: 'en' });
    expect(await registryRow(reg)).toEqual({ last_ok_at: NOW, last_error: null });
  });

  it('a search query and a sitemap give candidates too', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'serp_query', 'kitchen knife care');
    await source(id, 'sitemap', `${h}/sitemap.xml`);
    const search: SearchProvider = { name: 'fixture', search: vi.fn(async () => [{ url: `${h}/found`, title: 'Found' }]) };
    const { run } = setup(
      {
        resources: {
          [`${h}/sitemap.xml`]: {
            body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"><url><loc>${h}/mapped</loc><lastmod>2026-12-21</lastmod></url><url><loc>${h}/news</loc><news:news><news:publication_date>${new Date(NOW.getTime() - HOUR).toISOString()}</news:publication_date></news:news></url></urlset>`,
          },
        },
        pages: { [`${h}/found`]: { text: EN, publishedAt: new Date(NOW.getTime() - HOUR).toISOString() }, [`${h}/mapped`]: { text: EN }, [`${h}/news`]: { text: EN } },
      },
      { search },
    );
    const out = await run({ nicheId: id, language: 'en' });
    // `lastmod` is not a publication date: the mapped page without one is stale.
    expect(out).toEqual({ fetched: 3, eligible: 2, rejected: { ...zero, stale: 1 } });
    expect(search.search).toHaveBeenCalledWith('kitchen knife care', 'en');
  });

  it('an item without an http(s) URL is fetch_failed; a site 5xx stores nothing and is tried again next run', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const feed = { body: rss([{ link: `ftp://${h.slice(8)}/file`, date: ago(HOUR) }, { title: 'no link at all', date: ago(HOUR) }, { link: `${h}/busy`, date: ago(HOUR) }]) };
    const first = await setup({ resources: { [`${h}/feed.xml`]: feed }, pages: { [`${h}/busy`]: { status: 503 } } }).run({ nicheId: id, language: 'en' });
    expect(first).toEqual({ fetched: 2, eligible: 0, rejected: { ...zero, fetch_failed: 2 } });
    expect((await candidates(id)).map((c) => [c.url, c.reject_reason])).toEqual([[`ftp://${h.slice(8)}/file`, 'fetch_failed']]);
    const second = await setup({ resources: { [`${h}/feed.xml`]: feed }, pages: { [`${h}/busy`]: { text: EN } } }).run({ nicheId: id, language: 'en' });
    // The ftp item is known now; the item with no URL has nothing to key a row on and counts again.
    expect(second).toEqual({ fetched: 2, eligible: 1, rejected: { ...zero, fetch_failed: 1 } });
  });

  it('HTTP 408, 429 and 5xx are temporary: no row, last_error on the source, and the next run tries again', async () => {
    const id = await niche();
    const h = host();
    const reg = await source(id, 'rss', `${h}/feed.xml`);
    const fresh = ago(HOUR);
    const feed = { body: rss(['slow', 'limited', 'busy', 'fine'].map((p) => ({ link: `${h}/${p}`, date: fresh }))) };
    const first = await setup({
      resources: { [`${h}/feed.xml`]: feed },
      pages: { [`${h}/slow`]: { status: 408 }, [`${h}/limited`]: { status: 429 }, [`${h}/busy`]: { status: 503 }, [`${h}/fine`]: { text: EN } },
    }).run({ nicheId: id, language: 'en' });
    expect(first).toEqual({ fetched: 1, eligible: 1, rejected: zero });
    expect((await candidates(id)).map((c) => c.url)).toEqual([`${h}/fine`]);
    expect(await registryRow(reg)).toEqual({ last_ok_at: null, last_error: '3 page(s) not reachable (no answer, HTTP 408, 429 or 5xx); tried again next run' });

    const page = { text: EN };
    const second = await setup({ resources: { [`${h}/feed.xml`]: feed }, pages: { [`${h}/slow`]: page, [`${h}/limited`]: page, [`${h}/busy`]: page } }).run({
      nicheId: id,
      language: 'en',
    });
    expect(second).toEqual({ fetched: 3, eligible: 3, rejected: zero });
    expect(await registryRow(reg)).toEqual({ last_ok_at: NOW, last_error: null });
  });

  it('a date more than 1 h in the future counts as missing, so the item is stale', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'rss', `${h}/feed.xml`);
    const { run } = setup({
      resources: { [`${h}/feed.xml`]: { body: rss([{ link: `${h}/soon`, date: ago(-30 * 60_000) }, { link: `${h}/tomorrow`, date: ago(-24 * HOUR) }, { link: `${h}/page-ahead` }]) } },
      pages: {
        [`${h}/soon`]: { text: EN },
        [`${h}/tomorrow`]: { text: EN },
        [`${h}/page-ahead`]: { text: EN, publishedAt: new Date(NOW.getTime() + 2 * HOUR).toISOString() },
      },
    });
    expect(await run({ nicheId: id, language: 'en' })).toEqual({ fetched: 3, eligible: 1, rejected: { ...zero, stale: 2 } });
    expect((await candidates(id)).filter((c) => c.status === 'eligible').map((c) => c.url)).toEqual([`${h}/soon`]);
  });

  it('a page that is gone (4xx) is fetch_failed', async () => {
    const id = await niche();
    const h = host();
    await source(id, 'site', `${h}/missing`);
    expect(await setup({}).run({ nicheId: id, language: 'en' })).toEqual({ fetched: 1, eligible: 0, rejected: { ...zero, fetch_failed: 1 } });
  });

  it('only the given registry rows run, and disabled rows never do', async () => {
    const id = await niche();
    const [a, b, c] = [host(), host(), host()];
    const ra = await source(id, 'site', `${a}/p`);
    await source(id, 'site', `${b}/p`);
    const rc = await source(id, 'site', `${c}/p`);
    await db.pool.query(`update source_registry set enabled = false where id = $1`, [rc]);
    const page = { text: EN, publishedAt: new Date(NOW.getTime() - HOUR).toISOString() };
    const pages = { [`${a}/p`]: page, [`${b}/p`]: page, [`${c}/p`]: page };
    expect((await setup({ pages }).run({ nicheId: id, language: 'en', registryIds: [ra, rc] })).fetched).toBe(1);
    expect((await candidates(id)).map((x) => x.url)).toEqual([`${a}/p`]);
    expect((await setup({ pages }).run({ nicheId: id, language: 'en' })).fetched).toBe(1);
    expect((await candidates(id)).map((x) => x.url).sort()).toEqual([`${a}/p`, `${b}/p`].sort());
  });

  it.each([
    ['a non-uuid niche', { nicheId: 'niche-1', language: 'en' }, /nicheId/],
    ['another language', { nicheId: randomUUID(), language: 'fr' }, /language/],
    ['no payload', undefined, /\(root\)/],
  ])('AC7: %s is refused before anything runs', async (_name, payload, field) => {
    const { run, fx } = setup({});
    const error = await run(payload).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiscoverInputError);
    expect((error as Error).message).toMatch(field);
    expect(fx.requests).toEqual([]);
  });

  it('AC7: an unknown niche is refused', async () => {
    await expect(setup({}).run({ nicheId: randomUUID(), language: 'en' })).rejects.toThrow(/nicheId: unknown niche/);
  });

  describe('on pg-boss', () => {
    let boss: PgBoss;
    beforeAll(async () => {
      boss = new PgBoss({ connectionString: db.runtimeUrl, ...bossStorage, instanceName: `discover-${randomUUID()}`, max: 3 });
      await boss.start();
    });
    afterAll(async () => {
      await boss.stop({ graceful: false, timeout: 1_000 });
    });

    const waitFor = async <T>(check: () => Promise<T | undefined>): Promise<T> => {
      for (let i = 0; i < 200; i++) {
        const value = await check();
        if (value !== undefined) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('timed out');
    };

    it('AC7: an invalid job fails once and is never retried; a valid one completes with its counts', async () => {
      const id = await niche();
      const h = host();
      await source(id, 'site', `${h}/p`);
      const { deps } = setup({ pages: { [`${h}/p`]: { text: EN, publishedAt: new Date(NOW.getTime() - HOUR).toISOString() } } });
      const runs = vi.fn(deps.web);
      await registerDiscover(boss, { ...deps, web: runs });

      const badId = await boss.send(DISCOVER_QUEUE, { nicheId: 'not-a-uuid', language: 'en' });
      const bad = await waitFor(async () => {
        const job = await boss.getJobById(DISCOVER_QUEUE, badId!);
        return job?.state === 'failed' ? job : undefined;
      });
      expect(bad.retryCount).toBe(0);
      expect(bad.retryLimit).toBe(0);
      expect(logs.find((l) => l.msg === 'job failed')?.extra).toMatchObject({ job: DISCOVER_QUEUE, id: badId });

      const goodId = await queueDiscover(boss, { nicheId: id, language: 'en' });
      const good = await waitFor(async () => {
        const job = await boss.getJobById(DISCOVER_QUEUE, goodId!);
        return job?.state === 'completed' ? job : undefined;
      });
      expect(good.output).toEqual({ fetched: 1, eligible: 1, rejected: zero });
      expect(runs).toHaveBeenCalledTimes(1);
    });

    it('queueDiscover refuses an invalid payload before sending, and the sweep queues each niche once', async () => {
      await expect(queueDiscover(boss, { nicheId: 'x', language: 'en' } as never)).rejects.toThrow();
      // The previous test's worker would run the swept jobs and let a second sweep queue again.
      await boss.offWork(DISCOVER_QUEUE);
      const id = await niche();
      await source(id, 'site', `${host()}/p`);
      // A queue without a worker, so the sweep's jobs stay queued and a second sweep cannot double them.
      const idle = new PgBoss({ connectionString: db.runtimeUrl, ...bossStorage, instanceName: `idle-${randomUUID()}`, max: 2 });
      await idle.start();
      try {
        await idle.createQueue(DISCOVER_QUEUE, { policy: 'exclusive', retryLimit: 0 });
        await idle.deleteAllJobs(DISCOVER_QUEUE);
        const first = await sweepDiscover(idle, rw);
        expect(first.queued).toBe(first.targets);
        expect(first.targets).toBeGreaterThan(0);
        const [job] = await idle.findJobs(DISCOVER_QUEUE, { key: `${id}:en` });
        expect(job?.data).toEqual({ nicheId: id, language: 'en' });
        expect((await sweepDiscover(idle, rw)).queued).toBe(0);
      } finally {
        await idle.stop({ graceful: false, timeout: 1_000 });
      }
    });
  });
});
