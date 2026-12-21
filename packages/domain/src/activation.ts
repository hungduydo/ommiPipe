import { SUPPORTED_LANGUAGES } from './channel.js';
import { REQUIRED_SCOPES } from './oauth.js';

/**
 * Channel activation (nuoikenh#91, design #61 §1 and §4). `POST /channels/:id/activate` runs these
 * checks; a channel goes from `setup` to `active` only when none of them gives a reason, and a refusal
 * lists every reason at once.
 */

/** The platforms of the MVP (design #61 §3). */
export const MVP_PLATFORMS = ['facebook', 'threads', 'youtube'] as const;
export type MvpPlatform = (typeof MVP_PLATFORMS)[number];

export const isMvpPlatform = (value: string): value is MvpPlatform => (MVP_PLATFORMS as readonly string[]).includes(value);

/**
 * The scopes a channel's token must hold to be activated. Facebook and Threads are the scopes the OAuth
 * callback already asks for (#86); YouTube's are the ones in design #61 §3, as Google OAuth (slice C)
 * will store them.
 */
export const ACTIVATION_SCOPES: Record<MvpPlatform, readonly string[]> = {
  ...REQUIRED_SCOPES,
  youtube: ['youtube.upload', 'youtube.readonly', 'yt-analytics.readonly'],
};

/**
 * Platforms that may be activated only for dry runs: the Google OAuth app stays in "Testing", so no
 * public YouTube upload (D44).
 */
export const DRY_RUN_PLATFORMS: readonly MvpPlatform[] = ['youtube'];

export type PublishMode = 'live' | 'dry_run';

export const publishModeOf = (platform: string): PublishMode =>
  (DRY_RUN_PLATFORMS as readonly string[]).includes(platform) ? 'dry_run' : 'live';

export type ActivationReason = 'token_missing' | 'platform_not_in_mvp' | 'language_not_supported' | `scope_missing:${string}`;

/** The channel's token as activation sees it: the non-secret columns of `channel_tokens`. */
export interface ActivationToken {
  scopes: readonly string[];
  /** False after a failed `tokens.check` (#86); null before the first check. */
  lastCheckOk: boolean | null;
  expiresAt: Date | null;
}

export interface ActivationInput {
  platform: string;
  language: string;
  /** Null when the channel has no token row. */
  token: ActivationToken | null;
  now: Date;
}

/**
 * A token is usable when it exists, its last check did not fail and it has not expired. An unusable
 * token is `token_missing`; its scopes are then not checked, since there is nothing to check them on.
 */
export const isUsableToken = (token: ActivationToken | null, now: Date): token is ActivationToken =>
  token !== null && token.lastCheckOk !== false && (token.expiresAt === null || token.expiresAt.getTime() > now.getTime());

/**
 * Every reason the channel cannot be activated, in a fixed order (platform, access, language); empty
 * when it can be.
 */
export function activationReasons({ platform, language, token, now }: ActivationInput): ActivationReason[] {
  const reasons: ActivationReason[] = [];
  const mvp = isMvpPlatform(platform);
  if (!mvp) reasons.push('platform_not_in_mvp');
  if (!isUsableToken(token, now)) {
    reasons.push('token_missing');
  } else if (mvp) {
    for (const scope of ACTIVATION_SCOPES[platform]) {
      if (!token.scopes.includes(scope)) reasons.push(`scope_missing:${scope}`);
    }
  }
  if (!(SUPPORTED_LANGUAGES as readonly string[]).includes(language)) reasons.push('language_not_supported');
  return reasons;
}
