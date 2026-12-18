# Migrations

Forward-only SQL, applied in order by `runMigrations()` (drizzle-orm's migrator; journal in
`meta/_journal.json`, applied list in the `drizzle.__drizzle_migrations` table). In Compose the one-shot
`migrate` service runs them before `api` and `worker` start.

**Rules (data-model.md, deployment.md §3)**

- Never edit a migration that has run anywhere outside a test container; add a new one.
- Backward-compatible steps only: expand → backfill → contract, across two releases.
- Run as the owner of the schema, never as `app` or `app_rw`. The owner must be able to act as `app_rw`
  (`CREATE SCHEMA … AUTHORIZATION app_rw`); the Compose superuser can.

**Roles** (0000, 0001): `app` holds the runtime grants and cannot log in. `app_rw` is the login of the api and
worker: a member of `app` that owns only the `pgboss` schema. `migrate` sets its password from `APP_DB_PASSWORD`
on every run. A new table gets its grants to `app` in its own migration: select and insert only, unless the
Tech Lead agrees otherwise (`test/integration/privileges.test.ts`).

**Adding a migration**

1. Change `src/schema.ts`, then `pnpm --filter @nuoikenh/db db:generate --name <what>`. drizzle-kit writes
   the table DDL and its snapshot.
2. Hand-written SQL that drizzle-kit does not track goes at the end of that file, below the marker line.
   That means roles, grants, views, functions and seed rows. For a migration with no table change, use
   `db:generate --custom --name <what>`.
3. `pnpm --filter @nuoikenh/db test` fails if `schema.ts` and the snapshots disagree.
   `pnpm --filter @nuoikenh/db test:integration` runs the migrations on a real Postgres. It needs Docker.

`0000_cross_cutting` is migration 0001 of nuoikenh#71. Drizzle numbers files from 0000. `0001_runtime_role`
(nuoikenh#78) is hand-written (`--custom`). `0002_core_library` (nuoikenh#73) holds the shared library tables
`sources` and `assets` and the enums of data-model §3 that later slices use.
`0003_channels_drafts` (nuoikenh#74) holds niches, channels, platform warnings, mode changes, core content,
drafts, revisions and review decisions (data-model §10.1), the foreign keys from `audit_log` and `cost_ledger`
to `channels`, the trigger that keeps niches from being deleted (D29), and the same-platform collision trigger
on `draft_revisions` (§10.2).
`0004_draft_state_machine` (nuoikenh#94, design #63 §1 and §5) adds `draft_transitions` (the pairs of the state
diagram, read-only for `app`) and the `channel_drafts_guard` triggers. For every role, a new draft starts in
`drafting` with no approved revision. An update may only use a status pair from the table, and the pairs
that decide review carry their condition: `drafting → scheduled` only on `auto_publish`,
`drafting → awaiting_review` only on `review_first`, and `awaiting_review → scheduled` only with
`approved_revision = current_revision`. Each insert and status change writes one `audit_log` row
(`draft.transition`), and `current_revision` moves only forward to the draft's latest revision. It also adds `set_review_mode()`,
the only way to change `channels.review_mode`. Both functions are SECURITY DEFINER with `search_path`
pinned (`pg_catalog` first, `pg_temp` last) and schema-qualified tables.
