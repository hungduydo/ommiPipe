import { baseEnvSchema, checkTokenEnv, optionalString, parseEnv, tokenEnvShape } from '@nuoikenh/shared';
import { z } from 'zod';
import { MIN_TOKEN_BYTES, PUBLISHED_SERVICE_TOKENS } from './auth.js';

export const apiEnvSchema = baseEnvSchema
  .extend({
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    ...tokenEnvShape,
    /**
     * The service token every api call outside the allow-list needs (nuoikenh#87, ADR-021): at least 32
     * random bytes, SOPS in production, held by api and directus only. Required in every mode: the api
     * has no unauthenticated mode, so it fails closed.
     */
    API_SERVICE_TOKEN: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string({ error: 'is required (ADR-021): the api never runs without authentication' })
        .refine((value) => Buffer.byteLength(value, 'utf8') >= MIN_TOKEN_BYTES, `must be at least ${MIN_TOKEN_BYTES} bytes`)
        .refine((value) => !/\s/.test(value), 'must not contain whitespace')
        .refine(
          (value) => !PUBLISHED_SERVICE_TOKENS.includes(value),
          'is a value published in the repository; generate one with `openssl rand -base64 48` (SOPS in production, .env locally)',
        ),
    ),
    /**
     * Where the platform sends the owner back to, without the path: the callback is
     * `${OAUTH_REDIRECT_BASE}/oauth/<platform>/callback`, registered in the Meta app (nuoikenh#86).
     */
    OAUTH_REDIRECT_BASE: optionalString.pipe(z.url({ protocol: /^https?$/ }).optional()),
  })
  .superRefine((env, ctx) => {
    checkTokenEnv(env, ctx);
    if ((env.META_APP_ID || env.THREADS_APP_ID) && !env.OAUTH_REDIRECT_BASE) {
      ctx.addIssue({ code: 'custom', path: ['OAUTH_REDIRECT_BASE'], message: 'is required when a Meta app is configured' });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export const loadApiEnv = (source?: Record<string, string | undefined>): ApiEnv =>
  parseEnv(apiEnvSchema, source);
