-- nuoikenh#89 (TL design, 2026-12-18): Directus logs in as `directus_rw`, a member of `app`, so the owner's
-- edits in Directus obey exactly the app's grants: `review_mode` is never written directly (D28, ADR-017),
-- the column update lists hold, and the token secrets stay unreadable (#86). Hand-written: no table
-- changes, so drizzle-kit tracks nothing here.
--
-- It is not a superuser, not the owner and not in `connector` or `publisher`. Its one extra right is CREATE
-- on schema public, so Directus can create and migrate its own `directus_*` tables, which it then owns.
-- `migrate` checks on every run that it owns nothing else in public (src/directus.ts), and moves any
-- `directus_*` table made before #89 by the owner over to it.
--
-- No password here: `migrate` sets it on every run from DIRECTUS_DB_PASSWORD, like app_rw (#78). Roles are
-- cluster-wide, so another database on the same server may have created it already, possibly at the same
-- moment: the same race-safe blocks as 0001_runtime_role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'directus_rw') THEN
    CREATE ROLE directus_rw LOGIN IN ROLE app;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT pg_has_role('directus_rw', 'app', 'member') THEN
    GRANT app TO directus_rw;
  END IF;
EXCEPTION WHEN unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO directus_rw;
