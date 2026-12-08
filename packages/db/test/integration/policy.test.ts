import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PolicyValueError } from '@nuoikenh/domain';
import { getPolicy, setPolicy, UnknownPolicyKeyError } from '../../src/index.js';
import { createTestDatabase, type TestDatabase } from '../../src/testing.js';

describe('policy changes', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase(inject('postgresUrl'));
  });
  afterAll(() => db.drop());

  it('a change gets the next version and is logged with who and why', async () => {
    const version = await setPolicy(db.pool, {
      key: 'collision.same_platform',
      value: 0.86,
      actorKind: 'owner',
      actor: 'owner',
      reason: 'too many false collisions this week',
    });
    expect(version).toBe(2);
    expect(await getPolicy(db.pool, 'collision.same_platform')).toBe(0.86);

    const stored = await db.pool.query(
      `select changed_by_kind, changed_by, reason from policy_config where key = 'collision.same_platform' and version = 2`,
    );
    expect(stored.rows).toEqual([{ changed_by_kind: 'owner', changed_by: 'owner', reason: 'too many false collisions this week' }]);
    const audit = await db.pool.query(
      `select actor_kind, actor, subject_id, details from audit_log where action = 'policy.changed' and actor = 'owner'`,
    );
    expect(audit.rows).toEqual([
      {
        actor_kind: 'owner',
        actor: 'owner',
        subject_id: 'collision.same_platform',
        details: { version: 2, old: 0.84, new: 0.86, reason: 'too many false collisions this week' },
      },
    ]);
  });

  it('keeps every version: the history is the change log', async () => {
    const versions = await db.pool.query(`select version, value from policy_config where key = 'collision.same_platform' order by version`);
    expect(versions.rows).toEqual([
      { version: 1, value: 0.84 },
      { version: 2, value: 0.86 },
    ]);
  });

  it('fails on an empty reason or actor, and stores nothing', async () => {
    const change = { key: 'history.window_days', value: 60, actorKind: 'owner', actor: 'owner', reason: 'shorter window' } as const;
    await expect(setPolicy(db.pool, { ...change, reason: '' })).rejects.toMatchObject({ code: '23514' });
    await expect(setPolicy(db.pool, { ...change, actor: '' })).rejects.toMatchObject({ code: '23514' });
    expect(await getPolicy(db.pool, 'history.window_days')).toBe(90);
  });

  it('fails on an unknown key, in the app and in the database', async () => {
    await expect(
      setPolicy(db.pool, { key: 'no.such_key', value: 1, actorKind: 'owner', actor: 'owner', reason: 'x' }),
    ).rejects.toBeInstanceOf(UnknownPolicyKeyError);
    await expect(
      db.pool.query(`select set_policy('no.such_key', '1', 'owner', 'owner', 'x')`),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('fails on a value its zod schema rejects, before reaching the database', async () => {
    await expect(
      setPolicy(db.pool, { key: 'collision.same_platform', value: 1.4, actorKind: 'owner', actor: 'owner', reason: 'x' }),
    ).rejects.toBeInstanceOf(PolicyValueError);
    expect(await getPolicy(db.pool, 'collision.same_platform')).toBe(0.86);
  });

  it('two concurrent changes get versions n+1 and n+2', async () => {
    // Two connections; the first holds its transaction open after taking the per-key lock.
    const a = await db.pool.connect();
    const b = await db.pool.connect();
    try {
      await a.query('begin');
      await a.query(`select set_policy('history.channel_repeat', '0.85', 'owner', 'owner', 'first')`);
      const second = b.query<{ v: number }>(`select set_policy('history.channel_repeat', '0.86', 'owner', 'owner', 'second') as v`);
      await new Promise((resolve) => setTimeout(resolve, 200)); // b is now waiting on the advisory lock
      await a.query('commit');
      expect((await second).rows[0]).toEqual({ v: 3 });
    } finally {
      a.release();
      b.release();
    }
    const versions = await db.pool.query(`select version, reason from policy_config where key = 'history.channel_repeat' order by version`);
    expect(versions.rows).toEqual([
      { version: 1, reason: 'Initial value from nuoikenh#48' },
      { version: 2, reason: 'first' },
      { version: 3, reason: 'second' },
    ]);
  });

  it('ten parallel changes get ten distinct consecutive versions', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        setPolicy(db.pool, { key: 'history.window_days', value: 30 + i, actorKind: 'system', actor: 'test', reason: `parallel ${i}` }),
      ),
    );
    expect([...results].sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});
