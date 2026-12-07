import type { DbHealth } from '@nuoikenh/db';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadApiEnv } from '../src/env.js';

const healthz = async (checkDb: () => Promise<DbHealth>) => {
  const app = buildApp({ checkDb });
  try {
    return await app.inject({ method: 'GET', url: '/healthz' });
  } finally {
    await app.close();
  }
};

describe('GET /healthz', () => {
  it('returns 200 with db up when the database answers', async () => {
    const res = await healthz(async () => ({ status: 'up', latencyMs: 3 }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'api', db: 'up' });
  });

  it('returns 503 with db down when the database is down', async () => {
    const res = await healthz(async () => ({ status: 'down', error: 'ECONNREFUSED' }));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'error', service: 'api', db: 'down' });
  });

  it('does not leak the failure reason', async () => {
    const res = await healthz(async () => ({ status: 'down', error: 'password authentication failed' }));
    expect(res.body).not.toContain('password');
  });

  it('returns 503 when the checker itself throws', async () => {
    const res = await healthz(async () => {
      throw new Error('unexpected');
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().db).toBe('down');
  });

  it('returns 404 for an unknown route', async () => {
    const app = buildApp({ checkDb: async () => ({ status: 'up', latencyMs: 0 }) });
    const res = await app.inject({ method: 'GET', url: '/nope' });
    await app.close();
    expect(res.statusCode).toBe(404);
  });
});

describe('loadApiEnv', () => {
  const DATABASE_URL = 'postgres://u:p@db:5432/app';

  it('defaults HOST and PORT', () => {
    expect(loadApiEnv({ DATABASE_URL })).toMatchObject({ HOST: '0.0.0.0', PORT: 3000 });
  });

  it.each(['0', '70000', 'abc', '3.5'])('rejects PORT=%s', (PORT) => {
    expect(() => loadApiEnv({ DATABASE_URL, PORT })).toThrow(/PORT/);
  });
});
