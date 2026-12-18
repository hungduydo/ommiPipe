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
  briefClaimSchema,
  briefCreditSchema,
  briefIssues,
  coreBriefSchema,
  MIN_BRIEF_CLAIMS,
  type BriefIssue,
  type CoreBrief,
} from './brief.js';
