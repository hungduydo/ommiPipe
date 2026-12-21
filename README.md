# nuoikenh-platform

The OmniPipe ("nuôi kênh") content platform: a TypeScript modular monolith with two entry
points (`api`, `worker`) on one PostgreSQL database, Directus as the owner's review queue and
admin screen, and one publishing adapter per platform. It runs locally in Docker Compose
(option C, ADR-014); nothing is hosted yet.

Design (TL): `10-architecture/` in the PO repository: `architecture.md`, `tech-stack.md`,
`deployment.md`, `data-model.md`, `adr-log.md`.

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22 LTS (≥ 22.12) | `.nvmrc` pins 22 |
| pnpm | 11.0.8 | `npm i -g pnpm@11.0.8` or `corepack enable` (the version is pinned in `package.json`) |
| Docker | Engine 27+ with Compose v2 | Docker Desktop on macOS; give it ≥ 6 GB RAM |

## Quick start

```bash
pnpm i
# Once: the api's service token (ADR-021). The api refuses to start without it; there is no default.
echo "API_SERVICE_TOKEN=$(openssl rand -base64 48 | tr -d '\n')" >> .env
docker compose up            # or: docker compose up -d --wait
```

The first run builds the app image and pulls the service images (crawl4ai alone is about
2.3 GB). After that, every container reports healthy in about a minute:

```bash
docker compose ps
curl http://localhost:3300/healthz   # {"status":"ok","service":"api","db":"up"}
```

Stop with `docker compose down` (add `-v` to delete the local data volumes).

## Services

| Service | Port on 127.0.0.1 | What it is | Health check |
|---|---|---|---|
| `api` | 3300 | Fastify, default deny: every route but `GET /healthz` and the OAuth callbacks needs `Authorization: Bearer $API_SERVICE_TOKEN` and an `X-Actor` (ADR-021); the owner calls it through Directus at `/nuoikenh/api/...`. Routes: `POST /niches` and `PATCH /channels/:id` (channel settings), `POST /channels/:id/activate` (the activation checks; 422 with the reasons), `GET /oauth/<facebook\|threads>/start` and `/callback` (connect a Page or Threads account; needs the Meta app ids, see `.env.example`), `GET /healthz`; review endpoints come with #63 | `/healthz`: 200 with the DB up, 503 with it down |
| `migrate` | — | One-shot, as the database owner: applies pending migrations, sets the `app_rw`, `connector_rw` and `directus_rw` passwords from `APP_DB_PASSWORD`, `CONNECTOR_DB_PASSWORD` and `DIRECTUS_DB_PASSWORD`, and moves Directus's own tables to `directus_rw`, then exits; `api` and `worker` start after it succeeds and log in as `app_rw` (the worker's token jobs as `connector_rw`), Directus as `directus_rw` | exit code 0 |
| `worker` | — | pg-boss jobs: the `system.cron_check` sample (every minute), `schedule.plan` (a 5-minute sweep that plans each active channel's next 7 local days once per local day, from 00:05 in its zone), the retention jobs (`retention.audit`, daily), `publish.reconcile` (looks for an uncertain post at +2, +10 and +60 min, `RECONCILE_DELAYS_SECONDS`) and the token jobs (`tokens.check` and `tokens.refresh`, daily, when `TOKEN_KEK` and `CONNECTOR_DATABASE_URL` are set) | internal `:8080/healthz`: 503 when the DB is down or the heartbeat is stale |
| `postgres` | 5432 | PostgreSQL 16 + pgvector 0.8.7 | `pg_isready` |
| `directus` | 8055 | Directus 11 on the same database as `directus_rw`, never the owner (nuoikenh#89; a check refuses to start it otherwise); starts after `migrate`. The `nuoikenh-api` endpoint extension (`ops/directus/extensions/`) passes a signed-in admin's calls to the api with the service token and their user id | `/server/health` |
| `directus-setup` | — | One-shot: sets how Directus shows and edits niches and channels (`ops/directus/setup-collections.mjs`, metadata only), then exits | exit code 0 |
| `crawl4ai` | 11235 | Crawl4AI 0.9.6, fetches source pages | `/health` |
| `minio` | 9000 (API), 9001 (console) | S3 API standing in for Cloudflare R2 | `mc ready local` |

Every host port can be changed in a `.env` file: copy `.env.example`. Publishing adapters always
run in `ADAPTERS_MODE=dry-run` in this stack. Sentry is off unless `SENTRY_DSN` is set.

## Scripts (run from the root)

| Command | Does |
|---|---|
| `pnpm build` | Builds every package and app (`tsc`, Turborepo-cached) |
| `pnpm lint` | ESLint (typescript-eslint) in every workspace |
| `pnpm typecheck` | `tsc --noEmit`, strict, sources and tests |
| `pnpm test` | Vitest unit tests in every workspace |
| `pnpm test:integration` | Integration tests on a real PostgreSQL 16 + pgvector in Testcontainers (needs Docker) |

Run one workspace with a filter, e.g. `pnpm --filter @nuoikenh/api test`.

## Layout

```
apps/
  api/        HTTP entry point (Fastify)
  worker/     job entry point: pg-boss cron jobs and the retention-job framework
packages/
  shared/     env parsing (zod), Sentry set-up
  db/         Postgres pool, Drizzle schema, SQL migrations (migrations/README.md), policy and retention helpers
  domain/     domain types, schemas and rules
  llm/        LLM provider abstraction and versioned prompts (ADR-005)
  adapters/   publishing adapters: Facebook Page, Threads, YouTube (ADR-018)
  renderer/   the render jobs over packages/engine: render.video (zod contract, scene cache, ffmpeg stitch to
              the #51 spec, nuoikenh#99) and render.still (post templates in templates/, 1080×1350 JPEG sRGB,
              nuoikenh#100), the R2 store, its image (engine Dockerfile.render, target renderer) and
              tools/render-docker.sh
  ui/         design tokens (tokens.json → tokens.css, tokens.ts) and shared Vue 3 components (D37)
  engine/     Canvas video engine (Remotion), imported with its history from pov-animation (ADR-020,
              nuoikenh#69); in the pnpm workspace since nuoikenh#99, golden frames in its pinned render image
tools/ci/           CI helpers (main-guard)
ops/backup/         nightly encrypted backup and restore (Compose profile `backup`)
docs/runbook.md     what to do when things break
Dockerfile          one image; `api` by default, `worker` by command
docker-compose.yml  local stack
```

## CI

`.github/workflows/ci.yml` runs `lint`, `typecheck`, `unit`, `integration`, `build` (image, no push), `gitleaks`
(secrets in any commit) and `commit-emails` (only the owner's noreply address) on every pull request and push to
`main`. The repository is public (D40), so the `main` ruleset requires these checks before a merge;
`main-guard.yml` is the second check: it fails, and alerts the TL/dev Telegram group, on any push to `main` that is
not the merge commit of a merged pull request with all eight checks green. The eighth, `engine`, is in `ci.yml` too
(nuoikenh#99 folded `engine.yml` in): it runs the engine's typecheck, tools tests and story checks when
`packages/engine/` changed, and reports success at once when it did not. `golden` (the engine's golden frames in the
pinned render image) and `render` (the `render.video` job on ep01 in the renderer image) run when the engine, the
renderer or the lockfile changed; a PR that runs `golden` merges only with it green (D52). Actions are pinned to commit SHAs and
Dependabot proposes updates weekly. The owner's optional GitHub settings (deferred, D48) are in [docs/runbook.md](docs/runbook.md) §0.

## Backups

Nightly `pg_dump`, encrypted with age, to a private bucket with a 30-day lifecycle (D21). Turn it on with
`BACKUP_AGE_RECIPIENTS` set and `docker compose --profile backup up -d`; restore steps are in
[docs/runbook.md](docs/runbook.md) §6.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).
