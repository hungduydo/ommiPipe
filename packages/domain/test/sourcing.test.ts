import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalUrl,
  discoverInputSchema,
  discoverOutputSchema,
  freshnessKeyOf,
  isFresh,
  parsePublishedAt,
  pickCanonical,
} from '../src/index.js';

// nuoikenh#103 (design #62 §5): the URL every candidate is stored, hashed and compared under.
describe('canonicalUrl', () => {
  it.each([
    ['lower-cases the scheme and host', 'HTTPS://News.Example.COM/Story', 'https://news.example.com/Story'],
    ['keeps the path case', 'https://example.com/A/B', 'https://example.com/A/B'],
    ['drops the default https port', 'https://example.com:443/a', 'https://example.com/a'],
    ['drops the default http port', 'http://example.com:80/a', 'http://example.com/a'],
    ['keeps another port', 'https://example.com:8443/a', 'https://example.com:8443/a'],
    ['drops the fragment', 'https://example.com/a#section-2', 'https://example.com/a'],
    ['drops utm_* parameters', 'https://example.com/a?utm_source=x&utm_medium=y&UTM_Campaign=z', 'https://example.com/a'],
    ['drops fbclid and gclid', 'https://example.com/a?fbclid=1&gclid=2', 'https://example.com/a'],
    ['drops mc_* and ref', 'https://example.com/a?mc_cid=1&mc_eid=2&ref=home', 'https://example.com/a'],
    ['keeps other parameters, sorted by key', 'https://example.com/a?z=1&utm_source=x&a=2&m=3', 'https://example.com/a?a=2&m=3&z=1'],
    ['keeps repeated keys in their order', 'https://example.com/a?b=2&a=1&b=1', 'https://example.com/a?a=1&b=2&b=1'],
    ['keeps a parameter merely starting with ref', 'https://example.com/a?referrer=x', 'https://example.com/a?referrer=x'],
    ['strips a trailing slash', 'https://example.com/a/b/', 'https://example.com/a/b'],
    ['strips several trailing slashes', 'https://example.com/a//', 'https://example.com/a'],
    ['keeps the root slash', 'https://example.com/', 'https://example.com/'],
    ['adds the root slash', 'https://example.com', 'https://example.com/'],
    ['trims spaces around the URL', '  https://example.com/a  ', 'https://example.com/a'],
    ['all of it at once', 'HTTPS://Example.com:443/news/story/?utm_source=rss&id=7#top', 'https://example.com/news/story?id=7'],
  ])('%s', (_name, raw, expected) => {
    expect(canonicalUrl(raw)).toBe(expected);
  });

  it('gives one URL for the forms of one article (AC3)', () => {
    const forms = [
      'https://example.com/news/story',
      'https://example.com/news/story/',
      'https://example.com/news/story?utm_source=feed',
      'https://example.com/news/story#comments',
      'HTTPS://EXAMPLE.COM/news/story/?utm_source=feed#comments',
    ];
    expect(new Set(forms.map(canonicalUrl))).toEqual(new Set(['https://example.com/news/story']));
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['not a URL', 'not a url'],
    ['relative', '/news/story'],
    ['ftp', 'ftp://example.com/file'],
    ['javascript', 'javascript:alert(1)'],
    ['mailto', 'mailto:desk@example.com'],
    ['data', 'data:text/html,hi'],
  ])('is null for %s', (_name, raw) => {
    expect(canonicalUrl(raw)).toBeNull();
  });
});

describe('pickCanonical', () => {
  it('uses the final URL after redirects', () => {
    expect(pickCanonical('https://www.example.com/story/?utm_source=x')).toBe('https://www.example.com/story');
  });
  it('uses rel=canonical on the same registered domain', () => {
    expect(pickCanonical('https://m.example.co.uk/story?id=1', 'https://www.example.co.uk/story')).toBe('https://www.example.co.uk/story');
  });
  it('resolves a relative rel=canonical against the final URL', () => {
    expect(pickCanonical('https://example.com/a/b?x=1', '/a/b/')).toBe('https://example.com/a/b');
  });
  it('ignores rel=canonical on another site', () => {
    expect(pickCanonical('https://example.com/story', 'https://other.com/story')).toBe('https://example.com/story');
  });
  it('ignores a rel=canonical on a sibling under a public suffix', () => {
    expect(pickCanonical('https://a.github.io/story', 'https://b.github.io/story')).toBe('https://a.github.io/story');
  });
  it('ignores a rel=canonical that is not http(s)', () => {
    expect(pickCanonical('https://example.com/story', 'javascript:alert(1)')).toBe('https://example.com/story');
  });
  it('is null when the final URL is not http(s)', () => {
    expect(pickCanonical('ftp://example.com/story', 'https://example.com/story')).toBeNull();
  });
});

describe('isFresh (design #62 §6)', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const HOUR = 3_600_000;

  it('is fresh exactly at the 72 h cutoff and stale one second later (AC2)', () => {
    expect(isFresh(ago(72 * HOUR), now, 3)).toBe(true);
    expect(isFresh(ago(72 * HOUR + 1000), now, 3)).toBe(false);
  });
  it('is stale at 5 days for news (AC1)', () => {
    expect(isFresh(ago(5 * 24 * HOUR), now, 3)).toBe(false);
  });
  it('uses the reference window', () => {
    expect(isFresh(ago(300 * 24 * HOUR), now, 365)).toBe(true);
    expect(isFresh(ago(366 * 24 * HOUR), now, 365)).toBe(false);
  });
  it('is stale with no date or an invalid date (AC2)', () => {
    expect(isFresh(null, now, 3)).toBe(false);
    expect(isFresh(undefined, now, 3)).toBe(false);
    expect(isFresh(new Date('nope'), now, 3)).toBe(false);
  });
  it('accepts a little clock skew but not a date far in the future', () => {
    expect(isFresh(new Date(now.getTime() + 30 * 60_000), now, 3)).toBe(true);
    expect(isFresh(new Date(now.getTime() + 2 * HOUR), now, 3)).toBe(false);
  });
});

describe('parsePublishedAt', () => {
  it('reads RFC 822 and ISO 8601 dates', () => {
    expect(parsePublishedAt('Mon, 21 Dec 2026 09:30:00 GMT')?.toISOString()).toBe('2026-12-21T09:30:00.000Z');
    expect(parsePublishedAt('2026-12-21T09:30:00+07:00')?.toISOString()).toBe('2026-12-21T02:30:00.000Z');
  });
  it('is null for nothing or not a date', () => {
    expect(parsePublishedAt(undefined)).toBeNull();
    expect(parsePublishedAt('  ')).toBeNull();
    expect(parsePublishedAt('yesterday-ish')).toBeNull();
  });
});

describe('freshnessKeyOf', () => {
  it('maps each source type to a window', () => {
    expect(freshnessKeyOf('news')).toBe('freshness.news_days');
    expect(freshnessKeyOf('other')).toBe('freshness.news_days');
    expect(freshnessKeyOf('reference')).toBe('freshness.reference_days');
    expect(freshnessKeyOf('data')).toBe('freshness.reference_days');
  });
});

describe('the source.discover contract', () => {
  const nicheId = randomUUID();
  it('accepts a niche, English and optional registry ids', () => {
    expect(discoverInputSchema.parse({ nicheId, language: 'en' })).toEqual({ nicheId, language: 'en' });
    expect(discoverInputSchema.parse({ nicheId, language: 'en', registryIds: [nicheId] }).registryIds).toEqual([nicheId]);
  });
  it.each([
    ['a non-uuid niche', { nicheId: 'niche-1', language: 'en' }, 'nicheId'],
    ['no niche', { language: 'en' }, 'nicheId'],
    ['another language (AC7)', { nicheId, language: 'fr' }, 'language'],
    ['an empty registry list', { nicheId, language: 'en', registryIds: [] }, 'registryIds'],
    ['a non-uuid registry id', { nicheId, language: 'en', registryIds: ['x'] }, 'registryIds'],
  ])('rejects %s, naming the field', (_name, input, field) => {
    const result = discoverInputSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path[0]).toBe(field);
  });
  it('rejects an unknown key', () => {
    expect(discoverInputSchema.safeParse({ nicheId, language: 'en', extra: 1 }).success).toBe(false);
  });

  const rejected = { wrong_language: 1, stale: 2, fetch_failed: 0, unverifiable: 0, off_niche: 0, duplicate: 0 };
  it('accepts an output whose counts add up', () => {
    expect(discoverOutputSchema.parse({ fetched: 5, eligible: 2, rejected })).toEqual({ fetched: 5, eligible: 2, rejected });
  });
  it('rejects an output whose counts do not add up, or that misses a reason', () => {
    expect(discoverOutputSchema.safeParse({ fetched: 6, eligible: 2, rejected }).success).toBe(false);
    const missing = Object.fromEntries(Object.entries(rejected).filter(([reason]) => reason !== 'duplicate'));
    expect(discoverOutputSchema.safeParse({ fetched: 5, eligible: 2, rejected: missing }).success).toBe(false);
  });
});
