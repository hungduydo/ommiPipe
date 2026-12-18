import type { PgBoss } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';
import { loadWorkerEnv } from '../src/env.js';
import { DEFAULT_RECONCILE_DELAYS_SECONDS, RECONCILE_QUEUE, scheduleReconcile, unconfiguredLookup } from '../src/jobs/reconcile.js';

const DATABASE_URL = 'postgres://u:p@db:5432/app';

describe('RECONCILE_DELAYS_SECONDS (nuoikenh#82)', () => {
  it('defaults to +2, +10 and +60 minutes', () => {
    expect(loadWorkerEnv({ DATABASE_URL }).RECONCILE_DELAYS_SECONDS).toEqual([120, 600, 3600]);
    expect(DEFAULT_RECONCILE_DELAYS_SECONDS).toEqual([120, 600, 3600]);
  });

  it('reads a comma-separated list', () => {
    expect(loadWorkerEnv({ DATABASE_URL, RECONCILE_DELAYS_SECONDS: '5, 10,30' }).RECONCILE_DELAYS_SECONDS).toEqual([5, 10, 30]);
  });

  it.each(['', '10,5', '10,10', '0,5', '1.5', 'soon', '5,,10'])('rejects %j', (value) => {
    expect(() => loadWorkerEnv({ DATABASE_URL, RECONCILE_DELAYS_SECONDS: value })).toThrow(/RECONCILE_DELAYS_SECONDS/);
  });
});

describe('scheduleReconcile', () => {
  it('queues one delayed job per step, keyed so a repeat is a no-op', async () => {
    const send = vi.fn(async () => 'id');
    await scheduleReconcile({ send } as unknown as PgBoss, { target: 'attempt', attemptId: 'a1' }, [120, 600, 3600]);
    expect(send.mock.calls).toEqual([0, 1, 2].map((step) => [
      RECONCILE_QUEUE,
      { target: 'attempt', attemptId: 'a1', step },
      { startAfter: [120, 600, 3600][step], singletonKey: `attempt:a1:${step}` },
    ]));
  });

  it('sends through the caller transaction when given a client', async () => {
    const send = vi.fn(async () => 'id');
    const query = vi.fn(async () => ({ rows: [] }));
    await scheduleReconcile({ send } as unknown as PgBoss, { target: 'deletion', publicationId: 'p1' }, [60], { query } as never);
    const options = (send.mock.calls[0] as unknown[])[2] as { db: { executeSql(text: string, values?: unknown[]): Promise<unknown> }; singletonKey: string };
    expect(options.singletonKey).toBe('deletion:p1:0');
    await options.db.executeSql('select 1', [2]);
    expect(query).toHaveBeenCalledWith('select 1', [2]);
  });
});

describe('unconfiguredLookup', () => {
  it('answers unknown, so every case reaches a human until #76', async () => {
    await expect(unconfiguredLookup.findAttemptPost({} as never)).resolves.toMatchObject({ status: 'unknown' });
    await expect(unconfiguredLookup.findPublication({ id: 'p', channelId: 'c', externalId: 'x' })).resolves.toMatchObject({ status: 'unknown' });
  });
});
