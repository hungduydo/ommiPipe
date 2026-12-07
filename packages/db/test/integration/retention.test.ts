import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { purgeAuditLog } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

// The fake clock is anchored to the real time, because set_policy and release_legal_hold stamp their
// own audit rows with now(). Rows the tests place are at least a day from the cutoff.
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
    // A hold cannot be created with `until` in the past, so the clock moves past it instead.
    await hold({ subject_type: 'post', subject_id: 'p2', until: new Date(NOW.getTime() + day) });
    expect(await purgeAuditLog(db.pool, new Date(NOW.getTime() + 2 * day))).toBe(2);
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

  it('follows the retention.audit_months policy', async () => {
    await row('13-months', new Date(NOW.getTime() - 400 * day));
    await db.pool.query(`select set_policy('retention.audit_months', '12', 'owner', 'owner', 'test a shorter window')`);
    try {
      expect(await purgeAuditLog(db.pool, NOW)).toBe(1);
    } finally {
      await db.pool.query(`select set_policy('retention.audit_months', '24', 'owner', 'owner', 'back to 24')`);
    }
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
