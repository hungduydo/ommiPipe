import { baseEnvSchema, checkTokenEnv, optionalString, parseEnv, tokenEnvShape } from '@nuoikenh/shared';
import { z } from 'zod';

export const workerEnvSchema = baseEnvSchema
  .extend({
    /** Internal port for the container health check; not published by Compose. */
    HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
    /**
     * When `publish.reconcile` looks for an uncertain post, in seconds after the timeout (nuoikenh#82).
     * Comma-separated and increasing; the last step surfaces what is still unknown to a human.
     */
    RECONCILE_DELAYS_SECONDS: z
      .string()
      .default('120,600,3600')
      .transform((value) => value.split(',').map((part) => Number(part.trim())))
      .pipe(
        z
          .array(z.number().int().min(1))
          .min(1)
          .refine((delays) => delays.every((delay, i) => i === 0 || delay > delays[i - 1]!), 'delays must increase'),
      ),
    ...tokenEnvShape,
    /**
     * Crawl4AI's base URL, the `crawl4ai` Compose service (nuoikenh#103). Empty = `source.discover` is off.
     */
    CRAWL4AI_URL: optionalString.pipe(z.url({ protocol: /^https?$/ }).optional()),
    /** Crawl4AI's API token, only if its security is turned on. */
    CRAWL4AI_API_TOKEN: optionalString,
    /** The User-Agent of every sourcing request, Crawl4AI's page fetches included: generic, no person or company. */
    SOURCING_USER_AGENT: z.string().trim().min(1).max(200).default('nuoikenh-fetcher/1.0'),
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
