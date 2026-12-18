import { z } from 'zod';

/** Treats unset and empty-string variables the same, so `FOO=` in a .env file means "not set". */
export const optionalString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().optional(),
);

/** Variables every entry point (`api`, `worker`) reads. */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Publishing adapters never call a real platform unless this is `live` (deployment.md §4). */
  ADAPTERS_MODE: z.enum(['dry-run', 'live']).default('dry-run'),
  SENTRY_DSN: optionalString.pipe(z.url().optional()),
  SENTRY_ENVIRONMENT: z.string().min(1).default('local'),
  RELEASE: optionalString,
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

/** Parses `source` with `schema`; throws an `EnvError` naming every bad variable. */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}

const apiVersion = z.string().regex(/^v\d+\.\d+$/, 'must look like v23.0');

/**
 * The token key and the Meta apps (nuoikenh#86, design #61 §2–§3), read by `api` (connect) and
 * `worker` (check and refresh). `TOKEN_KEK` is 32 random bytes, base64; it never reaches the database.
 * A platform is connected only when both its app id and secret are set.
 */
export const tokenEnvShape = {
  TOKEN_KEK: optionalString,
  META_APP_ID: optionalString,
  META_APP_SECRET: optionalString,
  META_GRAPH_VERSION: apiVersion.default('v23.0'),
  THREADS_APP_ID: optionalString,
  THREADS_APP_SECRET: optionalString,
  THREADS_API_VERSION: apiVersion.default('v1.0'),
};

/** Production refuses to start without `TOKEN_KEK`; an app id needs its secret and the other way round. */
export function checkTokenEnv(
  env: { NODE_ENV: string; TOKEN_KEK?: string; META_APP_ID?: string; META_APP_SECRET?: string; THREADS_APP_ID?: string; THREADS_APP_SECRET?: string },
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV === 'production' && !env.TOKEN_KEK) {
    ctx.addIssue({ code: 'custom', path: ['TOKEN_KEK'], message: 'is required in production (design #61 §2)' });
  }
  for (const [id, secret] of [['META_APP_ID', 'META_APP_SECRET'], ['THREADS_APP_ID', 'THREADS_APP_SECRET']] as const) {
    if (Boolean(env[id]) !== Boolean(env[secret])) {
      ctx.addIssue({ code: 'custom', path: [env[id] ? secret : id], message: `is required when ${env[id] ? id : secret} is set` });
    }
  }
}
