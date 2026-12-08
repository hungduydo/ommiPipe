import { parsePolicyValue } from '@nuoikenh/domain';
import type { SqlClient } from './sql.js';

export type ActorKind = 'owner' | 'system' | 'job';

export interface PolicyChange {
  key: string;
  value: unknown;
  actorKind: ActorKind;
  actor: string;
  /** Why the value changed; required, and stored with the version and in audit_log. */
  reason: string;
}

export class UnknownPolicyKeyError extends Error {
  constructor(public readonly key: string) {
    super(`unknown policy key "${key}"`);
    this.name = 'UnknownPolicyKeyError';
  }
}

/**
 * Validates `value` against the key's zod schema, then calls `set_policy`, which stores the next
 * version and logs who and why. Returns the new version.
 */
export async function setPolicy(db: SqlClient, change: PolicyChange): Promise<number> {
  const { rows } = await db.query<{ value_schema: string }>(
    'select value_schema from policy_keys where key = $1',
    [change.key],
  );
  const schemaName = rows[0]?.value_schema;
  if (schemaName === undefined) throw new UnknownPolicyKeyError(change.key);
  const value = parsePolicyValue(change.key, schemaName, change.value);
  const result = await db.query<{ version: number }>('select set_policy($1, $2::jsonb, $3, $4, $5) as version', [
    change.key,
    JSON.stringify(value),
    change.actorKind,
    change.actor,
    change.reason,
  ]);
  return result.rows[0]!.version;
}

/** The current value of `key`, or `undefined` when it has none. */
export async function getPolicy(db: SqlClient, key: string): Promise<unknown> {
  const { rows } = await db.query<{ value: unknown }>('select value from policy_config_current where key = $1', [key]);
  return rows[0]?.value;
}
