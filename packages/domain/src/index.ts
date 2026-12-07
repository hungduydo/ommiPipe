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
