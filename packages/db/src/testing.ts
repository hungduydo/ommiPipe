/**
 * Test helpers for integration suites (never imported by app code). A vitest globalSetup starts one
 * Postgres container per run with `startPostgres()`; each test file then gets its own database
 * from `createTestDatabase()`, so files can run in parallel.
 */
import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { RUNTIME_ROLE, setRuntimePassword } from './login.js';
import { runMigrations } from './migrate.js';

/** The same image as docker-compose.yml, so tests run on the production extensions. */
export const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.7-pg16-bookworm';

export const startPostgres = (): Promise<StartedPostgreSqlContainer> => new PostgreSqlContainer(POSTGRES_IMAGE).start();

/**
 * The `app_rw` password in test containers. Roles are cluster-wide, so every test database on one
 * server shares it; a fixed value keeps parallel files from changing it under each other.
 */
export const TEST_RUNTIME_PASSWORD = 'app-rw-test-only';

/**
 * Parallel test files share the cluster-wide `app_rw` role, and two ALTER ROLE on one role at the same
 * moment fail with "tuple concurrently updated" (XX000). The value is the same, so retry.
 */
async function setTestPassword(pool: pg.Pool) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await setRuntimePassword(pool, TEST_RUNTIME_PASSWORD);
    } catch (error) {
      if ((error as { code?: string }).code !== 'XX000' || attempt === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

export interface TestDatabase {
  /** The owner (migration) login. */
  url: string;
  /** The same database as the `app_rw` login the api and worker use. Needs the migrations. */
  runtimeUrl: string;
  pool: pg.Pool;
  /** Closes the pool and drops the database. */
  drop(): Promise<void>;
}

/** Creates an empty database on the server at `adminUrl`, migrated unless `migrate` is false. */
export async function createTestDatabase(adminUrl: string, options: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const name = `t_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 10 });
  if (options.migrate ?? true) {
    await runMigrations(pool);
    await setTestPassword(pool);
  }
  const runtimeUrl = new URL(url);
  runtimeUrl.username = RUNTIME_ROLE;
  runtimeUrl.password = TEST_RUNTIME_PASSWORD;
  return {
    url: url.toString(),
    runtimeUrl: runtimeUrl.toString(),
    pool,
    async drop() {
      await pool.end();
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`drop database if exists ${name} with (force)`);
      } finally {
        await client.end();
      }
    },
  };
}
