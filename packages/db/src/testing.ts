/**
 * Test helpers for integration suites (never imported by app code). A vitest globalSetup starts one
 * Postgres container per run with `startPostgres()`; each test file then gets its own database
 * from `createTestDatabase()`, so files can run in parallel.
 */
import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { CONNECTOR_ROLE, DIRECTUS_ROLE, RUNTIME_ROLE, setLoginPassword, setRuntimePassword } from './login.js';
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
 * Parallel test files share the cluster-wide `app_rw` role, so their ALTER ROLE can collide;
 * `setRuntimePassword` retries that (XX000). More attempts here, as many files start at once.
 */
const setTestPassword = async (pool: pg.Pool) => {
  await setRuntimePassword(pool, TEST_RUNTIME_PASSWORD, { attempts: 20 });
  await setLoginPassword(pool, CONNECTOR_ROLE, TEST_CONNECTOR_PASSWORD, { attempts: 20 });
  await setLoginPassword(pool, DIRECTUS_ROLE, TEST_DIRECTUS_PASSWORD, { attempts: 20 });
};

/** The `connector_rw` password in test containers (nuoikenh#86); shared like the app_rw one. */
export const TEST_CONNECTOR_PASSWORD = 'connector-rw-test-only';
/** The `directus_rw` password in test containers (nuoikenh#89). */
export const TEST_DIRECTUS_PASSWORD = 'directus-rw-test-only';

export interface TestDatabase {
  /** The owner (migration) login. */
  url: string;
  /** The same database as the `app_rw` login the api and worker use. Needs the migrations. */
  runtimeUrl: string;
  /** The same database as `connector_rw`, the login of the worker's token jobs (nuoikenh#86). */
  connectorUrl: string;
  /** The same database as `directus_rw`, the Directus login (nuoikenh#89). */
  directusUrl: string;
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
  const connectorUrl = new URL(url);
  connectorUrl.username = CONNECTOR_ROLE;
  connectorUrl.password = TEST_CONNECTOR_PASSWORD;
  const directusUrl = new URL(url);
  directusUrl.username = DIRECTUS_ROLE;
  directusUrl.password = TEST_DIRECTUS_PASSWORD;
  return {
    url: url.toString(),
    runtimeUrl: runtimeUrl.toString(),
    connectorUrl: connectorUrl.toString(),
    directusUrl: directusUrl.toString(),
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
