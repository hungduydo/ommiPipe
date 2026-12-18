import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PUBLISHED_SERVICE_TOKENS as EXTENSION_LIST } from '../../../ops/directus/extensions/nuoikenh-api/index.js';
import { buildApp } from '../src/app.js';
import { PUBLISHED_SERVICE_TOKENS } from '../src/auth.js';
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

describe('no published token reaches production (TL review of nuoikenh#87)', () => {
  const [published] = PUBLISHED_SERVICE_TOKENS;

  it.each(['production', 'development'])('the api refuses the token docker-compose.yml used to default to, with NODE_ENV=%s, naming the variable', (NODE_ENV) => {
    // Compose runs the local stack with NODE_ENV=production too, so no mode accepts a published value.
    expect(() => loadApiEnv({ DATABASE_URL, NODE_ENV, TOKEN_KEK: Buffer.alloc(32, 1).toString('base64'), API_SERVICE_TOKEN: published })).toThrow(
      /API_SERVICE_TOKEN: is a value published in the repository/,
    );
    expect(() => buildApp({ checkDb, serviceToken: published! })).toThrow(/published in the repository/);
  });

  it('docker-compose.yml gives api and directus no fallback token, so an unset one fails closed', () => {
    const compose = readFileSync(new URL('../../../docker-compose.yml', import.meta.url), 'utf8');
    const lines = compose.split('\n').filter((line) => /^\s+API_SERVICE_TOKEN:/.test(line));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.trim()).toBe('API_SERVICE_TOKEN: ${API_SERVICE_TOKEN:-}');
    for (const value of PUBLISHED_SERVICE_TOKENS) expect(compose).not.toContain(value);
  });

  it('the Directus extension refuses the same published values', () => {
    expect([...EXTENSION_LIST]).toEqual([...PUBLISHED_SERVICE_TOKENS]);
  });
});
