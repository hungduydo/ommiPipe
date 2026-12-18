-- The two cluster-wide roles a restored database needs before pg_restore (nuoikenh#79). pg_dump never
-- carries roles, but the dump's owners and grants name them. Same race-safe blocks as migrations
-- 0000_cross_cutting and 0001_runtime_role; running it again changes nothing. No password: the normal
-- `migrate` run sets the app_rw password afterwards (runbook §6 step 5). Run by restore.sh with
-- ON_ERROR_STOP, as the target's owner login (a superuser).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app') THEN
    CREATE ROLE app NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw LOGIN IN ROLE app;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT pg_has_role('app_rw', 'app', 'member') THEN
    GRANT app TO app_rw;
  END IF;
EXCEPTION WHEN unique_violation THEN
  NULL;
END
$$;
