import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parsePolicyValue } from '@nuoikenh/domain';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// nuoikenh#80: set_policy refuses, in the database, every value the app refuses. Each call runs as
// app_rw, the login of the api and worker, bypassing the app's own zod check.
const INVALID = '22023';

describe('set_policy value check (nuoikenh#80)', () => {
  let db: TestDatabase;
  let rw: pg.Client;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    rw = new pg.Client({ connectionString: db.runtimeUrl });
    await rw.connect();
  });
  afterAll(async () => {
    await rw.end();
    await db.drop();
  });

  const setPolicy = (key: string, value: string | null) =>
    rw.query<{ version: number }>(`select set_policy($1, $2::jsonb, 'owner', 'owner', 'nuoikenh#80 test') as version`, [key, value]);

  /** What "no change" means in the ACs: no new policy version and no new audit row. */
  const state = async (key: string) => {
    const { rows } = await db.pool.query<{ versions: number; current: number | null; audits: number }>(
      `select (select count(*)::int from policy_config where key = $1) as versions,
              (select max(version) from policy_config where key = $1) as current,
              (select count(*)::int from audit_log where action = 'policy.changed' and subject_id = $1) as audits`,
      [key],
    );
    return rows[0]!;
  };

  describe('AC1: an invalid value is refused with 22023 naming the key, and nothing changes', () => {
    it.each([
      ['retention.audit_months', '1', 'below the 24-month floor'],
      ['retention.audit_months', '23', 'one below the floor'],
      ['retention.audit_months', '23.5', 'not a whole number'],
      ['retention.audit_months', '121', 'over the 120-month limit'],
      ['dedupe.source_near_duplicate', '"0.9"', 'a JSON string'],
      ['collision.same_platform', '1.5', 'above 1'],
      ['history.channel_repeat', '-0.1', 'below 0'],
      ['history.window_days', '0', 'below 1'],
      ['history.window_days', '7.5', 'not a whole number'],
      ['history.window_days', '"90"', 'a JSON string'],
      ['history.window_days', '731', 'over the 730-day limit'],
      ['history.window_days', '2147483648', 'over the integer range the purge reads'],
      ['collision.band_low', 'true', 'a boolean'],
      ['collision.band_low', '[0.5]', 'an array'],
      ['collision.band_low', '{"value": 0.5}', 'an object'],
      ['collision.band_low', 'null', 'JSON null'],
      ['collision.band_low', null, 'SQL NULL'],
      ['retention.audit_months', null, 'SQL NULL'],
    ] as Array<[string, string | null, string]>)('%s = %s (%s)', async (key, value) => {
      const before = await state(key);
      const error = await setPolicy(key, value).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ code: INVALID });
      expect((error as Error).message).toContain(key);
      expect(await state(key)).toEqual(before);
    });
  });

  describe('AC2: a valid value is the next version with one audit row, boundaries included', () => {
    it.each([
      ['retention.audit_months', '24', 24],
      ['retention.audit_months', '36', 36],
      ['retention.audit_months', '120', 120],
      ['collision.same_platform', '0', 0],
      ['collision.same_platform', '1', 1],
      ['collision.same_platform', '0.84', 0.84],
      ['history.window_days', '1', 1],
      ['history.window_days', '730', 730],
    ])('%s = %s', async (key, value, stored) => {
      const before = await state(key);
      const { rows } = await setPolicy(key, value);
      expect(rows[0]!.version).toBe(before.current! + 1);
      expect(await state(key)).toEqual({ versions: before.versions + 1, current: before.current! + 1, audits: before.audits + 1 });
      const current = await db.pool.query(`select value from policy_config_current where key = $1`, [key]);
      expect(current.rows[0].value).toBe(stored);
    });

    it('stores 24.0 and 2.4e1 on retention.audit_months as the integer 24, and the purge then runs (TL ruling, AC5)', async () => {
      for (const written of ['24.0', '2.4e1']) {
        await setPolicy('retention.audit_months', written);
        const current = await db.pool.query<{ text: string }>(
          `select value::text as text from policy_config_current where key = 'retention.audit_months'`,
        );
        expect(current.rows[0]!.text).toBe('24');
        const audit = await db.pool.query<{ text: string }>(
          `select details->>'new' as text from audit_log
            where action = 'policy.changed' and subject_id = 'retention.audit_months' order by created_at desc, id desc limit 1`,
        );
        expect(audit.rows[0]!.text).toBe('24');
        await expect(rw.query(`select retention_audit_purge(now()) as deleted`)).resolves.toMatchObject({ rows: [{ deleted: 0 }] });
      }
    });

    it('stores a cosine as written', async () => {
      await setPolicy('history.channel_repeat', '0.850');
      const current = await db.pool.query<{ text: string }>(`select value::text as text from policy_config_current where key = 'history.channel_repeat'`);
      expect(current.rows[0]!.text).toBe('0.850');
    });

    it('still refuses an unknown key with the foreign key, not the value check', async () => {
      await expect(setPolicy('no.such_key', '1')).rejects.toMatchObject({ code: '23503' });
    });
  });

  it('AC3: the six values seeded in 0000, ai_ism.en from 0007 (nuoikenh#92) and the two freshness windows from 0014 (nuoikenh#103) all pass the check', async () => {
    const fresh = await createTestDatabase(inject('postgresUrl'));
    try {
      const { rows } = await fresh.pool.query<{ key: string; ok: boolean }>(
        `select c.key, policy_value_ok(k.value_schema, c.key, c.value) as ok
           from policy_config_current c join policy_keys k using (key) order by c.key`,
      );
      expect(rows.map((r) => r.key)).toContain('ai_ism.en');
      expect(rows.map((r) => r.key)).toEqual(expect.arrayContaining(['freshness.news_days', 'freshness.reference_days']));
      expect(rows).toHaveLength(9);
      expect(rows.filter((r) => !r.ok)).toEqual([]);
    } finally {
      await fresh.drop();
    }
  });

  it('AC4: a key with an unknown value_schema is refused for any value, and nothing changes', async () => {
    await db.pool.query(`insert into policy_keys (key, description, value_schema) values ('test.share', 'A share in percent.', 'percent')`);
    for (const value of ['5', '0.5', '"5"', null]) {
      const before = await state('test.share');
      await expect(setPolicy('test.share', value)).rejects.toMatchObject({ code: INVALID });
      expect(await state('test.share')).toEqual(before);
    }
  });

  describe('AC5: the app (zod) and the database give the same answer on every case', () => {
    const e = (pattern: unknown, category: unknown = 'vague_phrasing', action: unknown = 'examine') => ({ pattern, category, action });
    const list = (...entries: unknown[]) => JSON.stringify(entries);
    const aiIsm: Array<[json: string, valid: boolean]> = [
      [list(e('delve into')), true],
      [list(e('delve into'), e('in today\'s fast-paced world', 'stock_opening', 'start with the event')), true],
      [list(e('café'), e('cafe')), true],
      [list(e('  delve into  ')), true],
      ['[]', false],
      ['{"pattern": "delve into", "category": "vague_phrasing", "action": "examine"}', false],
      ['null', false],
      ['5', false],
      [list('delve into'), false],
      [list(e('')), false],
      [list(e('   ')), false],
      [list(e('\t\n')), false],
      [list(e('\u00a0\u3000')), false],
      [list(e('delve into', 'vague_phrasing', '')), false],
      [list(e('delve into', 'vague_phrasing', ' ')), false],
      [list(e('delve into', 'clichés')), false],
      [list(e(5)), false],
      [list(e('delve into', 'vague_phrasing', null)), false],
      [list({ pattern: 'delve into', category: 'vague_phrasing' }), false],
      [list({ ...e('delve into'), severity: 'high' }), false],
      [list(e('Delve into'), e('delve into')), false],
      [list(e(' delve into'), e('delve into ')), false],
      [list(e('CAFÉ'), e('café')), false],
      [list(e('x'.repeat(40 * 1024))), false],
    ];

    const cases: Array<[key: string, schema: string, json: string, valid: boolean]> = [
      // retention.audit_months: months with the 24 floor
      ['retention.audit_months', 'months', '1', false],
      ['retention.audit_months', 'months', '23', false],
      ['retention.audit_months', 'months', '23.5', false],
      ['retention.audit_months', 'months', '24', true],
      ['retention.audit_months', 'months', '24.0', true],
      ['retention.audit_months', 'months', '2.4e1', true],
      ['retention.audit_months', 'months', '"24"', false],
      ['retention.audit_months', 'months', '120', true],
      ['retention.audit_months', 'months', '121', false],
      ['retention.audit_months', 'months', '120.0', true],
      // a months key without a floor
      ['other.months', 'months', '1', true],
      ['other.months', 'months', '0', false],
      ['other.months', 'months', '121', false],
      // cosine
      ['dedupe.source_near_duplicate', 'cosine', '"0.9"', false],
      ['collision.same_platform', 'cosine', '1.5', false],
      ['history.channel_repeat', 'cosine', '-0.1', false],
      ['collision.same_platform', 'cosine', '0', true],
      ['collision.same_platform', 'cosine', '-0', true],
      ['collision.same_platform', 'cosine', '1', true],
      ['collision.same_platform', 'cosine', '0.84', true],
      ['collision.same_platform', 'cosine', '1e400', false],
      // days
      ['history.window_days', 'days', '0', false],
      ['history.window_days', 'days', '7.5', false],
      ['history.window_days', 'days', '1', true],
      ['history.window_days', 'days', '90.0', true],
      ['history.window_days', 'days', '730', true],
      ['history.window_days', 'days', '731', false],
      ['history.window_days', 'days', '2147483648', false],
      ['history.window_days', 'days', '1e400', false],
      // not numbers at all
      ['history.window_days', 'days', 'null', false],
      ['history.window_days', 'days', 'true', false],
      ['history.window_days', 'days', '[1]', false],
      ['history.window_days', 'days', '{}', false],
      // an unknown schema
      ['test.share', 'percent', '5', false],
      // ai_ism_list, the value schema of ai_ism.en (nuoikenh#92)
      ...aiIsm.map(([json, valid]): [string, string, string, boolean] => ['ai_ism.en', 'ai_ism_list', json, valid]),
    ];

    const zodSays = (key: string, schema: string, json: string) => {
      try {
        parsePolicyValue(key, schema, JSON.parse(json));
        return true;
      } catch {
        return false;
      }
    };

    it.each(cases)('%s (%s) = %s → %s', async (key, schema, json, valid) => {
      const { rows } = await rw.query<{ ok: boolean }>(`select policy_value_ok($1, $2, $3::jsonb) as ok`, [schema, key, json]);
      expect({ zod: zodSays(key, schema, json), db: rows[0]!.ok }).toEqual({ zod: valid, db: valid });
    });
  });
});
