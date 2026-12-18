import { baseEnvSchema, checkTokenEnv, optionalString, parseEnv, tokenEnvShape } from '@nuoikenh/shared';
import { z } from 'zod';

export const workerEnvSchema = baseEnvSchema
  .extend({
    /** Internal port for the container health check; not published by Compose. */
    HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
    ...tokenEnvShape,
    /**
     * The `connector_rw` login (nuoikenh#86, design #61 §2): the only one that may call
     * `decrypt_token()`, used by `tokens.check` and `tokens.refresh` only. Every other job uses
     * DATABASE_URL (app_rw).
     */
    CONNECTOR_DATABASE_URL: optionalString.pipe(z.url({ protocol: /^postgres(ql)?$/ }).optional()),
  })
  .superRefine((env, ctx) => {
    checkTokenEnv(env, ctx);
    if (env.NODE_ENV === 'production' && !env.CONNECTOR_DATABASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['CONNECTOR_DATABASE_URL'], message: 'is required in production (design #61 §2)' });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  parseEnv(workerEnvSchema, source);
