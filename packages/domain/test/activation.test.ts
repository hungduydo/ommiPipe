import { describe, expect, it } from 'vitest';
import { ACTIVATION_SCOPES, activationReasons, isUsableToken, publishModeOf, type ActivationToken } from '../src/activation.js';

// nuoikenh#91: the activation checks (design #61 §1, §4, §6 AC 3).
describe('activationReasons (nuoikenh#91)', () => {
  const now = new Date('2027-01-04T05:00:00Z');
  const token = (over: Partial<ActivationToken> = {}): ActivationToken => ({
    scopes: [...ACTIVATION_SCOPES.facebook],
    lastCheckOk: true,
    expiresAt: null,
    ...over,
  });
  const ok = { platform: 'facebook', language: 'en', token: token(), now };

  it('gives no reason for a supported channel with a usable token and every scope', () => {
    expect(activationReasons(ok)).toEqual([]);
    expect(activationReasons({ ...ok, token: token({ lastCheckOk: null, expiresAt: new Date('2027-01-05T00:00:00Z') }) })).toEqual([]);
    for (const platform of ['threads', 'youtube'] as const) {
      expect(activationReasons({ ...ok, platform, token: token({ scopes: ACTIVATION_SCOPES[platform] }) }), platform).toEqual([]);
    }
  });

  it('token_missing without a token, after a failed check, or once expired', () => {
    expect(activationReasons({ ...ok, token: null })).toEqual(['token_missing']);
    expect(activationReasons({ ...ok, token: token({ lastCheckOk: false }) })).toEqual(['token_missing']);
    expect(activationReasons({ ...ok, token: token({ expiresAt: now }) })).toEqual(['token_missing']);
    expect(isUsableToken(token({ expiresAt: new Date(now.getTime() + 1) }), now)).toBe(true);
  });

  it('scope_missing:<scope> for each required scope not granted, in the order of the list', () => {
    expect(activationReasons({ ...ok, token: token({ scopes: ['pages_show_list', 'read_insights'] }) })).toEqual([
      'scope_missing:pages_manage_posts',
      'scope_missing:pages_read_engagement',
    ]);
    expect(activationReasons({ ...ok, platform: 'youtube', token: token({ scopes: ['youtube.readonly'] }) })).toEqual([
      'scope_missing:youtube.upload',
      'scope_missing:yt-analytics.readonly',
    ]);
  });

  it('platform_not_in_mvp for any other platform, with no scope check', () => {
    expect(activationReasons({ ...ok, platform: 'tiktok' })).toEqual(['platform_not_in_mvp']);
    expect(activationReasons({ ...ok, platform: 'tiktok', token: null })).toEqual(['platform_not_in_mvp', 'token_missing']);
  });

  it('language_not_supported for anything but en', () => {
    for (const language of ['vi', 'en-US', 'EN', '']) {
      expect(activationReasons({ ...ok, language }), language).toEqual(['language_not_supported']);
    }
  });

  it('lists every reason at once', () => {
    expect(activationReasons({ platform: 'tiktok', language: 'vi', token: null, now })).toEqual([
      'platform_not_in_mvp',
      'token_missing',
      'language_not_supported',
    ]);
  });

  it('YouTube publishes only in dry run (D44)', () => {
    expect(publishModeOf('youtube')).toBe('dry_run');
    expect(publishModeOf('facebook')).toBe('live');
    expect(publishModeOf('threads')).toBe('live');
  });
});
