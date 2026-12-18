import { adoptDirectusTables, foreignDirectusObjects } from './directus.js';
import { CONNECTOR_ROLE, DIRECTUS_ROLE, RUNTIME_ROLE, setLoginPassword, setRuntimePassword } from './login.js';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';

export type MigrateLog = (level: 'info' | 'error', msg: string, extra?: object) => void;

/**
 * What the `migrate` service does, as a function the tests can call: checks DATABASE_URL (the owner
 * role) and APP_DB_PASSWORD, applies the migrations, then sets the password of `app_rw`, the login
 * the api and worker use (nuoikenh#78), and of `connector_rw` from CONNECTOR_DB_PASSWORD, the login
 * of the worker's token jobs (nuoikenh#86), and of `directus_rw` from DIRECTUS_DB_PASSWORD, the Directus
 * login (nuoikenh#89). Re-running it with a new value rotates that password. Then it moves any `directus_*`
 * table the owner made before #89 to `directus_rw`, and fails if `directus_rw` owns anything else in public.
 * Returns the process exit code.
 */
export async function migrateFromEnv(env: Record<string, string | undefined>, log: MigrateLog): Promise<number> {
  const url = env.DATABASE_URL;
  const password = env.APP_DB_PASSWORD;
  const connectorPassword = env.CONNECTOR_DB_PASSWORD;
  const directusPassword = env.DIRECTUS_DB_PASSWORD;
  if (!url) {
    log('error', 'DATABASE_URL is not set');
    return 1;
  }
  if (!password?.trim()) {
    log('error', `APP_DB_PASSWORD is not set: it is the password of the ${RUNTIME_ROLE} login the api and worker use`);
    return 1;
  }
  if (!connectorPassword?.trim()) {
    log('error', `CONNECTOR_DB_PASSWORD is not set: it is the password of the ${CONNECTOR_ROLE} login the worker's token jobs use`);
    return 1;
  }
  if (!directusPassword?.trim()) {
    log('error', `DIRECTUS_DB_PASSWORD is not set: it is the password of the ${DIRECTUS_ROLE} login Directus uses`);
    return 1;
  }
  const pool = createPool(url, { max: 1, connectionTimeoutMillis: 10_000 });
  try {
    await runMigrations(pool);
    log('info', 'migrations applied');
    await setRuntimePassword(pool, password);
    log('info', `${RUNTIME_ROLE} password set`);
    await setLoginPassword(pool, CONNECTOR_ROLE, connectorPassword);
    log('info', `${CONNECTOR_ROLE} password set`);
    await setLoginPassword(pool, DIRECTUS_ROLE, directusPassword);
    log('info', `${DIRECTUS_ROLE} password set`);
    const moved = await adoptDirectusTables(pool);
    if (moved.length > 0) log('info', `directus tables moved to ${DIRECTUS_ROLE}`, { tables: moved });
    const foreign = await foreignDirectusObjects(pool);
    if (foreign.length > 0) {
      log('error', `${DIRECTUS_ROLE} owns objects in public that are not directus_* (runbook §7); drop them or move them to the owner`, {
        objects: foreign,
      });
      return 1;
    }
    return 0;
  } catch (error) {
    // drizzle wraps the Postgres error ("Failed query: …") and keeps it as the cause. Log only its
    // message, code and hint: never an error object, which could carry the ALTER ROLE statement.
    const cause = (error instanceof Error && error.cause instanceof Error ? error.cause : error) as Error & { code?: string; hint?: string };
    log('error', 'migration failed', { err: cause instanceof Error ? cause.message : String(cause), code: cause.code, hint: cause.hint });
    return 1;
  } finally {
    await pool.end();
  }
}
