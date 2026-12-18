import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { OAuthPlatform } from '@nuoikenh/domain';

/**
 * The OAuth `state` (nuoikenh#86, design #61 §4): signed, short-lived and single-use. It carries what
 * the callback needs to create the channel (the niche and time zone the owner picked), so the api
 * keeps no session, and the actor who started it, so the callback's audit rows name them. The signature is HMAC-SHA256 with a key derived from `TOKEN_KEK`, so there is no
 * second secret to manage; the callback records the nonce in `oauth_state_uses`, so a state works once.
 */
export interface OAuthState {
  platform: OAuthPlatform;
  nonce: string;
  nicheId: string;
  timezone: string;
  /** The owner who started the flow (X-Actor on `start`, nuoikenh#87); the callback audits as them. */
  actorId: string;
  /** Unix seconds. */
  expiresAt: number;
}

/** A state is good for 10 minutes: long enough for a login with two-factor authentication. */
export const STATE_TTL_SECONDS = 600;

export const stateKeyFrom = (kek: Buffer): Buffer => Buffer.from(hkdfSync('sha256', kek, Buffer.alloc(0), 'nuoikenh oauth state v1', 32));

const sign = (key: Buffer, payload: string) => createHmac('sha256', key).update(payload).digest();

export function createState(key: Buffer, input: { platform: OAuthPlatform; nicheId: string; timezone: string; actorId: string }, now: Date): string {
  const state: OAuthState = { ...input, nonce: randomBytes(16).toString('base64url'), expiresAt: Math.floor(now.getTime() / 1000) + STATE_TTL_SECONDS };
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${payload}.${sign(key, payload).toString('base64url')}`;
}

export type StateCheck = { ok: true; state: OAuthState } | { ok: false; reason: 'malformed' | 'bad_signature' | 'wrong_platform' | 'expired' };

/** Checks the signature first, then the platform and the expiry. Does not record the nonce. */
export function verifyState(key: Buffer, value: unknown, platform: OAuthPlatform, now: Date): StateCheck {
  if (typeof value !== 'string') return { ok: false, reason: 'malformed' };
  const [payload, signature, ...rest] = value.split('.');
  if (!payload || !signature || rest.length > 0) return { ok: false, reason: 'malformed' };
  const expected = sign(key, payload);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' };
  let state: OAuthState;
  try {
    state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OAuthState;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (state.platform !== platform) return { ok: false, reason: 'wrong_platform' };
  if (!(state.expiresAt > now.getTime() / 1000)) return { ok: false, reason: 'expired' };
  return { ok: true, state };
}
