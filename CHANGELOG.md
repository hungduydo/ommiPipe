# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- `apps/worker`: the worker reports to Sentry in one way. Reconcile escalations (an attempt still `uncertain`, a
  deletion still unclear) go through `reportJobFailure` with the job name, its pg-boss job id and the attempt or
  publication id; pg-boss `error` events go through the new `reportWorkerError` with `source: pg-boss`. Every event
  is tagged `service: worker`, and a test keeps `Sentry.captureException` and `captureMessage` inside
  `error-reporting.ts`. (nuoikenh#97)

### Added

- `apps/api`: `POST /channels/:id/activate` (design #61 §1, §4), behind the service token. A channel in `setup`
  becomes `active`, with `nurtured_from` = today in its time zone and a `channel.activate` audit row, only when
  every check passes. Otherwise it is 422 `activation_refused` with every reason at once: `token_missing` (no
  token, a failed check or an expired token), `scope_missing:<scope>`, `platform_not_in_mvp`,
  `language_not_supported`. Nothing is written, and the channel stays in `setup` with no slots and no jobs. An
  active channel activated again is 200 and changes nothing; a paused or closed one is 409
  `channel_not_in_setup`. YouTube is accepted with `publishMode: "dry_run"` (D44). The slots come from the next
  `schedule.plan` sweep, queued by the status change (#85). (nuoikenh#91)
- `packages/domain`: `activationReasons`, `ACTIVATION_SCOPES` (#86's scopes plus YouTube's from design #61 §3),
  `MVP_PLATFORMS` and `publishModeOf`. `packages/db`: `activateChannel`, a single statement that only updates
  while the checks still hold (still in `setup`, a usable token with the scopes), and `getActivationToken`.
  (nuoikenh#91)
- `packages/db`: migration `0013_draft_state_machine` (design #63 §1, §5):
  - `draft_transitions` and the `channel_drafts_guard` triggers, for every role:
    - only the state diagram's pairs, so a rejected draft never moves again;
    - review can't be skipped: `drafting → scheduled` only on `auto_publish`, `drafting → awaiting_review`
      only on `review_first`, and `awaiting_review → scheduled` only at the approved revision;
    - a new draft starts in `drafting`, unapproved;
    - one `audit_log` row per insert and status change, naming the actor the app sets
      (`nuoikenh.actor_kind` / `nuoikenh.actor`) or the system;
  - token holds (TL ruling): `scheduled → held` needs a reason; a held draft keeps its reason until it is
    released, and only a `token` hold is released: `held → scheduled` with a usable token and the review rule
    (`auto_publish`, or approved at the current revision), `held → awaiting_review` on `review_first`;
  - `current_revision` moves only forward, to the draft's latest revision;
  - `set_review_mode()`: under a channel row lock it records the change, switches the mode and, for
    `review_first`, moves unapproved scheduled drafts back to `awaiting_review`. 22023 if nothing changes.
  `setReviewMode()` also cancels those drafts' pending `publish.dispatch` jobs in the same transaction.
  `holdDispatchForToken` now holds only `scheduled` drafts, and `releaseTokenHolds` returns a channel's token
  holds whose slot is still ahead to `scheduled` or `awaiting_review` by the same rule; a past slot stays held.
  (nuoikenh#94)
- `apps/api`, `apps/worker`: a successful OAuth callback and a successful `tokens.check` release the channel's
  token holds (`releaseTokenHolds`). (nuoikenh#94)
- `apps/api`: `POST /channels/:id/review-mode` `{mode, reason}`, behind the service token (ADR-021): without a valid
  token it is a 401 and nothing changes, even with an `X-Actor`. The reason is required (422), the owner is the
  `X-Actor` the auth hook accepted (`actorOf`), and the same mode → 409 `mode_unchanged`. (nuoikenh#94)
- `packages/db`: migration `0012_voice_profiles` with `voice_profiles` and the append-only
  `voice_profile_decisions` (design #19 §2):
  - at most one approved and one draft version per channel;
  - only a draft's content can change, and the status moves draft → approved → superseded, for every role;
  - approval only through `approve_voice_profile()`, which supersedes the old version, approves the draft and
    records the decision in one transaction, under a per-channel lock; it takes the content that passed the zod
    check and refuses with `40001` if the draft changed since (`VoiceProfileChangedError`);
  - `draft_revisions.voice_profile_id` must name a profile of the same channel;
  - the `ai_ism.en` policy key, seeded with the BA's English editing list; `policy_value_ok()` (#80) gains the
    `ai_ism_list` schema with the zod rules, so `set_policy` refuses a bad list in the database too.
  `saveVoiceDraft`, `approveVoiceProfile`, `requestVoiceChanges`, `getApprovedVoiceProfile` and
  `seedVoiceExample` (the BA's worked example, as a draft only). (nuoikenh#92)
- `packages/domain`: the voice profile zod schema (design #19 §3): partial for a draft, full for approval,
  strict keys, 32 KB at most, no phrase both preferred and avoided; `aiIsmListSchema` for `ai_ism.en`.
  (nuoikenh#92)
- `packages/db`: migration `0011_sourcing` with pgvector and the sourcing tables of design #62 §3:
  `source_registry`, `source_candidates` (unique URL hash, reject reason if and only if rejected, a bge-m3
  embedding with an HNSW cosine index, no link to `assets`), `topics` (one selected per niche, language and
  day) and `coverage_gaps`. Language `en` only (D30). `app` may update only the registry switch, type and
  fetch result, a candidate's status, reason and embedding, and a topic's status; no delete. (nuoikenh#93)
- `packages/domain`: `coreBriefSchema` for `core_content_versions.brief`. Each claim has a uuid
  `source_id`, a quote and a span; at least 2 claims; every cited source is credited with an originator
  and an http(s) URL; `briefIssues` names the claim at fault. (nuoikenh#93)

- `packages/db`: migration `0010_schedule` with `schedule_slots` (`unique (channel_id, kind, slot_at)`; a slot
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
- `packages/renderer`: the `render.still` job (nuoikenh#100, #49 slice B, design #37 §2 and §4).
  `renderStillJob` checks the payload `{mediaItemId, templateCodeId, templateVersion, data, look, width, height,
  format: 'jpeg', quality: 90}`. Then it checks `data` against the template version's own schema (`TEMPLATES` in
  `src/templates.ts`, text and numbers only, D18), so an unknown template, version, size or field fails with a
  `RenderJobError` (`retry: false`) that names the field. It draws the template with Remotion's `renderStill`,
  encodes a baseline JPEG with the sRGB ICC profile (sharp, deterministic) and checks it is 1080×1350 JPEG sRGB.
  It stores the image at `drafts/media/<mediaItemId>/<sha256>.jpg` and returns `{r2Key, sha256, bytes, width,
  height, mime, colorSpace: 'srgb', ms}`.
- The first post template, `quote-card` v1 (`packages/renderer/templates/`, its own Remotion entry with the
  engine's fonts): the quote, who said it, an optional context line and the source credit, in the look's three
  colours. Its golden frames (a sample and a 208-character Vietnamese quote) are in the engine's golden test
  (`TEMPLATE_CASES`), so the `golden` CI job also runs when a template changes.
- `R2Store`: the object store on Cloudflare R2's S3 API (MinIO locally) with the sha256 kept as object metadata.
  It is configured by `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, and tested
  against the Compose MinIO image (`pnpm test:integration`). The CLI adds `bundle-templates`, `render-still`
  and `still-png`, and `--r2` for the render jobs. The renderer image bundles the templates at build time
  (`RENDER_TEMPLATES_DIR`).
- `render-docker.sh` and the `render` CI job also run `render.still` twice: the sha256 must be the same, and the
  templates bundle must draw both quote-card golden frames.

- `packages/renderer`: the `render.video` job (nuoikenh#99, #49 slice A, design #37 §4). `parseRenderVideoInput`
  (zod): `{mediaItemId, template, story, libraries}`, where the story is the timed story (one scene per shot with
  its times) and each library pin is a uuid, a version and a 64-hex sha256 (checked by shape; #65 resolves it). A
  bad payload throws `RenderJobError` (`retry: false`) naming the field, and so does a set, character or motion
  missing from the bundle's library, or a voice line whose `audioKey` is not in the store. `renderVideo` renders
  only the scenes the cache lacks (`<cache>/scenes/<sceneHash>.mp4`; the hash covers the scene, the engine
  identity, the pins and the render settings), stitches them as the engine's `story.py` does (cross-fades,
  acrossfade, voice lines at their times) to H.264 High yuv420p, AAC 48 kHz and `+faststart`. The stitch encodes
  the video in pieces (each shot's middle and each cross-fade, frame-exact) cached in `<cache>/pieces/` by their
  scenes, frames, encode and ffmpeg build, and joins them by stream copy after checking they share one set of
  H.264 parameter sets: an unchanged story encodes no video, and a changed scene re-encodes its middle and its two
  fades. The audio is mixed and encoded whole every time. It checks the Short with ffprobe and
  the MP4 box order, and puts it in the store at `drafts/media/<mediaItemId>/short.mp4` with its sha256 and the
  per-scene hashes. `ObjectStore` with `FileStore`; the R2 client comes with the job wiring (#37/#66). The CLI
  `nuoikenh-render` has `bundle`, `story`, `render-video` and `stills`.
- Render image target `renderer` (`packages/engine/Dockerfile.render`): Debian's ffmpeg from the same snapshot
  (Remotion's has no xfade), the renderer, and the engine bundled at build time, so a job never bundles. The CPU
  cap is the container's `--cpus` and `RENDER_CPUS`; the scene cache is a volume at `/cache`.
- `packages/renderer/tools/render-docker.sh` and the CI job `render`: ep01 rendered twice at 3 cores, offline (the
  second must only stitch, under 15 s, with the same scene hashes and no video piece encoded), the frame count,
  the #51 spec, and ep01's frames from the job's
  bundle against the golden frames; the timings go to the job summary.

- `packages/db`: migration `0009_directus_login` with the login `directus_rw`, a member of `app` with `CREATE` on
  `public` for its own `directus_*` tables. `migrate` requires `DIRECTUS_DB_PASSWORD` and sets it on every run,
  moves any `directus_*` table, view or sequence the owner made before this over to it (one transaction, never
  `REASSIGN OWNED`), and fails if `directus_rw` owns anything else in `public` (a function, operator or type there
  could be picked up by one of ours). `adoptDirectusTables`, `foreignDirectusObjects`, `DIRECTUS_ROLE`.
  (nuoikenh#89)
- `docker-compose.yml`, `ops/directus/check-db-login.mjs`: Directus logs in as `directus_rw`, so the owner's edits
  obey the app's grants: `review_mode` is refused, the column update lists hold, the token secrets stay unreadable.
  Before Directus starts, a check refuses a superuser, the owner, a member of `connector` or `publisher`, and
  `SESSION_COOKIE_SAME_SITE` other than `lax` or `strict` (pinned to `lax`). `ops/directus/test-directus-login.sh`
  checks all of it through the Directus REST API on a real Directus, including moving an existing install and a
  password rotation. `restore.sh`, `roles.sql` and the backup round trip carry `directus_rw` and its tables.
  (nuoikenh#89)

- `apps/api`: authentication, default deny (ADR-021). A root `onRequest` hook requires `Authorization: Bearer
  <API_SERVICE_TOKEN>` on every route except `GET /healthz` and `GET /oauth/:platform/callback`, before routing, so
  an unknown path is a 401 too. Only then is `X-Actor` read: it must be a uuid, and it is the actor of every audit
  row the request writes (400 `actor_required` or `invalid_actor` otherwise). The token must be at least 32 bytes;
  the api refuses to start without it, in every mode. Refused calls are logged with method, route, source and
  reason, never a header value. A test walks the route table, so a new route is protected by default. The OAuth
  state carries the actor who started the flow; the callback audits `channel.connect` as them. (nuoikenh#87)
- `docker-compose.yml`: `API_SERVICE_TOKEN` has no fallback value. The same file runs on the VPS, so a default
  would be a token published in this repository; unset, the api refuses to start. Locally it comes from `.env`
  (README quick start). The api (every mode) and the Directus extension (503 `api_not_configured`) also refuse
  the old published fallback by value. (nuoikenh#87, TL review)
- `packages/db`: `createNiche` and `updateChannelSettings` take the actor and write their `audit_log` row in the
  same statement as the change; `recordChannelConnected`. (nuoikenh#87)
- `ops/directus/extensions/nuoikenh-api`: the Directus endpoint extension `/nuoikenh/api/*`. A signed-in admin's
  call goes to the api with the service token and their Directus user id as `X-Actor`; nothing the browser sends
  as an actor is forwarded, anyone else gets 403 and the api is not called. Mounted in Compose. (nuoikenh#87)
- `packages/db`: migration `0008_channel_tokens` (design #61 §2, TL ruling on #86). `channel_tokens` holds each
  channel's platform token as an AES-256-GCM envelope made in Node: a fresh data key per token, wrapped with
  `TOKEN_KEK`, with `channel_id|platform` as additional data on both layers, so an envelope copied onto another
  channel does not decrypt. `app` writes the envelope and reads only the non-secret columns. `decrypt_token()`
  returns the envelope (never plaintext) to the NOLOGIN roles `connector` and `publisher` only; the new login
  `connector_rw` (in `app` and `connector`) gets its password from `CONNECTOR_DB_PASSWORD`, set by `migrate`, which
  now needs it. `oauth_state_uses` makes an OAuth state single-use. `src/tokens.ts` has `parseTokenKey`,
  `encryptToken`, `decryptToken`, `storeToken`, `fetchToken`, `markTokenFailed`, `markTokenOk`,
  `holdDispatchForToken` and `channelAccess`; `src/channels.ts` has `connectChannel` and `useOAuthState`.
  `ops/backup/roles.sql` creates the new roles, and the backup round trip checks their grants. (nuoikenh#86)
- `packages/adapters`: Meta OAuth for Facebook Pages (Facebook Login → long-lived user token → one Page token per
  Page) and Threads (60-day token, refresh), and `@nuoikenh/adapters/testing` with a fake Meta for tests.
  (nuoikenh#86)
- `apps/api`: `GET /oauth/:platform/start?niche_id=&timezone=` and `GET /oauth/:platform/callback` for `facebook`
  and `threads`. The state is signed, expires after 10 minutes and works once; a bad, expired or reused state is a
  400, missing scopes a 422 with `scope_missing:<scope>` reasons, and neither writes a channel or token. A new
  account becomes a channel in `setup` with English, review first and 1 post a day plus 3 Shorts a week; a known
  account returns its channel unchanged with the new token. Query values are redacted from request logs.
  `TOKEN_KEK` is required in production. (nuoikenh#86)
- `apps/worker`: `tokens.check` and `tokens.refresh` (daily) on the `connector_rw` login
  (`CONNECTOR_DATABASE_URL`). An invalid or undecryptable token sets `last_check_ok = false` ("access missing")
  and holds the channel's approved and scheduled drafts with `hold_reason = 'token'`; Threads tokens are renewed
  from day 50. Production needs `TOKEN_KEK` and `CONNECTOR_DATABASE_URL`. (nuoikenh#86)
- `packages/db`: migration `0007_channel_periods` with `channel_niche_periods` and `channel_status_periods`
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
- `packages/db`: migration `0006_policy_value_check` adds `policy_value_ok()`, and `set_policy` now refuses a value
  the app would refuse, with `22023` naming the key: a cosine outside 0–1, days that are not a whole number from 1
  to 730, months that are not a whole number from 1 to 120, `retention.audit_months` under 24 (NFR row 11), JSON or SQL null, any other JSON type, and any
  unknown `value_schema`. A whole number written as `24.0` is stored as `24`. The migration stops if a current
  value breaks these rules. (nuoikenh#80)
- `apps/worker`: a failed job run is reported to Sentry, tagged with the job name, as well as logged, so a stopped
  `retention.*` job is seen. Without `SENTRY_DSN` the worker logs once at start that error reporting is off.
  (nuoikenh#80)
- `packages/db`: migration `0005_publications` with `publish_attempts`, `publications` and `publication_events`
  (data-model §5, §10.1). An attempt is tied to the exact body of its revision; its idempotency key is
  `draft:revision:body sha256`, and only one attempt per key may be pending, uncertain or succeeded, so a retry
  starts only after a definite failure. A trigger allows only pending → succeeded, failed or uncertain and
  uncertain → succeeded or failed, keeps final attempts final and sets `escalated_at` once. A publication is unique
  per channel and post id, and only for a succeeded attempt of the same draft with the same post id (composite
  foreign key; only a succeeded attempt carries a post id); confirming the same post again is a no-op. `deleted_at` is set once and only with a
  `deletion_confirmed` event; a 403 or a timeout is an observation. `app` inserts an attempt only as pending and
  can't delete publications or events or change events. `src/publish.ts` has `startAttempt`, `confirmAttempt`,
  `failAttempt`, `markAttemptUncertain`, `escalateAttempt` (audit row), `resolveAttempt` (a human, with evidence),
  `recordObservation` and `confirmDeletion`. (nuoikenh#82)
- `apps/worker`: the `publish.reconcile` queue. An uncertain attempt, or a deletion check that got a 403 or a
  timeout, queues its steps (+2, +10, +60 min by default, `RECONCILE_DELAYS_SECONDS`) in the same transaction.
  Each step asks a `PlatformLookup`: found → succeeded with one publication (or the post is live), absent →
  failed (or the deletion is confirmed), unknown at the last step → escalated, logged and sent to Sentry, left
  uncertain. Until the adapters (#76) the worker runs with a lookup that always answers unknown. (nuoikenh#82)
- `packages/db`: migration `0004_rights_eligibility` with the append-only `rights_decisions` (a correction or
  renewal is a new row that supersedes the old one; evidence required for an eligible verdict; a `valid_until` or a
  `no_expiry_reason`, never both) and `consents`, and `eligibility()` (data-model §4, without brand, atoms or review
  level). For the given sources, assets and consents it returns each subject's verdict, its `limit_at` and every
  reason it is not usable, taking the newest decision already in effect, so a revocation recorded later always
  counts; `checkEligibility()` folds that into one answer with the earliest limit. UNKNOWN and
  THIRD_PARTY are never eligible, `valid_until` is the first ineligible instant, and a FACT decision on a source
  never clears an asset. `revoke_consent()` is the only change `app` can make to a consent. (nuoikenh#81)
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

### Fixed

- `ops/backup/restore.sh`: the pre-check failed with SIGPIPE (exit 141) on any backup larger than the pipe buffer,
  so a real-size backup could not be restored. `pg_restore --list` stops after the table of contents; the rest of
  the stream is now drained, still without touching the disk. A table of contents that can't be read (wrong age
  key, truncated or corrupt object) now stops the pre-check with exit 3, the target untouched. The round trip
  gains a ≥ 10 MiB case (exit 141 before the fix), a wrong-key case and a truncated-object case, and counts the
  migrations instead of expecting two. (nuoikenh#90)

### Changed

- `packages/engine` joins the pnpm workspace (ADR-020, nuoikenh#99): `@nuoikenh/engine`, pnpm scripts,
  `package-lock.json` replaced by `pnpm-lock.yaml`. `engine.yml` is folded into `ci.yml`; the jobs keep their
  names (`engine` is still a required check), and `golden` also runs on a lockfile change. The app image leaves
  out the engine and the renderer, which have their own image.

- Runbook §0: the GitHub settings are optional, deferred by the owner (D48). If the owner sets up the ruleset, it
  requires all eight checks (the seven in `ci.yml` plus `engine`); `main-guard` is not a required check (it runs
  only on pushes to `main`) and failed once, as expected, on the first push. (nuoikenh#69)

- `restore.sh` streams download → age → `pg_restore`; no dump, encrypted or not, is written to disk. (nuoikenh#72)
- `main-guard` is the second check behind the `main` ruleset now that the repository is public (D40). (nuoikenh#72)
