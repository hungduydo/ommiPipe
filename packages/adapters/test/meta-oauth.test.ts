import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { facebookProvider, OAuthProviderError, threadsProvider } from '../src/index.js';
import { FakeMeta } from '../src/testing.js';

const FB_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'];
const TH_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights'];
const redirectUri = 'http://127.0.0.1:3000/oauth/facebook/callback';

describe('Meta OAuth providers (nuoikenh#86)', () => {
  let meta: FakeMeta;
  beforeAll(async () => {
    meta = await FakeMeta.start();
  });
  afterAll(async () => {
    await meta.close();
  });
  beforeEach(() => {
    meta.requests.length = 0;
    meta.failWith = undefined;
  });

  describe('facebook', () => {
    const fb = () => facebookProvider(meta.facebookConfig);

    it('builds the Facebook Login URL with the state, redirect and the four scopes', () => {
      const url = new URL(fb().authorizeUrl({ state: 's.t', redirectUri }));
      expect(url.pathname).toBe('/fb-dialog/v23.0/dialog/oauth');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: 'fake-app-id',
        redirect_uri: redirectUri,
        state: 's.t',
        response_type: 'code',
        scope: FB_SCOPES.join(','),
      });
    });

    it('exchanges the code for one non-expiring Page token per Page, with the granted scopes', async () => {
      const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: '101', name: 'Page one' }, { id: '102', name: 'Page two' }] });
      const result = await fb().exchangeCode({ code, redirectUri });
      expect(result.grantedScopes).toEqual(FB_SCOPES);
      expect(result.accounts).toEqual([
        { externalAccountId: '101', displayName: 'Page one', token: meta.tokenOf('101'), expiresAt: null },
        { externalAccountId: '102', displayName: 'Page two', token: meta.tokenOf('102'), expiresAt: null },
      ]);
      // The secret and the tokens go in POST bodies and headers, never in a URL we build.
      for (const r of meta.requests) {
        expect(JSON.stringify(r.query)).not.toContain('fake-app-secret');
        for (const token of meta.issuedTokens()) expect(JSON.stringify(r.query)).not.toContain(token);
      }
    });

    it('a used or unknown code fails with the HTTP status and Meta code, and no token in the message', async () => {
      const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [] });
      await fb().exchangeCode({ code, redirectUri });
      const error = await fb().exchangeCode({ code, redirectUri }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OAuthProviderError);
      expect(error).toMatchObject({ platform: 'facebook', step: 'code exchange', status: 400, code: 100 });
      for (const token of meta.issuedTokens()) expect(String(error)).not.toContain(token);
    });

    it('checks a Page token: valid → ok; revoked (Meta 190) → token_invalid; an outage throws', async () => {
      const code = meta.facebookLogin({ scopes: FB_SCOPES, pages: [{ id: '201', name: 'P' }] });
      const [account] = (await fb().exchangeCode({ code, redirectUri })).accounts;
      await expect(fb().checkToken(account!.token)).resolves.toEqual({ ok: true });
      meta.failWith = 503;
      await expect(fb().checkToken(account!.token)).rejects.toMatchObject({ status: 503 });
      meta.failWith = undefined;
      meta.revoke(account!.token);
      await expect(fb().checkToken(account!.token)).resolves.toEqual({ ok: false, reason: 'token_invalid' });
    });
  });

  describe('threads', () => {
    const now = new Date('2026-12-18T00:00:00Z');
    const th = () => threadsProvider({ ...meta.threadsConfig, now: () => now });

    it('exchanges the code for a 60-day token, the user id and the granted scopes', async () => {
      const code = meta.threadsLogin({ scopes: TH_SCOPES, user: { id: '9001', username: 'acct' } });
      const result = await th().exchangeCode({ code, redirectUri });
      expect(result).toEqual({
        grantedScopes: TH_SCOPES,
        accounts: [{ externalAccountId: '9001', displayName: 'acct', token: meta.tokenOf('9001'), expiresAt: new Date('2027-02-16T00:00:00Z') }],
      });
      expect(new URL(th().authorizeUrl({ state: 's', redirectUri })).searchParams.get('scope')).toBe(TH_SCOPES.join(','));
    });

    it('refreshes a long-lived token into a new one, and checks tokens', async () => {
      const code = meta.threadsLogin({ scopes: TH_SCOPES, user: { id: '9002', username: 'acct2' } });
      const [account] = (await th().exchangeCode({ code, redirectUri })).accounts;
      const refreshed = await th().refreshToken!(account!.token);
      expect(refreshed.token).not.toBe(account!.token);
      expect(refreshed.expiresAt).toEqual(new Date('2027-02-16T00:00:00Z'));
      await expect(th().checkToken(refreshed.token)).resolves.toEqual({ ok: true });
      meta.revoke(refreshed.token);
      await expect(th().checkToken(refreshed.token)).resolves.toEqual({ ok: false, reason: 'token_invalid' });
      await expect(th().refreshToken!(refreshed.token)).rejects.toBeInstanceOf(OAuthProviderError);
    });
  });
});
