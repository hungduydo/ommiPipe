// One-shot migration runner: `node packages/db/dist/migrate-cli.js` with DATABASE_URL (the owner
// role) and APP_DB_PASSWORD set. Compose runs it as the `migrate` service before api and worker
// start (deployment.md §3). See migrateFromEnv.
import { migrateFromEnv } from './migrate-run.js';

process.exitCode = await migrateFromEnv(process.env, (level, msg, extra = {}) =>
  console[level](JSON.stringify({ level, time: new Date().toISOString(), service: 'migrate', msg, ...extra })),
);
