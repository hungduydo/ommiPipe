import { describe, expect, it } from 'vitest';
import { checkDatabase, createPool, type Queryable } from '../src/index.js';

const db = (query: Queryable['query']): Queryable => ({ query });

describe('checkDatabase', () => {
  it('returns up with a latency when the query succeeds', async () => {
    const result = await checkDatabase(db(async () => ({ rows: [{ '?column?': 1 }] })));
    expect(result.status).toBe('up');
    expect(result.status === 'up' && result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('sends select 1', async () => {
    const seen: string[] = [];
    await checkDatabase(db(async (sql) => void seen.push(sql)));
    expect(seen).toEqual(['select 1']);
  });

  it('returns down with the error message when the query rejects', async () => {
    const result = await checkDatabase(
      db(async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      }),
    );
    expect(result).toEqual({ status: 'down', error: 'connect ECONNREFUSED 127.0.0.1:5432' });
  });

  it('returns down when the query rejects with a non-Error value', async () => {
    const result = await checkDatabase(db(() => Promise.reject('boom')));
    expect(result).toEqual({ status: 'down', error: 'boom' });
  });

  it('returns down when the query never settles', async () => {
    const result = await checkDatabase(db(() => new Promise(() => {})), 20);
    expect(result).toEqual({ status: 'down', error: 'timed out after 20 ms' });
  });
});

describe('createPool', () => {
  it('reports down for an unreachable database without throwing', async () => {
    // Port 1 is never a Postgres server; the connection is refused at once.
    const pool = createPool('postgres://u:p@127.0.0.1:1/none', { connectionTimeoutMillis: 500 });
    try {
      const result = await checkDatabase(pool, 1000);
      expect(result.status).toBe('down');
    } finally {
      await pool.end();
    }
  });

  it('routes idle-client errors to onError instead of crashing', () => {
    const errors: Error[] = [];
    const pool = createPool('postgres://u:p@127.0.0.1:1/none', { onError: (e) => errors.push(e) });
    pool.emit('error', new Error('terminated'));
    expect(errors.map((e) => e.message)).toEqual(['terminated']);
    return pool.end();
  });
});
