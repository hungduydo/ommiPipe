import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { baseEnvSchema, EnvError, initSentry, parseEnv } from '../src/index.js';

const DATABASE_URL = 'postgres://user:pw@localhost:5432/app';

describe('parseEnv(baseEnvSchema)', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    const env = parseEnv(baseEnvSchema, { DATABASE_URL });
    expect(env).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DATABASE_URL,
      ADAPTERS_MODE: 'dry-run',
      SENTRY_DSN: undefined,
      SENTRY_ENVIRONMENT: 'local',
      RELEASE: undefined,
    });
  });

  it('accepts the postgresql:// scheme', () => {
    expect(parseEnv(baseEnvSchema, { DATABASE_URL: 'postgresql://h/db' }).DATABASE_URL).toBe(
      'postgresql://h/db',
    );
  });

  it('treats empty SENTRY_DSN and RELEASE as unset', () => {
    const env = parseEnv(baseEnvSchema, { DATABASE_URL, SENTRY_DSN: '', RELEASE: '' });
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.RELEASE).toBeUndefined();
  });

  it('names the missing variable', () => {
    expect(() => parseEnv(baseEnvSchema, {})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => parseEnv(baseEnvSchema, { DATABASE_URL: 'mysql://h/db' })).toThrow(EnvError);
  });

  it('rejects an empty DATABASE_URL', () => {
    expect(() => parseEnv(baseEnvSchema, { DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('rejects an unknown ADAPTERS_MODE', () => {
    expect(() => parseEnv(baseEnvSchema, { DATABASE_URL, ADAPTERS_MODE: 'yolo' })).toThrow(
      /ADAPTERS_MODE/,
    );
  });

  it('rejects an invalid SENTRY_DSN', () => {
    expect(() => parseEnv(baseEnvSchema, { DATABASE_URL, SENTRY_DSN: 'not a url' })).toThrow(
      /SENTRY_DSN/,
    );
  });

  it('lists every bad variable at once', () => {
    try {
      parseEnv(baseEnvSchema, { ADAPTERS_MODE: 'x' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as EnvError).issues).toHaveLength(2);
    }
  });

  it('works with an extended schema and coerced numbers', () => {
    const schema = baseEnvSchema.extend({ PORT: z.coerce.number().int().default(3000) });
    expect(parseEnv(schema, { DATABASE_URL, PORT: '8080' }).PORT).toBe(8080);
    expect(parseEnv(schema, { DATABASE_URL }).PORT).toBe(3000);
  });
});

describe('initSentry', () => {
  it('does nothing without a DSN', () => {
    expect(
      initSentry({ dsn: undefined, environment: 'local', release: undefined, service: 'api' }),
    ).toBe(false);
  });
});
