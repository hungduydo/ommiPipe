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
`0004_rights_eligibility` (nuoikenh#81) holds the append-only `rights_decisions` and `consents` (data-model §3), the
`eligibility()` function of §4 without brand, atoms or review level (`checkEligibility()` in `src/eligibility.ts`),
and `revoke_consent()`, the only change `app` can make to a consent.
`0005_publications` (nuoikenh#82) holds `publish_attempts`, `publications` and `publication_events` (data-model §5,
§10.1): one live attempt per draft, revision and body, outcome moves checked by a trigger, a publication counted once
per channel and post id, and `deleted_at` set once and only after a `deletion_confirmed` event. Functions in
`src/publish.ts`.

`0006_policy_value_check` (nuoikenh#80) is hand-written (`--custom`): `policy_value_ok()` and a new `set_policy` that
checks the value first, with the same rules as `packages/domain/src/policy.ts`.

`0007_channel_periods` (nuoikenh#84) holds `channel_niche_periods` and `channel_status_periods` (design #61 §2),
kept by `SECURITY DEFINER` triggers on `channels` so the api and Directus record the same history; `app` only
reads them, and both are append-only for every role except closing the open period. It also makes `channels.timezone` a zone Postgres knows.
`0008_channel_tokens` (nuoikenh#86) holds `channel_tokens` (design #61 §2: the token envelope, encrypted in Node
with `TOKEN_KEK`) and `oauth_state_uses` (the single-use OAuth state), the roles `connector`, `publisher` and the
login `connector_rw`, and `decrypt_token()`, which only `connector` and `publisher` may execute. `app` may write the
envelope but reads only its non-secret columns.
`0009_directus_login` (nuoikenh#89) is hand-written (`--custom`): the login `directus_rw` for Directus, a member of
`app` with `CREATE` on `public` for its own `directus_*` tables. `migrate` sets its password from
`DIRECTUS_DB_PASSWORD`, moves `directus_*` tables made earlier by the owner over to it, and fails if it owns
anything else in `public` (`src/directus.ts`).
`0010_schedule` (nuoikenh#85) holds `schedule_slots` and `schedule_runs` (design #61 §5): the slots
`schedule.plan` creates for the next 7 local days, and one run row per channel and local day. `app` selects and
inserts only. Every draft sits in a slot (`channel_drafts_slot_fk`). A change of a channel's plan, status or timezone fires
the `SECURITY DEFINER` trigger `channels_prune_slots`: `prune_empty_slots()` removes the future slots that hold no
draft and queues the channel in `schedule_replans`, which the next sweep refills and clears (`app` may delete there
only).

`0011_sourcing` (nuoikenh#93, design #62 §3) creates the `vector` extension (pgvector, hand-written above the
generated part) and the sourcing tables, per niche and language (MVP: `en` only, by CHECK):
- `source_registry`: the owner's list of feeds, sitemaps, queries and sites;
- `source_candidates`: unique by URL hash; a rejected row has a known reason and an eligible one none; a
  1024-dimension embedding with an HNSW cosine index; nothing points at `assets` (D1);
- `topics`: at most one `selected` per niche, language and day, by a partial unique index;
- `coverage_gaps`.
`app` reads and inserts them, updates only the listed columns, and never deletes.

`0012_voice_profiles` (nuoikenh#92, design #19 §2) holds `voice_profiles` (at most one approved and one draft
version per channel, by partial unique indexes; only a draft's content changes, and the status moves only
draft → approved → superseded, by a trigger) and the append-only `voice_profile_decisions`. Approval goes only
through `approve_voice_profile()` (SECURITY DEFINER; `app` has no UPDATE on status or the approval columns).
It also adds the composite foreign key from `draft_revisions.voice_profile_id` to a profile of the same channel,
and the policy key `ai_ism.en` (value schema `ai_ism_list`), seeded with the BA's 40 entries through
`set_policy`.

`0013_draft_state_machine` (nuoikenh#94, design #63 §1 and §5) adds `draft_transitions` (the pairs of the state
diagram, read-only for `app`) and the `channel_drafts_guard` triggers. For every role, a new draft starts in
`drafting` with no approved revision. An update may only use a status pair from the table, and the pairs
that decide review carry their condition: `drafting → scheduled` only on `auto_publish`,
`drafting → awaiting_review` only on `review_first`, and `awaiting_review → scheduled` only with
`approved_revision = current_revision`. A held draft keeps its `hold_reason`, and only a `token` hold
leaves `held`: to `scheduled` with a usable token (not failed, not expired) under the same review rule, or to
`awaiting_review` on a `review_first` channel; `scheduled → held` needs a reason. Each insert and status change writes one `audit_log` row
(`draft.transition`), and `current_revision` moves only forward to the draft's latest revision. It also adds `set_review_mode()`,
the only way to change `channels.review_mode`. Both functions are SECURITY DEFINER with `search_path`
pinned (`pg_catalog` first, `pg_temp` last) and schema-qualified tables.
