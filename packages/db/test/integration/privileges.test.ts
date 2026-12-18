import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

const DENIED = '42501'; // insufficient_privilege

describe('the app role', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  // Runs `sql` as `app` in a transaction that is always rolled back.
  const asApp = async (sql: string, values: unknown[] = []) => {
    const client: pg.PoolClient = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role app');
      return await client.query(sql, values);
    } finally {
      await client.query('rollback');
      client.release();
    }
  };

  it('inserts and reads audit, ledger and hold rows', async () => {
    await expect(asApp(`insert into audit_log (actor_kind, actor, action, subject_type) values ('job', 'x', 'y', 'z')`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp(`insert into cost_ledger (occurred_at, kind, provider, units, unit, cost_usd) values (now(), 'tts', 'flite', 1, 's', 0)`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp(`insert into legal_holds (basis, set_by) values ('b', 'owner')`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp('select * from policy_config_current')).resolves.toMatchObject({ rowCount: 6 });
  });

  it.each(['audit_log', 'cost_ledger', 'legal_holds', 'policy_config', 'policy_keys'])('gets permission denied on update and delete of %s', async (table) => {
    await expect(asApp(`update ${table} set created_at = created_at`.replace('policy_keys set created_at = created_at', 'policy_keys set description = description'))).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`delete from ${table}`)).rejects.toMatchObject({ code: DENIED });
  });

  it('cannot write policy rows directly: changes go through set_policy', async () => {
    await expect(
      asApp(`insert into policy_config (key, version, value, changed_by_kind, changed_by, reason) values ('history.window_days', 9, '1', 'owner', 'o', 'r')`),
    ).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`insert into policy_keys (key, description, value_schema) values ('a.b', 'd', 'days')`)).rejects.toMatchObject({ code: DENIED });
    await expect(asApp(`select set_policy('history.window_days', '45', 'owner', 'owner', 'through the function')`)).resolves.toMatchObject({ rowCount: 1 });
  });

  it('can run the purge and release functions, nothing else in the schema', async () => {
    await expect(asApp('select retention_audit_purge()')).resolves.toMatchObject({ rowCount: 1 });
    await expect(asApp('truncate audit_log')).rejects.toMatchObject({ code: DENIED });
  });
});
