-- The cluster-wide roles a restored database needs before pg_restore (nuoikenh#79). pg_dump never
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

-- nuoikenh#86 (design #61 §2 "Token keys and roles"): the secret roles. connector and publisher may
-- execute decrypt_token(); connector_rw is the worker's login for the token jobs. Same blocks as
-- migration 0005_channel_tokens; the normal `migrate` run sets the connector_rw password afterwards.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'connector') THEN
    CREATE ROLE connector NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'publisher') THEN
    CREATE ROLE publisher NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'connector_rw') THEN
    CREATE ROLE connector_rw LOGIN IN ROLE app, connector;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT pg_has_role('connector_rw', 'app', 'member') THEN
    GRANT app TO connector_rw;
  END IF;
  IF NOT pg_has_role('connector_rw', 'connector', 'member') THEN
    GRANT connector TO connector_rw;
  END IF;
EXCEPTION WHEN unique_violation THEN
  NULL;
END
$$;

-- nuoikenh#89: Directus's login, in app, with CREATE on public for its own directus_* tables (that grant is
-- in the dump; the role is not). Same blocks as migration 0009_directus_login; `migrate` sets its password.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'directus_rw') THEN
    CREATE ROLE directus_rw LOGIN IN ROLE app;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

DO $$
BEGIN
  IF NOT pg_has_role('directus_rw', 'app', 'member') THEN
    GRANT app TO directus_rw;
  END IF;
EXCEPTION WHEN unique_violation THEN
  NULL;
END
$$;
