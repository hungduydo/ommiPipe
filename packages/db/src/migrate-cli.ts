// One-shot migration runner: `node packages/db/dist/migrate-cli.js` with DATABASE_URL set.
// Compose runs it as the `migrate` service before api and worker start (deployment.md §3).
import { createPool } from './pool.js';
import { runMigrations } from './migrate.js';

const log = (level: 'info' | 'error', msg: string, extra: object = {}) =>
  console[level](JSON.stringify({ level, time: new Date().toISOString(), service: 'migrate', msg, ...extra }));

const url = process.env.DATABASE_URL;
if (!url) {
  log('error', 'DATABASE_URL is not set');
  process.exit(1);
}

const pool = createPool(url, { max: 1, connectionTimeoutMillis: 10_000 });
try {
  await runMigrations(pool);
  log('info', 'migrations applied');
} catch (error) {
  log('error', 'migration failed', { err: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
} finally {
  await pool.end();
}
