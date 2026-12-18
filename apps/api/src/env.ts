import { baseEnvSchema, checkTokenEnv, optionalString, parseEnv, tokenEnvShape } from '@nuoikenh/shared';
import { z } from 'zod';

export const apiEnvSchema = baseEnvSchema
  .extend({
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    ...tokenEnvShape,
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
