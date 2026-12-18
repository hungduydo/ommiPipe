/**
 * Domain rules shared by every module (channels, sourcing, writing, rights, media, review,
 * publishing, metrics): types, zod schemas and pure functions. See 10-architecture/architecture.md §3.
 */
export {
  channelSettingsPatchSchema,
  LANGUAGE_TAG,
  nicheCreateSchema,
  postingPlanSchema,
  SUPPORTED_LANGUAGES,
  type ChannelSettingsPatch,
  type NicheCreate,
  type PostingPlan,
  type SupportedLanguage,
} from './channel.js';
export {
  isPolicyValueSchemaName,
  parsePolicyValue,
  PolicyValueError,
  policyValueSchemas,
  type PolicyValueSchemaName,
} from './policy.js';
