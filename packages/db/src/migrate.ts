import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';

/** The SQL migrations shipped with this package (packages/db/migrations). */
export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Applies every pending migration, in order, in one transaction. Migrations are forward-only
 * (expand → backfill → contract); one that is already applied is skipped, so a second run changes
 * nothing. Must run as the role that owns the schema, not as `app`.
 */
export async function runMigrations(pool: pg.Pool): Promise<void> {
  await migrate(drizzle(pool), { migrationsFolder });
}
