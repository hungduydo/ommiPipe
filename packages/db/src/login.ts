import pg from 'pg';
import type { SqlClient } from './sql.js';

/** The login role of the api and worker (nuoikenh#78): a member of `app`, owner of `pgboss` only. */
export const RUNTIME_ROLE = 'app_rw';
/**
 * The login of the worker's token jobs (nuoikenh#86): a member of `app` and `connector`, so it may
 * fetch a token envelope through `decrypt_token()`. `app_rw` may not.
 */
export const CONNECTOR_ROLE = 'connector_rw';
/**
 * The login of Directus (nuoikenh#89): a member of `app`, with CREATE on schema public for its own
 * `directus_*` tables only (src/directus.ts checks that on every `migrate`).
 */
export const DIRECTUS_ROLE = 'directus_rw';
/** The schema pg-boss uses. Created by migration 0001_runtime_role, owned by `app_rw`. */
export const PGBOSS_SCHEMA = 'pgboss';

/**
 * Sets the password of `app_rw`. `migrate` runs it on every run, so changing APP_DB_PASSWORD and
 * re-running `migrate` rotates it. DDL takes no parameters, so the value is escaped as a literal.
 *
 * Roles are cluster-wide: when another session changes `app_rw` at the same moment (a second
 * `migrate`, or parallel test databases on one server), Postgres fails the ALTER ROLE with
 * "tuple concurrently updated" (XX000). That is retried a few times with a short, growing delay.
 * Any other error, and the last failed attempt, is thrown.
 */
export const setRuntimePassword = (db: SqlClient, password: string, options: PasswordOptions = {}): Promise<void> =>
  setLoginPassword(db, RUNTIME_ROLE, password, options);

export interface PasswordOptions {
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** The same for a service login: `app_rw`, `connector_rw` (nuoikenh#86) or `directus_rw` (nuoikenh#89). */
export async function setLoginPassword(db: SqlClient, role: typeof RUNTIME_ROLE | typeof CONNECTOR_ROLE | typeof DIRECTUS_ROLE, password: string, options: PasswordOptions = {}): Promise<void> {
  if (password.trim() === '') throw new Error(`the ${role} password is empty`);
  const attempts = options.attempts ?? 8;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      await db.query(`alter role ${role} password ${pg.escapeLiteral(password)}`);
      return;
    } catch (error) {
      if (!isConcurrentRoleUpdate(error) || attempt >= attempts) throw error;
      await sleep(25 * attempt);
    }
  }
}

/** Postgres reports a concurrent catalog update as internal error XX000 with this message. */
function isConcurrentRoleUpdate(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return e?.code === 'XX000' && typeof e.message === 'string' && e.message.includes('tuple concurrently updated');
}

export interface DatabaseLogin {
  user: string;
  superuser: boolean;
  /** Owns (or is a member of the owner of) the `public` schema: the migration role, not the app. */
  ownsPublic: boolean;
}

/** The service could not log in, or logged in as a role it must not use. It must not start. */
export class DatabaseLoginError extends Error {
  override readonly name = 'DatabaseLoginError';
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

// invalid_authorization_specification (also a missing role), invalid_password, invalid_catalog_name.
const LOGIN_FAILED = new Set(['28000', '28P01', '3D000']);

/**
 * One login check. Throws `DatabaseLoginError` when the login is refused (missing role, wrong
 * password, unknown database). With `restricted`, it also refuses a superuser or the owner of
 * `public`: the services must run as `app_rw` (AC1, AC5). Returns null when the database cannot be
 * reached at all, so nothing is known yet: services use `waitForDatabaseLogin`, never this alone.
 */
export async function verifyDatabaseLogin(db: SqlClient, options: { restricted: boolean }): Promise<DatabaseLogin | null> {
  let login: DatabaseLogin;
  try {
    const { rows } = await db.query<DatabaseLogin>(
      `select current_user as "user", r.rolsuper as superuser,
              pg_has_role(current_user, n.nspowner, 'USAGE') as "ownsPublic"
         from pg_roles r, pg_namespace n
        where r.rolname = current_user and n.nspname = 'public'`,
    );
    login = rows[0]!;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code && LOGIN_FAILED.has(code)) {
      throw new DatabaseLoginError(`database login refused: ${(error as Error).message}`, code);
    }
    return null;
  }
  if (options.restricted && (login.superuser || login.ownsPublic)) {
    throw new DatabaseLoginError(
      `refusing to run as database role ${login.user}: it is ${login.superuser ? 'a superuser' : 'the owner of schema public'}; ` +
        `set DATABASE_URL to the ${RUNTIME_ROLE} login`,
    );
  }
  return login;
}

export interface WaitOptions {
  restricted: boolean;
  /** How long to keep trying while the database cannot be reached. Default 60 s. */
  timeoutMs?: number;
  /** Called before each retry; for the service log. */
  onRetry?: (attempt: number, delayMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Called by the api and worker before anything else uses the pool (pg-boss included). Repeats
 * `verifyDatabaseLogin` with backoff (0.5 s doubling to 8 s) while the database cannot be reached,
 * so a service never runs on an unverified login, for example as the owner while Postgres was down at
 * start (TL review of nuoikenh#78). Throws `DatabaseLoginError` on a refused or forbidden login, and
 * after `timeoutMs` without reaching the database; the caller exits 1 and Compose restarts it.
 */
export async function waitForDatabaseLogin(db: SqlClient, options: WaitOptions): Promise<DatabaseLogin> {
  const { timeoutMs = 60_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = options;
  const deadline = now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    const login = await verifyDatabaseLogin(db, { restricted: options.restricted });
    if (login) return login;
    const delay = Math.min(500 * 2 ** (attempt - 1), 8_000, deadline - now());
    if (delay <= 0) {
      throw new DatabaseLoginError(`database not reachable within ${Math.round(timeoutMs / 1000)} s, so the login could not be verified`);
    }
    options.onRetry?.(attempt, delay);
    await sleep(delay);
  }
}
