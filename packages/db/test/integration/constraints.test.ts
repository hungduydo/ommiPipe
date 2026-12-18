import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// Postgres error codes: not_null_violation, check_violation, invalid_text_representation (bad enum),
// foreign_key_violation, unique_violation.
const NOT_NULL = '23502';
const CHECK = '23514';
const BAD_ENUM = '22P02';
const FOREIGN_KEY = '23503';

const valid = {
  cost_ledger: { occurred_at: '2026-12-01T00:00:00Z', kind: 'llm', provider: 'openai', units: 1200, unit: 'tokens', cost_usd: 0.0024 },
  audit_log: { actor_kind: 'owner', actor: 'owner', action: 'channel.created', subject_type: 'channel' },
  legal_holds: { basis: 'platform dispute', set_by: 'owner' },
  policy_config: { key: 'history.window_days', version: 99, value: 30, changed_by_kind: 'owner', changed_by: 'owner', reason: 'test' },
} as const;
type Table = keyof typeof valid;

const cases: Array<[Table, string, Record<string, unknown>, string]> = [
  ['cost_ledger', 'a negative cost', { cost_usd: -0.01 }, CHECK],
  ['cost_ledger', 'negative units', { units: -1 }, CHECK],
  ['cost_ledger', 'an empty provider', { provider: '' }, CHECK],
  ['cost_ledger', 'an empty unit', { unit: '' }, CHECK],
  ['cost_ledger', 'an unknown kind', { kind: 'gpu' }, BAD_ENUM],
  ['cost_ledger', 'a null occurred_at', { occurred_at: null }, NOT_NULL],
  ['cost_ledger', 'a null cost', { cost_usd: null }, NOT_NULL],
  ['audit_log', 'an empty actor', { actor: '' }, CHECK],
  ['audit_log', 'a null actor', { actor: null }, NOT_NULL],
  ['audit_log', 'an empty action', { action: '' }, CHECK],
  ['audit_log', 'an empty subject type', { subject_type: '' }, CHECK],
  ['audit_log', 'an unknown actor kind', { actor_kind: 'admin' }, BAD_ENUM],
  ['audit_log', 'null details', { details: null }, NOT_NULL],
  ['legal_holds', 'an empty basis', { basis: '' }, CHECK],
  ['legal_holds', 'a null set_by', { set_by: null }, NOT_NULL],
  ['legal_holds', 'an empty subject type', { subject_type: '' }, CHECK],
  ['legal_holds', 'a subject id without a type', { subject_id: 'x' }, CHECK],
  ['legal_holds', 'until before it was set', { until: '2000-01-01T00:00:00Z' }, CHECK],
  ['legal_holds', 'covers_to before covers_from', { covers_from: '2026-02-01T00:00:00Z', covers_to: '2026-01-01T00:00:00Z' }, CHECK],
  ['policy_config', 'version 0', { version: 0 }, CHECK],
  ['policy_config', 'an empty changed_by', { changed_by: '' }, CHECK],
  ['policy_config', 'an empty reason', { reason: '' }, CHECK],
  ['policy_config', 'a null value', { value: null }, NOT_NULL],
  ['policy_config', 'an unknown actor kind', { changed_by_kind: 'admin' }, BAD_ENUM],
  ['policy_config', 'an unknown key', { key: 'no.such_key' }, FOREIGN_KEY],
];

describe('constraints on the four cross-cutting tables', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  const insert = (table: Table, row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    const values = columns.map((c) => {
      const v = row[c];
      return v !== null && typeof v === 'object' ? JSON.stringify(v) : c === 'value' && v !== null ? JSON.stringify(v) : v;
    });
    return db.pool.query(
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
      values,
    );
  };

  it.each(Object.keys(valid) as Table[])('accept a valid %s row', async (table) => {
    await expect(insert(table, { ...valid[table] })).resolves.toMatchObject({ rowCount: 1 });
  });

  it.each(cases)('%s rejects %s', async (table, _what, change, code) => {
    await expect(insert(table, { ...valid[table], ...change })).rejects.toMatchObject({ code });
  });

  it('policy_keys rejects a badly formed key', async () => {
    await expect(
      db.pool.query(`insert into policy_keys (key, description, value_schema) values ('Bad Key', 'x', 'cosine')`),
    ).rejects.toMatchObject({ code: CHECK });
  });
});
