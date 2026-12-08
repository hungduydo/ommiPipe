-- nuoikenh#78 (TL design, 2026-12-08): the api and worker log in as `app_rw`, a member of `app`, so
-- the grants of 0000_cross_cutting apply at runtime. Only the one-shot `migrate` service uses the
-- owner role. Hand-written: no table changes, so drizzle-kit tracks nothing here.
--
-- No password here: `migrate` sets it on every run from APP_DB_PASSWORD (src/migrate-cli.ts).
-- Until then the role cannot log in. Roles are cluster-wide, so another database on the same server
-- may have created it already, possibly at the same moment.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw LOGIN IN ROLE app;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
-- Membership is what gives `app_rw` its rights, so make sure of it even when the role already
-- existed. Race-safe for the same reason as the role.
DO $$
BEGIN
  IF NOT pg_has_role('app_rw', 'app', 'member') THEN
    GRANT app TO app_rw;
  END IF;
EXCEPTION WHEN unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
-- pg-boss keeps its queue in `pgboss` and migrates its own tables there at start (it may add a table
-- per queue), so the worker's login owns that schema and nothing else. In `public` it has only the
-- rights of `app`.
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_rw;
--> statement-breakpoint
-- A `pgboss` schema left by a worker that ran as the owner before this migration cannot be handed
-- over safely, so stop with instructions instead of guessing. It holds only queue state.
DO $$
BEGIN
  IF (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'pgboss') <> 'app_rw'::regrole THEN
    RAISE EXCEPTION 'schema pgboss exists and is not owned by app_rw'
      USING ERRCODE = 'object_in_use',
            HINT = 'It was created by a worker running as the owner before nuoikenh#78. Stop the worker, run DROP SCHEMA pgboss CASCADE as the owner (only queue state is lost; cron schedules are registered again at start), then re-run migrate.';
  END IF;
END
$$;
--> statement-breakpoint
-- Already the default in PostgreSQL 15 and later; stated so that `app` and `app_rw` can never
-- create tables in `public` whatever the server's history.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
