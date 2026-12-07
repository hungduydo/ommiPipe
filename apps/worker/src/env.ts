import { baseEnvSchema, parseEnv } from '@nuoikenh/shared';
import { z } from 'zod';

export const workerEnvSchema = baseEnvSchema.extend({
  /** Internal port for the container health check; not published by Compose. */
  HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export const loadWorkerEnv = (source?: Record<string, string | undefined>): WorkerEnv =>
  parseEnv(workerEnvSchema, source);
