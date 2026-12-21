import { OAuthProviderError, type OAuthProvider } from '@nuoikenh/adapters';
import {
  fetchToken,
  holdDispatchForToken,
  listTokens,
  markTokenFailed,
  markTokenOk,
  releaseTokenHolds,
  storeToken,
  TokenDecryptError,
  type SqlClient,
  type StoredToken,
  type TokenKey,
} from '@nuoikenh/db';
import { isOAuthPlatform, THREADS_REFRESH_AFTER_DAYS, type OAuthPlatform } from '@nuoikenh/domain';
import type { Log } from '../log.js';
import type { CronJob } from './types.js';

/**
 * `tokens.check` and `tokens.refresh` (nuoikenh#86, design #61 §5). Both run on the `connector_rw`
 * login, the only worker login that may call `decrypt_token()`; each channel's token is fetched by
 * that channel's id and opened with that channel's id and platform, so a channel never uses another
 * account's token. A token the platform calls invalid, or one that no longer decrypts, marks the
 * channel "access missing" (`last_check_ok = false`) and holds its approved and scheduled drafts with
 * `hold_reason = 'token'`. A platform outage changes nothing: the job reports it and pg-boss retries.
 * Log lines carry channel ids, platforms and reason codes, never a token.
 */
export interface TokenJobDeps {
  /** The connector_rw pool. */
  db: SqlClient;
  /** The current `TOKEN_KEK` first, then any previous one still needed to open old envelopes. */
  keys: readonly TokenKey[];
  providers: Partial<Record<OAuthPlatform, OAuthProvider>>;
  log: Log;
}

export interface TokenRunSummary {
  tokens: number;
  ok: number;
  failed: number;
  held: number;
  skipped: number;
  unreachable: number;
  refreshed?: number;
}

const DAY_MS = 86_400_000;

const providerFor = (deps: TokenJobDeps, token: StoredToken) => (isOAuthPlatform(token.platform) ? deps.providers[token.platform] : undefined);

async function markFailed(deps: TokenJobDeps, token: StoredToken, reason: string, summary: TokenRunSummary) {
  await markTokenFailed(deps.db, token.channelId, reason);
  const held = await holdDispatchForToken(deps.db, token.channelId);
  summary.failed += 1;
  summary.held += held;
  deps.log('warn', 'channel access missing', { channelId: token.channelId, platform: token.platform, reason, held });
}

/** The channel's own token, or undefined after marking it failed because it does not decrypt. */
async function openToken(deps: TokenJobDeps, token: StoredToken, summary: TokenRunSummary): Promise<string | undefined> {
  try {
    return (await fetchToken(deps.db, token.channelId, deps.keys))?.token;
  } catch (error) {
    if (!(error instanceof TokenDecryptError)) throw error;
    await markFailed(deps, token, 'token_undecryptable', summary);
    return undefined;
  }
}

const unreachable = (deps: TokenJobDeps, job: string, token: StoredToken, error: unknown, summary: TokenRunSummary) => {
  summary.unreachable += 1;
  const detail = error instanceof OAuthProviderError ? { step: error.step, status: error.status, code: error.code } : { reason: (error as Error).name };
  deps.log('warn', `${job}: platform not reachable`, { channelId: token.channelId, platform: token.platform, ...detail });
};

const finish = (job: string, summary: TokenRunSummary) => {
  if (summary.unreachable > 0) {
    throw new Error(`${job}: ${summary.unreachable} of ${summary.tokens} tokens could not be checked; the platform did not answer`);
  }
  return summary;
};

export async function checkTokens(deps: TokenJobDeps): Promise<TokenRunSummary> {
  const tokens = await listTokens(deps.db);
  const summary: TokenRunSummary = { tokens: tokens.length, ok: 0, failed: 0, held: 0, skipped: 0, unreachable: 0 };
  for (const token of tokens) {
    const provider = providerFor(deps, token);
    if (!provider) {
      summary.skipped += 1;
      continue;
    }
    const value = await openToken(deps, token, summary);
    if (value === undefined) continue;
    let result;
    try {
      result = await provider.checkToken(value);
    } catch (error) {
      unreachable(deps, 'tokens.check', token, error, summary);
      continue;
    }
    if (result.ok) {
      await markTokenOk(deps.db, token.channelId);
      // A valid token again releases the drafts a token problem held, under the review rule (TL on #94).
      const released = await releaseTokenHolds(deps.db, token.channelId);
      if (released.scheduled + released.awaitingReview > 0) {
        deps.log('info', 'token holds released', { channelId: token.channelId, platform: token.platform, ...released });
      }
      summary.ok += 1;
    } else {
      await markFailed(deps, token, result.reason, summary);
    }
  }
  deps.log('info', 'tokens.check done', { ...summary });
  return finish('tokens.check', summary);
}

/**
 * Renews each token its platform refreshes (Threads) once it is `THREADS_REFRESH_AFTER_DAYS` old.
 * A token already marked failed is left alone: the owner has to connect the channel again.
 */
export async function refreshTokens(deps: TokenJobDeps, now: Date): Promise<TokenRunSummary> {
  const due = (await listTokens(deps.db)).filter(
    (t) => t.lastCheckOk !== false && now.getTime() - t.refreshedAt.getTime() >= THREADS_REFRESH_AFTER_DAYS * DAY_MS,
  );
  const summary: TokenRunSummary = { tokens: due.length, ok: 0, failed: 0, held: 0, skipped: 0, unreachable: 0, refreshed: 0 };
  for (const token of due) {
    const provider = providerFor(deps, token);
    if (!provider?.refreshToken) {
      summary.skipped += 1;
      continue;
    }
    const value = await openToken(deps, token, summary);
    if (value === undefined) continue;
    let renewed;
    try {
      renewed = await provider.refreshToken(value);
    } catch (error) {
      if (error instanceof OAuthProviderError && error.code === 190) {
        await markFailed(deps, token, 'token_invalid', summary);
      } else {
        unreachable(deps, 'tokens.refresh', token, error, summary);
      }
      continue;
    }
    await storeToken(deps.db, { channelId: token.channelId, platform: token.platform, token: renewed.token, scopes: token.scopes, expiresAt: renewed.expiresAt }, deps.keys[0]!);
    summary.refreshed! += 1;
    deps.log('info', 'token refreshed', { channelId: token.channelId, platform: token.platform, expiresAt: renewed.expiresAt?.toISOString() ?? null });
  }
  deps.log('info', 'tokens.refresh done', { ...summary });
  return finish('tokens.refresh', summary);
}

/** The two cron jobs. They use the connector_rw pool in `deps`, not the app_rw pool of the context. */
export const tokenJobs = (deps: Omit<TokenJobDeps, 'log'>): CronJob[] => [
  {
    name: 'tokens.check',
    cron: '23 4 * * *', // daily at 04:23 UTC
    run: ({ log }) => checkTokens({ ...deps, log }),
  },
  {
    name: 'tokens.refresh',
    cron: '41 4 * * *', // daily at 04:41 UTC, after the check
    run: ({ log, now }) => refreshTokens({ ...deps, log }, now()),
  },
];
