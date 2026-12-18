import { z } from 'zod';
import { aiIsmListSchema } from './voice.js';

/**
 * Zod schemas for `policy_config` values, by the name stored in `policy_keys.value_schema`
 * (data-model.md §11). The app validates a value here before it calls `set_policy`; the database
 * only knows that the key exists.
 */
export const policyValueSchemas = {
  /** A cosine-similarity threshold. */
  cosine: z.number().min(0).max(1),
  /** A whole number of days, at least one. */
  days: z.number().int().min(1),
  /** A whole number of months, at least one. */
  months: z.number().int().min(1),
  /** The English editing list, `ai_ism.en` (nuoikenh#92, design #19 §2). */
  ai_ism_list: aiIsmListSchema,
} as const satisfies Record<string, z.ZodType>;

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
  return result.data;
}
