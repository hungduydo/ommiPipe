import { describe, expect, it } from 'vitest';
import { isOAuthPlatform, missingScopes, oauthStartQuerySchema, REQUIRED_SCOPES } from '../src/index.js';

describe('oauth (nuoikenh#86)', () => {
  it('knows the MVP Meta platforms only', () => {
    expect(isOAuthPlatform('facebook')).toBe(true);
    expect(isOAuthPlatform('threads')).toBe(true);
    expect(isOAuthPlatform('youtube')).toBe(false);
    expect(isOAuthPlatform('Facebook')).toBe(false);
  });

  it('names each required scope that was not granted, in order', () => {
    expect(missingScopes('facebook', [...REQUIRED_SCOPES.facebook])).toEqual([]);
    expect(missingScopes('facebook', ['pages_show_list', 'read_insights', 'email'])).toEqual([
      'scope_missing:pages_manage_posts',
      'scope_missing:pages_read_engagement',
    ]);
    expect(missingScopes('threads', [])).toEqual(REQUIRED_SCOPES.threads.map((s) => `scope_missing:${s}`));
  });

  it('start needs a niche id and an IANA time zone, and nothing else', () => {
    const niche_id = '0b9d4c2e-6a35-4c1e-9d4e-2f7d8a1b3c5d';
    expect(oauthStartQuerySchema.safeParse({ niche_id, timezone: 'Asia/Ho_Chi_Minh' }).success).toBe(true);
    for (const bad of [{ niche_id }, { niche_id: 'x', timezone: 'UTC' }, { niche_id, timezone: 'Mars/Base' }, { niche_id, timezone: 'UTC', extra: '1' }]) {
      expect(oauthStartQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
