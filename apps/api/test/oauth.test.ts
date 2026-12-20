import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { redactUrl } from '../src/app.js';
import { loadApiEnv } from '../src/env.js';
import { createState, stateKeyFrom, STATE_TTL_SECONDS, verifyState } from '../src/oauth/state.js';
import { OWNER_ID, TEST_SERVICE_TOKEN } from './support.js';

const BASE = { DATABASE_URL: 'postgres://app_rw:x@localhost:5432/nuoikenh', API_SERVICE_TOKEN: TEST_SERVICE_TOKEN };
const KEK = randomBytes(32).toString('base64');

describe('api env for OAuth (nuoikenh#86)', () => {
  it('refuses production without TOKEN_KEK, and allows it elsewhere', () => {
    expect(() => loadApiEnv({ ...BASE, NODE_ENV: 'production' })).toThrow(/TOKEN_KEK: is required in production/);
    expect(loadApiEnv({ ...BASE, NODE_ENV: 'production', TOKEN_KEK: KEK }).TOKEN_KEK).toBe(KEK);
    expect(loadApiEnv({ ...BASE }).TOKEN_KEK).toBeUndefined();
  });

  it('needs an app secret with an app id, and a redirect base with any app', () => {
    expect(() => loadApiEnv({ ...BASE, META_APP_ID: '1' })).toThrow(/META_APP_SECRET: is required when META_APP_ID is set/);
    expect(() => loadApiEnv({ ...BASE, THREADS_APP_SECRET: 's', THREADS_APP_ID: '' })).toThrow(/THREADS_APP_ID/);
    expect(() => loadApiEnv({ ...BASE, META_APP_ID: '1', META_APP_SECRET: 's' })).toThrow(/OAUTH_REDIRECT_BASE/);
    expect(loadApiEnv({ ...BASE, META_APP_ID: '1', META_APP_SECRET: 's', OAUTH_REDIRECT_BASE: 'https://api.example.com' })).toMatchObject({
      META_GRAPH_VERSION: 'v23.0',
      THREADS_API_VERSION: 'v1.0',
    });
    expect(() => loadApiEnv({ ...BASE, META_GRAPH_VERSION: '23' })).toThrow(/META_GRAPH_VERSION/);
  });
});

describe('redactUrl', () => {
  it('keeps the path and the parameter names, and drops every value', () => {
    expect(redactUrl('/oauth/facebook/callback?code=AQB-secret&state=abc.def')).toBe('/oauth/facebook/callback?code=[redacted]&state=[redacted]');
    expect(redactUrl('/healthz')).toBe('/healthz');
  });
});

describe('OAuth state', () => {
  const key = stateKeyFrom(randomBytes(32));
  const now = new Date('2026-12-18T12:00:00Z');
  const input = { platform: 'facebook' as const, nicheId: '0b9d4c2e-6a35-4c1e-9d4e-2f7d8a1b3c5d', timezone: 'UTC', actorId: OWNER_ID };

  it('round-trips with a fresh nonce each time', () => {
    const a = verifyState(key, createState(key, input, now), 'facebook', now);
    const b = verifyState(key, createState(key, input, now), 'facebook', now);
    expect(a).toMatchObject({ ok: true, state: { ...input, expiresAt: now.getTime() / 1000 + STATE_TTL_SECONDS } });
    expect(a.ok && b.ok && a.state.nonce !== b.state.nonce).toBe(true);
    expect(a.ok && a.state.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/); // the oauth_state_uses format check
  });

  it('refuses another key, another platform, an expired state and junk', () => {
    const state = createState(key, input, now);
    expect(verifyState(stateKeyFrom(randomBytes(32)), state, 'facebook', now)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyState(key, state, 'threads', now)).toEqual({ ok: false, reason: 'wrong_platform' });
    expect(verifyState(key, state, 'facebook', new Date(now.getTime() + STATE_TTL_SECONDS * 1000))).toEqual({ ok: false, reason: 'expired' });
    for (const junk of [undefined, '', 'a', 'a.b.c', `${state}.x`]) expect(verifyState(key, junk, 'facebook', now).ok).toBe(false);
  });
});
