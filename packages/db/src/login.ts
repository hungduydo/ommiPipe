import pg from 'pg';
import type { SqlClient } from './sql.js';

/** The login role of the api and worker (nuoikenh#78): a member of `app`, owner of `pgboss` only. */
export const RUNTIME_ROLE = 'app_rw';
/** The schema pg-boss uses. Created by migration 0001_runtime_role, owned by `app_rw`. */
export const PGBOSS_SCHEMA = 'pgboss';

/**
 * Sets the password of `app_rw`. `migrate` runs it on every run, so changing APP_DB_PASSWORD and
 * re-running `migrate` rotates it. DDL takes no parameters, so the value is escaped as a literal.
 */
export async function setRuntimePassword(db: SqlClient, password: string): Promise<void> {
  if (password.trim() === '') throw new Error(`the ${RUNTIME_ROLE} password is empty`);
  await db.query(`alter role ${RUNTIME_ROLE} password ${pg.escapeLiteral(password)}`);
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
 * Called by the api and worker before they start. Throws `DatabaseLoginError` when the login is
 * refused (missing role, wrong password, unknown database), so a bad DATABASE_URL stops the service
 * instead of leaving it running unhealthy. With `restricted`, it also refuses a superuser or the owner
 * of `public`: the services must run as `app_rw` (AC1, AC5). Returns null when the database cannot be
 * reached at all; the caller keeps its usual retry and health behaviour for that case.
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
