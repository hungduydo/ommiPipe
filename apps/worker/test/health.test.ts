import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createHealthServer, evaluateHealth, type WorkerHealth } from '../src/health.js';
import { loadWorkerEnv } from '../src/env.js';

const up = { status: 'up', latencyMs: 2 } as const;
const down = { status: 'down', error: 'ECONNREFUSED' } as const;

describe('evaluateHealth', () => {
  it('is starting before the first heartbeat', () => {
    expect(evaluateHealth(undefined, 1000, 45_000)).toEqual({
      status: 'starting',
      service: 'worker',
      db: 'unknown',
      heartbeatAgeMs: null,
    });
  });

  it('is ok with a fresh heartbeat and the database up', () => {
    expect(evaluateHealth({ at: 1000, db: up }, 1500, 45_000)).toMatchObject({ status: 'ok', heartbeatAgeMs: 500 });
  });

  it('is ok exactly at the age limit', () => {
    expect(evaluateHealth({ at: 0, db: up }, 45_000, 45_000).status).toBe('ok');
  });

  it('is an error when the database is down', () => {
    expect(evaluateHealth({ at: 1000, db: down }, 1000, 45_000)).toMatchObject({ status: 'error', db: 'down' });
  });

  it('is an error when the heartbeat is stale', () => {
    expect(evaluateHealth({ at: 0, db: up }, 45_001, 45_000)).toMatchObject({ status: 'error', db: 'up' });
  });

  it('clamps a heartbeat from the future to age 0', () => {
    expect(evaluateHealth({ at: 2000, db: up }, 1000, 45_000).heartbeatAgeMs).toBe(0);
  });
});

describe('createHealthServer', () => {
  const request = async (health: WorkerHealth, method = 'GET', path = '/healthz') => {
    const server = createHealthServer(() => health).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      return await fetch(`http://127.0.0.1:${port}${path}`, { method });
    } finally {
      server.close();
    }
  };

  it('returns 200 and the health body when ok', async () => {
    const health = evaluateHealth({ at: 0, db: up }, 0, 1);
    const res = await request(health);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(health);
  });

  it('returns 503 when starting or failing', async () => {
    expect((await request(evaluateHealth(undefined, 0, 1))).status).toBe(503);
    expect((await request(evaluateHealth({ at: 0, db: down }, 0, 1))).status).toBe(503);
  });

  it('returns 404 for other paths and methods', async () => {
    const health = evaluateHealth({ at: 0, db: up }, 0, 1);
    expect((await request(health, 'GET', '/')).status).toBe(404);
    expect((await request(health, 'POST')).status).toBe(404);
  });
});

describe('loadWorkerEnv', () => {
  const DATABASE_URL = 'postgres://u:p@db:5432/app';

  it('defaults the health port and heartbeat interval', () => {
    expect(loadWorkerEnv({ DATABASE_URL })).toMatchObject({ HEALTH_PORT: 8080, HEARTBEAT_INTERVAL_MS: 15000 });
  });

  it('rejects a heartbeat interval under one second', () => {
    expect(() => loadWorkerEnv({ DATABASE_URL, HEARTBEAT_INTERVAL_MS: '10' })).toThrow(/HEARTBEAT_INTERVAL_MS/);
  });
});
