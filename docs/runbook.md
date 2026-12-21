# Runbook

Skeleton from nuoikenh#72 (deployment.md §7). Each entry is: how you notice it, what to check, what to do, and
who to tell. Entries marked *(skeleton)* get their concrete commands when the feature they cover is built; the
card that fills them in is named. Restore (§6) is complete now; §0 lists the owner's optional GitHub settings.

Everyone on call: the TL and the dev on duty. Alerts go to the TL/dev Telegram group. Anything public, or any
change to a channel's review switch, goes to the owner.

## 0. GitHub settings (optional, deferred by the owner)

The repository is public (D40, ADR-020). On 2026-12-07 the owner pushed it without the rest of these settings
(D48); the two ticked below are on. The others are optional, and the owner can turn any of them on at any time, on
github.com logged in as `hungduydo`. Until then the guards are the email push block and push protection (both on),
the nuoikenh#69 pre-push gate on the rewritten history (noreply emails only, no stripped files, gitleaks clean), CI
on every pull request (including `gitleaks` and `commit-emails`), and `main-guard` after every push to `main`.

**Account → Settings → Emails**

- [ ] "Keep my email addresses private" is on.
- [x] "Block command line pushes that expose my email" is on, since 2026-12-07 (D48). GitHub then rejects
      any push that carries a non-noreply email: this is the real guard; the `commit-emails` check is the second one.

**Repository → Settings → General → Pull Requests**

- [ ] Allow squash merging only (merge commits and rebase merging off).
- [ ] "Automatically delete head branches" is on.

**Repository → Settings → Rules → Rulesets → New branch ruleset, named `main`**

- [ ] Target: the default branch (`main`). Enforcement: Active. Bypass list: empty.
- [ ] Restrict deletions.
- [ ] Block force pushes.
- [ ] Require linear history.
- [ ] Require a pull request before merging, with **0** required approvals (the owner is the only account,
      so 1 approval would block every merge; the TL review is recorded on the Kanzo card), dismiss stale
      approvals on new pushes, and require conversation resolution.
- [ ] Require status checks to pass, with branches up to date, all eight: `lint`, `typecheck`, `unit`,
      `integration`, `build`, `gitleaks`, `commit-emails` and `engine`, all in `.github/workflows/ci.yml`
      (`engine` moved there from `engine.yml` in nuoikenh#99, with the same name). All eight have run since the
      first push, so GitHub lists them.
      `main-guard` is not a required check: it runs only on pushes to `main`, never on a pull request, so a
      ruleset that required it would block every merge.

`main-guard` failed once, on the first push (nuoikenh#69), because that push was not a merged pull request. This
is expected; QA records it as evidence for nuoikenh#72. `gitleaks` also failed on that push without finding
anything: for a push that starts at the root commit, gitleaks-action scans `<root>^..HEAD`, which git cannot
resolve, so it scanned nothing. Only a first push starts at the root. The nuoikenh#69 gate had already scanned the
full history locally with no leaks, and every pull request and later push scans its own range.

**Repository → Settings → Code security** (all free on public repositories)

- [ ] Secret scanning.
- [x] Push protection, on since 2026-12-07 (D48).
- [ ] Dependabot alerts.
- [ ] Dependabot security updates.

**Repository → Settings → Actions → General**

- [ ] Fork pull request workflows: "Require approval for all external contributors".
- [ ] Workflow permissions: "Read repository contents and packages permissions".
- [ ] "Allow GitHub Actions to create and approve pull requests" stays off.

Secrets live only in Actions secrets or SOPS files, never in the repository, whether or not these settings are on.

## 1. Platform token expired *(skeleton — filled by #61)*

- **Notice:** `tokens.check` (daily) or `tokens.refresh` fails; publish attempts fail with an auth error; the daily digest shows the channel as blocked.
- **Check:** `channel_tokens` row for the channel (expiry, last refresh); the adapter's error code in `publish_attempts`.
- **Do:** the owner reconnects the channel through the OAuth flow in Directus. Never paste another account's token. Scheduled items stay scheduled; items past `slot_at` become `missed` (#63), never published late without approval.
- **Tell:** the owner (reconnect needed), with the channel name.

## 2. Platform rejected a post *(skeleton — filled by #63 and the adapter cards)*

- **Notice:** `publish_attempts.outcome = failed` with a platform error; Sentry event from the adapter.
- **Check:** the error code against the platform's docs; the AI-label decision for that draft; whether the media passed `media.validate`.
- **Do:** fix the cause (label, media spec, text length) and create a new revision, which needs approval again in a `review_first` channel. A policy warning → switch the channel to `review_first` the same day (ADR-017 note) and log the reason.
- **Tell:** the owner if the rejection mentions a policy or a strike.

## 3. Upload limit or API quota reached *(skeleton — filled by #66)*

- **Notice:** YouTube `quotaExceeded`, Meta rate-limit codes; `quota_ledger` near the limit in the daily digest.
- **Check:** `quota_ledger` for today; which job used the quota.
- **Do:** let the dispatch guard hold the remaining items; they retry after the quota resets. Do not switch accounts. If it recurs, the TL raises the quota request (YouTube audit only above 100 uploads/day, ADR-013 note).
- **Tell:** the owner when a slot will be missed.

## 4. Render stuck *(skeleton — filled by #49)*

- **Notice:** the render-wait alert (> 5 min, architecture §6); a Short stays in `media` state.
- **Check:** `docker compose ps renderer`, its logs, CPU and memory; the job in pg-boss (`state`, `retrycount`).
- **Do:** restart the renderer container; the job retries. A Short that misses its slot is held with the reason, never replaced by a text post.
- **Tell:** the TL if it happens twice in a week (upgrade trigger, ADR-019).

## 5. Disk full

- **Notice:** Postgres or the renderer fails with `No space left on device`; containers restart in a loop.
- **Check:** `df -h`; `docker system df`; the size of `out/` renders and Docker build cache.
- **Do:** `docker builder prune` and `docker image prune` (dangling only); delete old local renders that are already in R2. Never delete a Postgres volume. Check that the nightly backup ran after space is back (§6).
- **Tell:** the TL; plan a bigger disk if it repeats.

## 6. Restore from backup

Backups: `pg_dump` (custom format), encrypted with age to the TL's and one dev's public keys, uploaded to the private
backup bucket under `postgres/YYYY/MM/DD/nuoikenh-<UTC>.dump.age`, kept 30 days by the bucket's lifecycle rule
(RPO ≤ 24 h before go-live, D21). The `backup` service (Compose profile `backup`) keeps the newest successful backup
younger than 23 h and turns unhealthy after 26 h without one.

**Check that backups are running**

```bash
docker compose --profile backup ps backup        # healthy = a backup in the last 26 h
docker compose --profile backup logs --tail 5 backup
```

**Restore on a second machine** (monthly drill, or for real)

Rules (nuoikenh#79): the dump keeps owners and grants, so the target's owner login must have **the same name as the
source's** (`POSTGRES_USER`, `nuoikenh` by default) and be a superuser. `restore.sh` checks both before it changes
anything, then creates the `app` and `app_rw` roles (`ops/backup/roles.sql`) and restores. The target database must
be empty: to restore again, drop and create the database (the roles stay). Backups taken before nuoikenh#79 have no
grants and are not restorable; `restore.sh` refuses them.

1. Clone the repo, `pnpm i`, then start an empty database: `docker compose up -d --wait postgres`.
   For a real restore, stop `api` and `worker` first so nothing writes during the restore.
2. Put the age private key in a file the container can read (for example `./restore-key.txt`, mode 600, never committed).
3. Set the backup bucket variables in `.env` (`BACKUP_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_AWS_ACCESS_KEY_ID`,
   `BACKUP_AWS_SECRET_ACCESS_KEY`, `BACKUP_AWS_REGION=auto` for R2).
4. Restore the newest backup:

   ```bash
   docker compose --profile backup run --rm --no-deps \
     -v "$PWD/restore-key.txt:/keys/id.txt:ro" \
     -e BACKUP_AGE_IDENTITY_FILE=/keys/id.txt \
     -e TARGET_DATABASE_URL=postgres://nuoikenh:nuoikenh-local@postgres:5432/nuoikenh \
     backup restore.sh latest
   ```

   The restore runs in one transaction, so a failure part-way leaves the database empty and you can retry it.
   It refuses a backup older than 24 h (exit 2). Add `--allow-stale` after `latest` only when that is the best
   backup there is, and write the data-loss window in the drill record. Exit 3 means the pre-check failed and the
   target is untouched: an owner name that differs from the backup's (drop the target, start it again with the right
   `POSTGRES_USER`, and repeat), a login that is not a superuser, a database that is not empty, a backup from
   before nuoikenh#79, or a backup whose table of contents can't be read: a wrong age key, or a truncated or corrupt
   object (`could not read the backup's table of contents`; check the key file, then try the previous backup by its
   object key instead of `latest`). A dump of any size passes the pre-check (nuoikenh#90).
5. Start the stack (`docker compose up -d --wait`). `migrate` sees every migration as applied and sets the `app_rw`
   `connector_rw` and `directus_rw` passwords from `APP_DB_PASSWORD`, `CONNECTOR_DB_PASSWORD` and
   `DIRECTUS_DB_PASSWORD`; then `api` and `worker` log in as
   `app_rw`. The stored platform tokens open only with the same `TOKEN_KEK` as before the restore (§7). Check `/healthz` and spot-check the
   newest rows.
6. Delete the key file. Record the drill: date, backup age, wall time, pass or fail.

**Lifecycle rule** (once per bucket): `docker compose --profile backup run --rm --no-deps backup apply-lifecycle.sh`
prints the active rule (expire `postgres/` after 30 days).

**Automated check:** `ops/backup/test-roundtrip.sh` runs the whole path in its own Compose project (it never touches
the default stack): seed an audit row, a marker row and a pg-boss job → backup → restore into a fresh Postgres → roles,
`app` grants and rows are back, `migrate` exits 0, `app_rw` cannot update `audit_log` but can insert, `pgboss` is owned
by `app_rw`, pg-boss starts and finds the job → a restore into the non-empty database is refused → the same checks
after a restore into a recreated database with the roles already there → a target with another owner name is refused
and left untouched → lifecycle rule present.

## 7. Database logins and the `app_rw` password

`api` and `worker` log in as `app_rw`, a member of `app`, so they can only read, insert and call the
`SECURITY DEFINER` functions; they own only the `pgboss` schema. The one-shot `migrate` service (and the backup) use
the owner role (nuoikenh#78).

- **Notice:** `api` or `worker` exits at start with `database login refused: password authentication failed for user
  "app_rw"`, or with `refusing to run as database role …` when its `DATABASE_URL` points at the owner.
- **Do (rotate or reset the password):** change `APP_DB_PASSWORD` (SOPS in production, `.env` locally; letters,
  digits, `-` and `_` only, because it goes into a URL), then `docker compose run --rm migrate` (it sets the password on
  every run) and `docker compose up -d --wait api worker`.
- **Check:** `docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select usename, application_name
  from pg_stat_activity where datname = current_database()"` shows `app_rw` for `api` and `worker`.

**The token login and key (nuoikenh#86, design #61 §2).** The worker's `tokens.check` and `tokens.refresh` log in as
`connector_rw` (`CONNECTOR_DATABASE_URL`), the only login that may call `decrypt_token()`; `migrate` sets its password
from `CONNECTOR_DB_PASSWORD` the same way, and refuses to run without it. Platform tokens are encrypted in Node with
`TOKEN_KEK` (32 random bytes, base64, SOPS in production), which `api` and `worker` need and Postgres never sees.

- **Notice:** `migrate` exits with `CONNECTOR_DB_PASSWORD is not set`; `worker` exits with `CONNECTOR_DATABASE_URL logs
  in as …` or a refused `connector_rw` login; `api` or `worker` exits with `TOKEN_KEK must be 32 random bytes`; channels
  show "access missing" with reason `token_undecryptable` after a key change.
- **Do:** rotate `CONNECTOR_DB_PASSWORD` like `APP_DB_PASSWORD` above. Never change `TOKEN_KEK` alone: the tokens stored
  under the old key stop opening. Until the `tokens.rewrap` job exists (design #61 §2), a new key means connecting each
  channel again.
- **Check:** the `pg_stat_activity` query above shows `connector_rw` for `worker` once a token job has run.

**The api service token (nuoikenh#87, ADR-021).** Every api call except `/healthz` and the OAuth callback needs
`Authorization: Bearer $API_SERVICE_TOKEN`; only `api` and `directus` have the token, and the owner reaches the api
through Directus (`/nuoikenh/api/...`), which adds it with their user id as `X-Actor`.

- **Notice:** `api` exits at start with `API_SERVICE_TOKEN: …` (missing, shorter than 32 bytes, or with spaces);
  Directus calls to `/nuoikenh/api/...` answer 503 `api_not_configured` (no token in Directus) or the api logs
  `api call refused` with `reason: bad_token` (the two containers disagree). Repeated `api call refused` lines from
  unknown addresses mean someone is probing.
- **Do (rotate):** set a new value (`openssl rand -base64 48`; SOPS in production, `.env` locally), then
  `docker compose up -d --wait api directus`. The old token stops working at once; a few seconds of 401s while the
  two restart is expected.
- **Check:** `curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3300/niches` answers 401, and a change
  made in Directus shows the owner's user id as `actor` in `audit_log`.

**Directus's login (nuoikenh#89).** Directus logs in as `directus_rw`, a member of `app`: what the owner does in
Directus obeys the app's grants (`review_mode` only through the review-mode switch, the column update lists, no token
secrets). Its one extra right is `CREATE` on `public`, for its own `directus_*` tables. `migrate` sets its password
from `DIRECTUS_DB_PASSWORD`, moves any `directus_*` table the owner made before #89 over to it, and checks that it
owns nothing else in `public`.

- **Notice:** `directus` exits at start with `refusing to start Directus as database role …` (it was given the
  owner's login) or `SESSION_COOKIE_SAME_SITE is none` (it must stay `lax` or `strict`, ADR-021); `migrate` exits with
  `DIRECTUS_DB_PASSWORD is not set`, or with `directus_rw owns objects in public that are not directus_*` and their
  list; an edit in Directus fails with `permission denied` (the grant refused it, as designed).
- **Do:** rotate `DIRECTUS_DB_PASSWORD` like `APP_DB_PASSWORD` above, then `docker compose up -d --wait directus`.
  For foreign objects, look at each one listed (something created it through Directus or a `directus_rw` login), then
  drop it, or `ALTER … OWNER TO` the owner if it is ours, and re-run `migrate`. Never give `directus_rw` more rights.
- **Check:** `docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select distinct
  relowner::regrole from pg_class where relname like 'directus\_%'"` shows only `directus_rw`, and
  `docker compose exec directus printenv SESSION_COOKIE_SAME_SITE` shows `lax`.

