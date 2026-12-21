import { XMLParser } from 'fast-xml-parser';
import Parser from 'rss-parser';

/**
 * Feed and sitemap parsing for `source.discover` (nuoikenh#103): what each lists, as found. The URLs
 * are canonicalised and the dates checked by the job, never here.
 */

export interface ListedItem {
  url: string | null;
  title: string | null;
  /** The publication date the listing states, if any. */
  publishedAt: string | null;
}

const text = (value: unknown): string | null => {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object' && '#text' in value) return text((value as { '#text': unknown })['#text']);
  return null;
};

/** RSS 2.0, RSS 1.0 or Atom items: link, title and the item's date (`isoDate`, else `pubDate`). */
export async function parseFeed(xml: string): Promise<ListedItem[]> {
  const feed = await new Parser().parseString(xml);
  return feed.items.map((item) => ({
    url: text(item.link) ?? text(item.guid),
    title: text(item.title),
    publishedAt: text(item.isoDate) ?? text(item.pubDate),
  }));
}

export interface ParsedSitemap {
  items: ListedItem[];
  /** Child sitemaps, for a sitemap index. */
  sitemaps: string[];
}

const xml = new XMLParser({
  ignoreAttributes: true,
  processEntities: true,
  isArray: (name) => name === 'url' || name === 'sitemap',
});

/**
 * A sitemap (`urlset`) or sitemap index. The date is the Google News `news:publication_date` only:
 * `lastmod` says when the page last changed, not when it was published, so it is not used.
 */
export function parseSitemap(body: string): ParsedSitemap {
  const doc = xml.parse(body) as Record<string, unknown>;
  const urlset = doc['urlset'] as { url?: Array<Record<string, unknown>> } | undefined;
  const index = doc['sitemapindex'] as { sitemap?: Array<Record<string, unknown>> } | undefined;
  if (!urlset && !index) throw new Error('not a sitemap: no urlset or sitemapindex');
  const items = (urlset?.url ?? []).map((entry) => {
    const news = entry['news:news'] as Record<string, unknown> | undefined;
    return { url: text(entry['loc']), title: text(news?.['news:title']), publishedAt: text(news?.['news:publication_date']) };
  });
  const sitemaps = (index?.sitemap ?? []).map((entry) => text(entry['loc'])).filter((loc): loc is string => loc !== null);
  return { items, sitemaps };
}
