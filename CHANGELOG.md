# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `packages/db`: migration `0005_schedule` with `schedule_slots` (`unique (channel_id, kind, slot_at)`; a slot
  exists before any content, and `draft.adapt` fills it with the `channel_drafts` row of the same key) and
  `schedule_runs` (one row per channel and local day, `planned` or `failed` with a reason). `app` only selects
  and inserts in both. Every draft sits in a slot (`channel_drafts_slot_fk`), so a slot holding a draft cannot
  be removed. A change of a channel's plan, status or timezone fires the `SECURITY DEFINER` trigger `channels_prune_slots`:
  `prune_empty_slots()` removes the future slots with no draft and queues the channel in `schedule_replans`
  (`app` may only read and delete there; it has no DELETE on `schedule_slots`). `src/schedule.ts` has
  `listChannelsToPlan`, `planChannelDay`, `recordPlanFailure`, `listChannelsToReplan`, `replanChannel` and
  `dropReplan`; slots are written only while the channel is still active with the plan they came from.
  (nuoikenh#85, TL and PO rulings)
- `packages/domain`: `planSlots` and the posting windows (design #61 §5). Posts by posts per day: 12:00;
  12:00 and 18:00; 09:00, 12:00 and 18:00. Shorts at 17:00 on fixed weekdays (3 a week: Mon, Wed, Fri). The
  times are fixed, so a rerun creates the same slots, and any 7 consecutive days hold the plan exactly. A
  YouTube channel gets Shorts slots only, whatever its posts per day (D31, D34). (nuoikenh#85)
- `apps/worker`: the `schedule.plan` job. It sweeps every 5 minutes and plans each `active` channel whose local
  day has reached 00:05 and has no run yet: slots for the next 7 local days, converted by Postgres in the
  channel's zone (DST included), none in the past. The run row and the slots go in one statement, so a retry,
  two workers or a DST day never plan a day twice. Paused, setup and closed channels get no slots. A channel
  with an unknown zone or a plan out of range gets a `failed` run with the reason and a warning, once; the
  other channels go on. An unexpected error fails the run after the others, so pg-boss retries it. Each sweep
  also refills every queued active channel from now to the end of its 7-day window from the current plan, and
  drops the request of one that is not, so a raise, a lowering or a resume takes effect within about 5
  minutes. (nuoikenh#85)
- `packages/db`: migration `0004_channel_periods` with `channel_niche_periods` and `channel_status_periods`
  (design #61 §2). Triggers on `channels` open the first niche and status period when a channel is inserted, and a
  niche or status change closes the open row and opens the next in the same statement, so the api and Directus
  keep the same history. Niche days are in the channel's timezone. The triggers are `SECURITY DEFINER`, with `pg_temp` last in
  `search_path` and the tables schema-qualified, so a caller's temp table can't catch their rows, and are the
  only writers: `app` only reads the periods. Both tables are append-only for every role: closing the open
  period once is the only update, anything else and any delete get `42501`. An unknown timezone
  is now refused (`22023`). `src/channels.ts` has `createNiche`, `getChannel`, `updateChannelSettings` and
  `listNichePeriods`. (nuoikenh#84)
- `packages/domain`: `channelSettingsPatchSchema`, `nicheCreateSchema` and `SUPPORTED_LANGUAGES` (`['en']`).
  (nuoikenh#84)
- `apps/api`: `POST /niches` (201; 409 for a name that differs only in case; 422 for an empty one) and
  `PATCH /channels/:id` (niche, language, timezone, posting plan; 422 with the issues and nothing written for an
  invalid body or an unknown niche, 404 for an unknown channel). Integration tests on Testcontainers.
  (nuoikenh#84)
- `ops/directus/setup-collections.mjs` and the one-shot `directus-setup` service: the owner's Directus views of
  niches and channels (niche as a dropdown, English only, read-only platform, account, status and review mode).
  Directus now starts after `migrate`. (nuoikenh#84)
- `packages/db`: migration `0003_channels_drafts` with `niches`, `channels`, `platform_warnings`,
  `channel_mode_changes`, `core_contents`, `core_content_versions`, `channel_drafts`, `draft_revisions` and
  `review_decisions` (data-model §10.1). Checks cover the language tag, the channel status, the posting plan (0–3
  posts a day, 0–7 Shorts a week) and who made a mode change. Composite foreign keys keep a revision, decision or
  mode change on its own channel. A niche can't be deleted by any role (D29). A trigger rejects a revision whose
  body another channel on the same platform already uses for the same core content version, under an advisory
  lock so two concurrent inserts can't both pass (§10.2). `audit_log.channel_id` and `cost_ledger.channel_id` now
  reference `channels`. `app` may select and insert; it may update only the listed channel settings and draft
  status columns. (nuoikenh#74)
- `packages/db`: migration `0002_core_library` with the shared library tables `sources` (unique on `url_sha256`,
  checked against the URL; set it with `urlSha256()`) and `assets` (unique on `sha256`, known `kind` values), and
  the enums later slices use (`rights_class`, `rights_verdict`, `no_expiry_reason`, `platform` with Facebook, Threads
  and YouTube, `attempt_outcome`, `pub_event_kind`). `app` may select and insert only; a test fails if any table
  grants `app` update, delete or truncate outside a reviewed list. (nuoikenh#73)
- Backups keep owners and grants, and `restore.sh` brings back the `app` and `app_rw` roles (`ops/backup/roles.sql`)
  before `pg_restore`, so a restored database runs with the same limited rights. A read-only pre-check stops the
  restore (exit 3, target untouched) when the target's owner login has another name than the backup's, is not a
  superuser, or the backup predates this change. `test-roundtrip.sh` now checks the restored roles, grants, `migrate`,
  the `app_rw` limits, `pgboss` and pg-boss, twice, plus the owner-name refusal, in its own Compose project.
  (nuoikenh#79)
- `api` and `worker` log in as `app_rw`, a member of the `app` role, so the database grants apply at runtime: no
  update or delete on the audit tables. Migration `0001_runtime_role` creates the role and the `pgboss` schema it
  owns; `migrate` (owner role) sets its password from the new `APP_DB_PASSWORD`. Both services stop at start on a
  refused login, and in production also on an owner or superuser login. pg-boss uses `pgboss` and does not create
  schemas. Setting the password retries Postgres's "tuple concurrently updated" (XX000), which a parallel change
  of the cluster-wide role can cause. (nuoikenh#78)
- `packages/db`: Drizzle schema and the first migration (`0000_cross_cutting`) with the cross-cutting tables
  `policy_keys`, `policy_config` (append-only versions, view `policy_config_current`), `cost_ledger`,
  `legal_holds` and `audit_log` (data-model.md §11). The six policy keys from §11.1 are seeded. The `app`
  role can only select and insert; policy changes, hold releases and the audit purge go through
  `set_policy`, `release_legal_hold` and `retention_audit_purge`. The purge refuses a clock more than
  5 minutes ahead and a `retention.audit_months` under 24, so `app` cannot use it to empty `audit_log`.
  (nuoikenh#71)
- `migrate` Compose service: a one-shot run of pending migrations before `api` and `worker`. (nuoikenh#71)
- `worker`: pg-boss with a sample cron job (`system.cron_check`, every minute, once however many workers
  run) and the retention-job framework with `retention.audit` (NFR row 11). (nuoikenh#71)
- Integration suites on a real Postgres in Testcontainers for `db` and `worker`, and a unit test that fails
  when `schema.ts` and the migrations disagree. (nuoikenh#71)
- `packages/engine`: the Canvas video engine imported from `pov-animation` with its history, after the D40 rewrite
  (rig material and unsourced sounds removed from every commit, emails mapped to the owner's noreply address).
  It keeps its own npm toolchain and stays outside the pnpm workspace and the app image until nuoikenh#49.
  `git log -- packages/engine` shows its commits. (nuoikenh#69)
- CI check `engine` (`.github/workflows/engine.yml`): no path filter, so it always reports; it runs the engine's
  `npm ci && npm run test:fast` only when `packages/engine/` changed. Added to main-guard's required checks. (nuoikenh#69)

- Monorepo skeleton: pnpm 11 + Turborepo, `apps/{api,worker}`, `packages/{db,domain,llm,adapters,renderer,shared}`;
  Node 22, TypeScript strict, zod, Vitest, ESLint; `pnpm lint`, `pnpm typecheck`, `pnpm test` from the root. (nuoikenh#70)
- `api`: Fastify with `GET /healthz` (200 with the database up, 503 with it down). (nuoikenh#70)
- `worker`: database heartbeat with an internal health check; jobs come in nuoikenh#71. (nuoikenh#70)
- Sentry (free plan) in both apps, enabled by `SENTRY_DSN`. (nuoikenh#70)
- One Docker image with two entry points, and a local `docker-compose.yml`: postgres + pgvector,
  api, worker, directus, crawl4ai, MinIO standing in for R2; adapters in dry-run. (nuoikenh#70)
- README, CONTRIBUTING, pull request template. (nuoikenh#70)
- `packages/ui` (D37): design tokens in `tokens/tokens.json` (W3C format; placeholder limestone, ink and lapis palette,
  Be Vietnam Pro, classical type scale, 4 px spacing, radius, motion) compiled to `tokens/tokens.css` and
  `src/tokens.generated.ts`; malformed tokens fail the build, and `typecheck` fails if the generated files are stale.
  `vue/` is reserved for the shared Vue 3 components. (nuoikenh#70)
- CONTRIBUTING: "Public repository" rules (noreply commit email, gitleaks, nothing private, cleared assets only). (nuoikenh#70)
- CI on GitHub Actions: `lint`, `typecheck`, `unit`, `integration`, image `build`; no deploy. (nuoikenh#72)
- `main-guard`: fails and alerts on any push to `main` that is not a merged pull request with green checks. (nuoikenh#72)
- Nightly encrypted backup (`pg_dump` → age → S3 API bucket with a 30-day lifecycle), restore script and an
  end-to-end round-trip test; Compose profile `backup`. (nuoikenh#72)
- Runbook skeleton: token expired, post rejected, quota reached, render stuck, disk full, restore. (nuoikenh#72)
- CI checks `gitleaks` (secrets in any commit) and `commit-emails` (only the owner's noreply address, never printing a
  rejected one; `tools/ci/src/commit-emails.ts`); both are in main-guard's required checks. (nuoikenh#72)
- Every GitHub Action pinned to a full commit SHA, with `.github/dependabot.yml` updating them weekly. (nuoikenh#72)
- Runbook §0 "First push: owner settings": the owner's GitHub checklist for the public repository (D40). (nuoikenh#72)

### Changed

- Runbook §0: the GitHub settings are optional, deferred by the owner (D48). If the owner sets up the ruleset, it
  requires all eight checks (the seven in `ci.yml` plus `engine`); `main-guard` is not a required check (it runs
  only on pushes to `main`) and failed once, as expected, on the first push. (nuoikenh#69)

- `restore.sh` streams download → age → `pg_restore`; no dump, encrypted or not, is written to disk. (nuoikenh#72)
- `main-guard` is the second check behind the `main` ruleset now that the repository is public (D40). (nuoikenh#72)
