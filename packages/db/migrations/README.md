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
`0004_voice_profiles` (nuoikenh#92, design #19 §2) holds `voice_profiles` (at most one approved and one draft
version per channel, by partial unique indexes; only a draft's content changes, and the status moves only
draft → approved → superseded, by a trigger) and the append-only `voice_profile_decisions`. Approval goes only
through `approve_voice_profile()` (SECURITY DEFINER; `app` has no UPDATE on status or the approval columns).
It also adds the composite foreign key from `draft_revisions.voice_profile_id` to a profile of the same channel,
and the policy key `ai_ism.en` (value schema `ai_ism_list`), seeded with the BA's 40 entries through
`set_policy`.
