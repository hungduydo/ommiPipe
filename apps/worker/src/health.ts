import { createServer, type Server } from 'node:http';
import type { DbHealth } from '@nuoikenh/db';

/** The result of the worker's last heartbeat; `undefined` before the first one finishes. */
export interface Heartbeat {
  at: number;
  db: DbHealth;
}

export interface WorkerHealth {
  status: 'ok' | 'starting' | 'error';
  service: 'worker';
  db: 'up' | 'down' | 'unknown';
  /** Milliseconds since the last heartbeat. */
  heartbeatAgeMs: number | null;
}

/**
 * Healthy only when a heartbeat ran recently and saw the database up. A heartbeat older than
 * `maxAgeMs` means the loop is stuck, which is unhealthy even if the database is fine.
 */
export function evaluateHealth(last: Heartbeat | undefined, now: number, maxAgeMs: number): WorkerHealth {
  if (!last) return { status: 'starting', service: 'worker', db: 'unknown', heartbeatAgeMs: null };
  const heartbeatAgeMs = Math.max(0, now - last.at);
  const ok = last.db.status === 'up' && heartbeatAgeMs <= maxAgeMs;
  return { status: ok ? 'ok' : 'error', service: 'worker', db: last.db.status, heartbeatAgeMs };
}

/** Serves `GET /healthz`: 200 when healthy, 503 otherwise, 404 for anything else. */
export function createHealthServer(getHealth: () => WorkerHealth): Server {
  return createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') {
      res.writeHead(404).end();
      return;
    }
    const health = getHealth();
    res
      .writeHead(health.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' })
      .end(JSON.stringify(health));
  });
}
