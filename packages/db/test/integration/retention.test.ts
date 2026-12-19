import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { purgeAuditLog } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// The fake clock is anchored to the real time: the purge refuses a clock in the future, and
// set_policy and release_legal_hold stamp their own audit rows with now(). Rows the tests place are
// in the past, at least a day from the cutoff.
const BAD_PARAMETER = '22023'; // invalid_parameter_value
const day = 86_400_000;
const NOW = new Date();
const CUTOFF = new Date(NOW);
CUTOFF.setUTCMonth(CUTOFF.getUTCMonth() - 24);
const channelA = '018f6b2a-0000-7000-8000-00000000000a';
const channelB = '018f6b2a-0000-7000-8000-00000000000b';

describe('retention.audit (retention_audit_purge on a fake clock)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
    // audit_log.channel_id references channels since nuoikenh#74.
    const {
      rows: [niche],
    } = await db.pool.query<{ id: string }>(`insert into niches (name) values ('retention') returning id`);
    if (!niche) throw new Error('no niche');
    for (const [id, account] of [
      [channelA, 'a'],
      [channelB, 'b'],
    ]) {
      await db.pool.query(
        `insert into channels (id, niche_id, platform, external_account_id, display_name, language, timezone, status)
         values ($1, $2, 'facebook', $3, $3, 'en', 'UTC', 'active')`,
        [id, niche.id, account],
      );
    }
  });
  afterAll(() => db.drop());

  beforeEach(async () => {
    // The table is insert-only for `app`, but these tests run as the owner.
    await db.pool.query('delete from audit_log');
    await db.pool.query('delete from legal_holds');
  });

  const row = async (name: string, occurredAt: Date, scope: { channel?: string; subjectType?: string; subjectId?: string } = {}) =>
    db.pool.query(
      `insert into audit_log (occurred_at, actor_kind, actor, action, subject_type, subject_id, channel_id) values ($1, 'system', 'test', $2, $3, $4, $5)`,
      [occurredAt, name, scope.subjectType ?? 'post', scope.subjectId ?? null, scope.channel ?? null],
    );
  const left = async () =>
    (await db.pool.query<{ action: string }>(`select action from audit_log where actor = 'test' order by action`)).rows.map((r) => r.action);
  const hold = (fields: Record<string, unknown>) => {
    const columns = ['basis', 'set_by', ...Object.keys(fields)];
    const values = ['dispute', 'owner', ...Object.values(fields)];
    return db.pool.query<{ id: string }>(
      `insert into legal_holds (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      values,
    );
  };

  it('deletes a row at 24 months + 1 day and keeps one at 24 months - 1 day', async () => {
    await row('old', new Date(CUTOFF.getTime() - day));
    await row('young', new Date(CUTOFF.getTime() + day));
    expect(await purgeAuditLog(db.pool, NOW)).toBe(1);
    expect(await left()).toEqual(['young']);
  });

  it('keeps an old row an active hold covers', async () => {
    await row('held', new Date(CUTOFF.getTime() - day), { channel: channelA });
    await hold({ channel_id: channelA });
    expect(await purgeAuditLog(db.pool, NOW)).toBe(0);
    expect(await left()).toEqual(['held']);
  });

  it('a released hold, or one whose until has passed, no longer protects', async () => {
    await row('released', new Date(CUTOFF.getTime() - day), { subjectId: 'p1' });
    await row('expired', new Date(CUTOFF.getTime() - day), { subjectId: 'p2' });
    const released = await hold({ subject_type: 'post', subject_id: 'p1' });
    await db.pool.query(`select release_legal_hold($1, 'owner', 'dispute closed')`, [released.rows[0]!.id]);
    // `until` must be after `created_at`, so the expired hold is placed in the past as a whole.
    await hold({ subject_type: 'post', subject_id: 'p2', created_at: new Date(NOW.getTime() - 3 * day), until: new Date(NOW.getTime() - day) });
    expect(await purgeAuditLog(db.pool, NOW)).toBe(2);
    expect(await left()).toEqual([]);
  });

  it('a hold with until after now still protects', async () => {
    await row('held-until', new Date(CUTOFF.getTime() - day));
    await hold({ until: new Date(NOW.getTime() + day) });
    expect(await purgeAuditLog(db.pool, NOW)).toBe(0);
  });

  it('a hold covers only rows that match every scope field it sets', async () => {
    const old = new Date(CUTOFF.getTime() - 10 * day);
    await row('a-post-in-range', old, { channel: channelA, subjectType: 'post', subjectId: 'p1' });
    await row('a-other-subject', old, { channel: channelA, subjectType: 'post', subjectId: 'p2' });
    await row('b-same-subject', old, { channel: channelB, subjectType: 'post', subjectId: 'p1' });
    await row('a-before-range', new Date(old.getTime() - 30 * day), { channel: channelA, subjectType: 'post', subjectId: 'p1' });
    await hold({
      channel_id: channelA,
      subject_type: 'post',
      subject_id: 'p1',
      covers_from: new Date(old.getTime() - day),
      covers_to: new Date(old.getTime() + day),
    });
    expect(await purgeAuditLog(db.pool, NOW)).toBe(3);
    expect(await left()).toEqual(['a-post-in-range']);
  });

  it('logs every run with the count it deleted', async () => {
    await row('old-1', new Date(CUTOFF.getTime() - day));
    await row('old-2', new Date(CUTOFF.getTime() - 2 * day));
    await purgeAuditLog(db.pool, NOW);
    const runs = await db.pool.query<{ actor_kind: string; actor: string; details: Record<string, unknown> }>(
      `select actor_kind, actor, details from audit_log where action = 'retention.audit.purged'`,
    );
    expect(runs.rows).toHaveLength(1);
    const run = runs.rows[0]!;
    expect(run).toMatchObject({ actor_kind: 'job', actor: 'retention.audit', details: { deleted: 2, months: 24 } });
    expect(new Date(run.details.now as string).getTime()).toBe(NOW.getTime());
    expect(Math.abs(new Date(run.details.cutoff as string).getTime() - CUTOFF.getTime())).toBeLessThan(3 * day);
  });

  const setMonths = (months: number, reason: string) =>
    db.pool.query(`select set_policy('retention.audit_months', $1, 'owner', 'owner', $2)`, [JSON.stringify(months), reason]);
  const count = async () => (await db.pool.query<{ n: number }>('select count(*)::int as n from audit_log')).rows[0]!.n;
  // set_policy refuses a value under 24 months since nuoikenh#80. The purge keeps its own floor for a
  // value stored another way (before #80, or by the owner role by hand), so the test plants one directly.
  const plantMonths = (months: number, reason: string) =>
    db.pool.query(
      `insert into policy_config (key, version, value, changed_by_kind, changed_by, reason)
       select 'retention.audit_months', max(version) + 1, $1::jsonb, 'owner', 'owner', $2
         from policy_config where key = 'retention.audit_months'`,
      [JSON.stringify(months), reason],
    );

  it('follows a longer retention.audit_months policy', async () => {
    await row('30-months', new Date(NOW.getTime() - 30 * 31 * day));
    await row('40-months', new Date(NOW.getTime() - 40 * 31 * day));
    await setMonths(36, 'test a longer window');
    try {
      expect(await purgeAuditLog(db.pool, NOW)).toBe(1);
      expect(await left()).toEqual(['30-months']);
    } finally {
      await setMonths(24, 'back to 24');
    }
  });

  it('refuses a clock in the future and deletes nothing', async () => {
    await row('old', new Date(CUTOFF.getTime() - day));
    await row('recent', new Date(NOW.getTime() - day));
    const before = await count();
    await expect(purgeAuditLog(db.pool, new Date('2100-01-01T00:00:00Z'))).rejects.toMatchObject({ code: BAD_PARAMETER });
    await expect(purgeAuditLog(db.pool, new Date(Date.now() + 6 * 60_000))).rejects.toMatchObject({ code: BAD_PARAMETER });
    await expect(db.pool.query('select retention_audit_purge(null)')).rejects.toMatchObject({ code: BAD_PARAMETER });
    expect(await count()).toBe(before);
    expect(await left()).toEqual(['old', 'recent']);
  });

  it('accepts a clock up to 5 minutes ahead (clock skew), or in the past', async () => {
    await row('old', new Date(CUTOFF.getTime() - day));
    expect(await purgeAuditLog(db.pool, new Date(Date.now() + 4 * 60_000))).toBe(1);
    expect(await purgeAuditLog(db.pool, new Date(NOW.getTime() - 365 * day))).toBe(0);
  });

  it('refuses a retention period under 24 months and deletes nothing', async () => {
    await row('2-months', new Date(NOW.getTime() - 62 * day));
    await row('old', new Date(CUTOFF.getTime() - day));
    await expect(setMonths(1, 'test the floor')).rejects.toMatchObject({ code: BAD_PARAMETER });
    await plantMonths(1, 'test the floor');
    const before = await count();
    try {
      await expect(purgeAuditLog(db.pool, NOW)).rejects.toMatchObject({ code: BAD_PARAMETER });
      expect(await count()).toBe(before);
      await plantMonths(23, 'one under the floor');
      await expect(purgeAuditLog(db.pool, NOW)).rejects.toMatchObject({ code: BAD_PARAMETER });
    } finally {
      await setMonths(24, 'back to 24');
    }
    expect(await purgeAuditLog(db.pool, NOW)).toBe(1);
    expect(await left()).toEqual(['2-months']);
  });

  it('refuses a future clock when app calls it too', async () => {
    await row('old', new Date(CUTOFF.getTime() - day));
    const client = await db.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role app');
      await expect(client.query(`select retention_audit_purge('2100-01-01')`)).rejects.toMatchObject({ code: BAD_PARAMETER });
    } finally {
      await client.query('rollback');
      client.release();
    }
    expect(await left()).toEqual(['old']);
  });
});

describe('release_legal_hold', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  it('releases once, logs it, and refuses a second release or an unknown hold', async () => {
    const { rows } = await db.pool.query<{ id: string }>(`insert into legal_holds (basis, set_by) values ('b', 'owner') returning id`);
    const id = rows[0]!.id;
    await db.pool.query(`select release_legal_hold($1, 'owner', 'settled')`, [id]);
    const logged = await db.pool.query(`select actor_kind, subject_id, details from audit_log where action = 'legal_hold.released'`);
    expect(logged.rows).toEqual([{ actor_kind: 'owner', subject_id: id, details: { reason: 'settled' } }]);
    await expect(db.pool.query(`select release_legal_hold($1, 'owner', 'again')`, [id])).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query(`select release_legal_hold(gen_random_uuid(), 'owner', 'x')`)).rejects.toMatchObject({ code: 'P0002' });
    await expect(db.pool.query(`select release_legal_hold($1, '', 'x')`, [id])).rejects.toMatchObject({ code: '23514' });
  });
});
