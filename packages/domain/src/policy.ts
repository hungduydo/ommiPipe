import { z } from 'zod';
import { aiIsmListSchema } from './voice.js';

/**
 * Zod schemas for `policy_config` values, by the name stored in `policy_keys.value_schema`
 * (data-model.md §11). The app validates a value here before it calls `set_policy`, and the database
 * applies the same rules in `policy_value_ok()` (nuoikenh#80). A whole number written with a decimal
 * point (`24.0`) is a whole number on both sides; `set_policy` stores it as `24`.
 */
export const policyValueSchemas = {
  /** A cosine-similarity threshold. */
  cosine: z.number().min(0).max(1),
  /** A whole number of days, from 1 to 730 (two years; PO on nuoikenh#80). */
  days: z.number().int().min(1).max(730),
  /** A whole number of months, from 1 to 120 (ten years; PO on nuoikenh#80). */
  months: z.number().int().min(1).max(120),
  /** The English editing list, `ai_ism.en` (nuoikenh#92, design #19 §2). */
  ai_ism_list: aiIsmListSchema,
} as const satisfies Record<string, z.ZodType>;

/**
 * Per-key minimums on top of the schema. `retention.audit_months` keeps audit rows at least 24 months
 * (NFR row 11), the same floor `retention_audit_purge` refuses to go under.
 */
export const policyKeyMinimums: Readonly<Record<string, number>> = {
  'retention.audit_months': 24,
};

export type PolicyValueSchemaName = keyof typeof policyValueSchemas;

export class PolicyValueError extends Error {
  constructor(
    public readonly key: string,
    message: string,
  ) {
    super(`policy ${key}: ${message}`);
    this.name = 'PolicyValueError';
  }
}

export const isPolicyValueSchemaName = (name: string): name is PolicyValueSchemaName =>
  Object.hasOwn(policyValueSchemas, name);

/** Parses `value` for `key` with the schema named `schemaName`; throws `PolicyValueError`. */
export function parsePolicyValue(key: string, schemaName: string, value: unknown): unknown {
  if (!isPolicyValueSchemaName(schemaName)) throw new PolicyValueError(key, `unknown value schema "${schemaName}"`);
  const result = policyValueSchemas[schemaName].safeParse(value);
  if (!result.success) throw new PolicyValueError(key, result.error.issues.map((i) => i.message).join('; '));
  const minimum = Object.hasOwn(policyKeyMinimums, key) ? policyKeyMinimums[key] : undefined;
  if (minimum !== undefined && (result.data as number) < minimum) {
    throw new PolicyValueError(key, `must be at least ${minimum}`);
  }
  return result.data;
}
