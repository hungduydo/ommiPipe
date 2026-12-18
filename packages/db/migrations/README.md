# Migrations

Forward-only SQL, applied in order by `runMigrations()` (drizzle-orm's migrator; journal in
`meta/_journal.json`, applied list in the `drizzle.__drizzle_migrations` table). In Compose the one-shot
`migrate` service runs them before `api` and `worker` start.

**Rules (data-model.md, deployment.md §3)**

- Never edit a migration that has run anywhere outside a test container; add a new one.
- Backward-compatible steps only: expand → backfill → contract, across two releases.
- Run as the owner of the schema, never as `app`.

**Adding a migration**

1. Change `src/schema.ts`, then `pnpm --filter @nuoikenh/db db:generate --name <what>`. drizzle-kit writes
   the table DDL and its snapshot.
2. Hand-written SQL that drizzle-kit does not track goes at the end of that file, below the marker line.
   That means roles, grants, views, functions and seed rows. For a migration with no table change, use
   `db:generate --custom --name <what>`.
3. `pnpm --filter @nuoikenh/db test` fails if `schema.ts` and the snapshots disagree.
   `pnpm --filter @nuoikenh/db test:integration` runs the migrations on a real Postgres. It needs Docker.

`0000_cross_cutting` is migration 0001 of nuoikenh#71. Drizzle numbers files from 0000.
