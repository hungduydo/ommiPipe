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
