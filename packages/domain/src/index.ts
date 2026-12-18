/**
 * Domain rules shared by every module (channels, sourcing, writing, rights, media, review,
 * publishing, metrics): types, zod schemas and pure functions. See 10-architecture/architecture.md §3.
 */
export {
  isPolicyValueSchemaName,
  parsePolicyValue,
  PolicyValueError,
  policyValueSchemas,
  type PolicyValueSchemaName,
} from './policy.js';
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
