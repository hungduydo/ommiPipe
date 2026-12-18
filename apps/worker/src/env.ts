import { baseEnvSchema, parseEnv } from '@nuoikenh/shared';
import { z } from 'zod';

export const workerEnvSchema = baseEnvSchema.extend({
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
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  parseEnv(workerEnvSchema, source);
