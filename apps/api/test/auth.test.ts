import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadApiEnv } from '../src/env.js';
import { TEST_SERVICE_TOKEN } from './support.js';

const DATABASE_URL = 'postgres://app_rw:x@localhost:5432/nuoikenh';
const checkDb = async () => ({ status: 'up' as const, latencyMs: 0 });

describe('AC8: the api fails closed at start (nuoikenh#87)', () => {
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['31 bytes', 'x'.repeat(31)],
    ['with whitespace', `${'x'.repeat(32)} y`],
  ])('refuses an API_SERVICE_TOKEN that is %s, in production and in development', (_, API_SERVICE_TOKEN) => {
    for (const NODE_ENV of ['production', 'development']) {
      expect(() => loadApiEnv({ DATABASE_URL, NODE_ENV, TOKEN_KEK: Buffer.alloc(32, 1).toString('base64'), API_SERVICE_TOKEN })).toThrow(/API_SERVICE_TOKEN/);
    }
  });

  it('accepts 32 bytes, and never echoes the value in an error', () => {
    expect(loadApiEnv({ DATABASE_URL, API_SERVICE_TOKEN: 'y'.repeat(32) }).API_SERVICE_TOKEN).toBe('y'.repeat(32));
    const secretish = 'short-secret-value';
    expect(() => loadApiEnv({ DATABASE_URL, API_SERVICE_TOKEN: secretish })).toThrow(expect.objectContaining({ message: expect.not.stringContaining(secretish) }));
  });

  it('buildApp refuses a short token too, so no caller can build an open api', () => {
    expect(() => buildApp({ checkDb, serviceToken: 'short' })).toThrow(/at least 32 bytes/);
    expect(() => buildApp({ checkDb, serviceToken: TEST_SERVICE_TOKEN })).not.toThrow();
  });
});
