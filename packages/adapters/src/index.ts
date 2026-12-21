/**
 * One publishing adapter per platform behind a single `PublishAdapter` interface
 * (ADR-010, ADR-018: Facebook Page, Threads, YouTube). Adapters honour `ADAPTERS_MODE`
 * (dry-run by default; local and staging never publish). The publish adapters come with #76; Meta
 * OAuth (connect, check and refresh tokens) is here since nuoikenh#86.
 */
export {
  facebookProvider,
  OAuthProviderError,
  threadsProvider,
  type ConnectedAccount,
  type FacebookConfig,
  type OAuthProvider,
  type OAuthResult,
  type ThreadsConfig,
  type TokenCheck,
} from './meta-oauth.js';
// Sourcing (nuoikenh#103, design #62 §5, §7): feeds, sitemaps, search and pages for source.discover.
export { canonicalLink, crawl4aiPageFetcher, CrawlerUnavailableError, markdownText, type Crawl4aiOptions, type FetchedPage, type PageFetcher } from './sourcing/crawl4ai.js';
export {
  HostRateLimiter,
  MIN_HOST_INTERVAL_MS,
  politeWeb,
  RobotsDisallowedError,
  RobotsGate,
  systemClock,
  type Clock,
  type PoliteWebOptions,
  type SourcingWeb,
} from './sourcing/etiquette.js';
export { parseFeed, parseSitemap, type ListedItem, type ParsedSitemap } from './sourcing/feeds.js';
export { FetchError, fetchHttpClient, SOURCING_USER_AGENT, type FetchHttpOptions, type HttpClient, type HttpResponse } from './sourcing/http.js';
export { chunkText, ELD_DATABASE, eldLanguageDetector, votingDetector, type LanguageDetector, type LanguageGuess } from './sourcing/language.js';
export { noSearchProvider, SearchProviderError, type SearchProvider, type SearchResult } from './sourcing/serp.js';
