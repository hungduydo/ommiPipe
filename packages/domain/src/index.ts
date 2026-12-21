/**
 * Domain rules shared by every module (channels, sourcing, writing, rights, media, review,
 * publishing, metrics): types, zod schemas and pure functions. See 10-architecture/architecture.md §3.
 */
export {
  ACTIVATION_SCOPES,
  activationReasons,
  DRY_RUN_PLATFORMS,
  isMvpPlatform,
  isUsableToken,
  MVP_PLATFORMS,
  publishModeOf,
  type ActivationInput,
  type ActivationReason,
  type ActivationToken,
  type MvpPlatform,
  type PublishMode,
} from './activation.js';
export {
  channelSettingsPatchSchema,
  LANGUAGE_TAG,
  nicheCreateSchema,
  postingPlanSchema,
  SUPPORTED_LANGUAGES,
  timeZoneSchema,
  type ChannelSettingsPatch,
  type NicheCreate,
  type PostingPlan,
  type SupportedLanguage,
} from './channel.js';
export {
  isOAuthPlatform,
  missingScopes,
  OAUTH_PLATFORMS,
  oauthStartQuerySchema,
  REQUIRED_SCOPES,
  THREADS_REFRESH_AFTER_DAYS,
  type OAuthPlatform,
  type OAuthStartQuery,
} from './oauth.js';
export {
  isPolicyValueSchemaName,
  parsePolicyValue,
  PolicyValueError,
  policyValueSchemas,
  type PolicyValueSchemaName,
} from './policy.js';
export {
  addDays,
  PLAN_RUN_LOCAL_TIME,
  planSlots,
  POSTING_WINDOWS,
  SCHEDULE_HORIZON_DAYS,
  type PlannedSlot,
  type Platform,
  type PostingWindows,
  type SlotKind,
} from './schedule.js';
export {
  briefClaimSchema,
  briefCreditSchema,
  briefIssues,
  coreBriefSchema,
  MIN_BRIEF_CLAIMS,
  type BriefIssue,
  type CoreBrief,
} from './brief.js';
export {
  AI_ISM_CATEGORIES,
  aiIsmListSchema,
  conflictingPhrases,
  VOICE_PROFILE_EXAMPLE,
  VOICE_PROFILE_MAX_BYTES,
  voiceProfileDraftSchema,
  voiceProfileIssues,
  voiceProfileSchema,
  type AiIsmList,
  type VoiceProfile,
  type VoiceProfileDraft,
  type VoiceProfileIssue,
} from './voice.js';
export {
  canonicalUrl,
  discoverInputSchema,
  discoverOutputSchema,
  freshnessKeyOf,
  isFresh,
  LANGUAGE_CONFIDENCE_MIN,
  parsePublishedAt,
  pickCanonical,
  REJECT_REASONS,
  SOURCE_KINDS,
  SOURCE_TYPES,
  type DiscoverInput,
  type DiscoverOutput,
  type RejectReason,
  type SourceKind,
  type SourceType,
} from './sourcing.js';
