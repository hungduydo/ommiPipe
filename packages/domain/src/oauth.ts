import { z } from 'zod';
import { timeZoneSchema } from './channel.js';

/**
 * Platform connections (nuoikenh#86, design #61 §3). The scopes a channel needs on each platform; a
 * token granted fewer is refused at the callback with one `scope_missing:<scope>` reason per scope.
 */
export const OAUTH_PLATFORMS = ['facebook', 'threads'] as const;
export type OAuthPlatform = (typeof OAUTH_PLATFORMS)[number];

export const isOAuthPlatform = (value: string): value is OAuthPlatform => (OAUTH_PLATFORMS as readonly string[]).includes(value);

export const REQUIRED_SCOPES: Record<OAuthPlatform, readonly string[]> = {
  facebook: ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'read_insights'],
  threads: ['threads_basic', 'threads_content_publish', 'threads_manage_insights'],
};

/** `scope_missing:<scope>` for each required scope not granted, in the order of `REQUIRED_SCOPES`. */
export const missingScopes = (platform: OAuthPlatform, granted: readonly string[]): string[] =>
  REQUIRED_SCOPES[platform].filter((scope) => !granted.includes(scope)).map((scope) => `scope_missing:${scope}`);

/** Threads long-lived tokens last 60 days; `tokens.refresh` renews them from day 50 (design #61 §3). */
export const THREADS_REFRESH_AFTER_DAYS = 50;

/**
 * `GET /oauth/:platform/start`. A new channel needs a niche and a time zone (both NOT NULL), so the
 * owner picks them before connecting; an account that is already a channel keeps its own.
 */
export const oauthStartQuerySchema = z.strictObject({
  niche_id: z.uuid(),
  timezone: timeZoneSchema,
});
export type OAuthStartQuery = z.infer<typeof oauthStartQuerySchema>;
