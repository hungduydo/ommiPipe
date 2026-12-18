CREATE TYPE "public"."actor_kind" AS ENUM('owner', 'system', 'job');--> statement-breakpoint
CREATE TYPE "public"."cost_kind" AS ENUM('llm', 'embedding', 'tts', 'render', 'crawl', 'publish', 'storage');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_kind" "actor_kind" NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text,
	"channel_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor_not_empty" CHECK (actor <> ''),
	CONSTRAINT "audit_log_action_not_empty" CHECK (action <> ''),
	CONSTRAINT "audit_log_subject_type_not_empty" CHECK (subject_type <> '')
);
--> statement-breakpoint
CREATE TABLE "cost_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"kind" "cost_kind" NOT NULL,
	"provider" text NOT NULL,
	"units" numeric NOT NULL,
	"unit" text NOT NULL,
	"cost_usd" numeric(12, 6) NOT NULL,
	"channel_id" uuid,
	"job_id" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_ledger_provider_not_empty" CHECK (provider <> ''),
	CONSTRAINT "cost_ledger_units_not_negative" CHECK (units >= 0),
	CONSTRAINT "cost_ledger_unit_not_empty" CHECK (unit <> ''),
	CONSTRAINT "cost_ledger_cost_usd_not_negative" CHECK (cost_usd >= 0)
);
--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"basis" text NOT NULL,
	"set_by" text NOT NULL,
	"channel_id" uuid,
	"subject_type" text,
	"subject_id" text,
	"covers_from" timestamp with time zone,
	"covers_to" timestamp with time zone,
	"until" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_holds_basis_not_empty" CHECK (basis <> ''),
	CONSTRAINT "legal_holds_set_by_not_empty" CHECK (set_by <> ''),
	CONSTRAINT "legal_holds_subject_type_not_empty" CHECK (subject_type <> ''),
	CONSTRAINT "legal_holds_subject_id_not_empty" CHECK (subject_id <> ''),
	CONSTRAINT "legal_holds_until_after_created" CHECK (until is null or until > created_at),
	CONSTRAINT "legal_holds_released_after_created" CHECK (released_at is null or released_at >= created_at),
	CONSTRAINT "legal_holds_covers_range" CHECK (covers_from is null or covers_to is null or covers_to > covers_from),
	CONSTRAINT "legal_holds_subject_id_needs_type" CHECK (subject_id is null or subject_type is not null)
);
--> statement-breakpoint
CREATE TABLE "policy_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"value" jsonb NOT NULL,
	"changed_by_kind" "actor_kind" NOT NULL,
	"changed_by" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_config_key_version_unique" UNIQUE("key","version"),
	CONSTRAINT "policy_config_version_positive" CHECK (version > 0),
	CONSTRAINT "policy_config_changed_by_not_empty" CHECK (changed_by <> ''),
	CONSTRAINT "policy_config_reason_not_empty" CHECK (reason <> '')
);
--> statement-breakpoint
CREATE TABLE "policy_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"value_schema" text NOT NULL,
	CONSTRAINT "policy_keys_key_format" CHECK (key ~ '^[a-z][a-z0-9_.]*$'),
	CONSTRAINT "policy_keys_description_not_empty" CHECK (description <> ''),
	CONSTRAINT "policy_keys_value_schema_not_empty" CHECK (value_schema <> '')
);
--> statement-breakpoint
ALTER TABLE "policy_config" ADD CONSTRAINT "policy_config_key_policy_keys_key_fk" FOREIGN KEY ("key") REFERENCES "public"."policy_keys"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_occurred_at_idx" ON "audit_log" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "audit_log_channel_occurred_at_idx" ON "audit_log" USING btree ("channel_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_log_subject_idx" ON "audit_log" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "cost_ledger_occurred_at_idx" ON "cost_ledger" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "cost_ledger_channel_occurred_at_idx" ON "cost_ledger" USING btree ("channel_id","occurred_at");--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line (data-model.md §11): drizzle-kit generated the tables above from
-- src/schema.ts and does not track what follows. See migrations/README.md.
-- ---------------------------------------------------------------------------------------------

-- The role the api and worker act as. Roles are cluster-wide, so another database on the same
-- server may have created it already, possibly at the same moment.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app') THEN
    CREATE ROLE app NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;
--> statement-breakpoint
CREATE VIEW policy_config_current AS
  SELECT DISTINCT ON (key) key, version, value, changed_by_kind, changed_by, reason, created_at
  FROM policy_config
  ORDER BY key, version DESC;
--> statement-breakpoint
-- The only way to change a policy value: takes the next version under a per-key advisory lock and
-- logs who and why in audit_log in the same transaction. The app validates the value against the
-- key's zod schema (policy_keys.value_schema) before the call.
CREATE FUNCTION set_policy(p_key text, p_value jsonb, p_actor_kind actor_kind, p_actor text, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_old jsonb;
  v_version integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('policy:' || p_key));
  SELECT value, version INTO v_old, v_version
    FROM policy_config WHERE key = p_key ORDER BY version DESC LIMIT 1;
  v_version := coalesce(v_version, 0) + 1;
  INSERT INTO policy_config (key, version, value, changed_by_kind, changed_by, reason)
    VALUES (p_key, v_version, p_value, p_actor_kind, p_actor, p_reason);
  INSERT INTO audit_log (actor_kind, actor, action, subject_type, subject_id, details)
    VALUES (p_actor_kind, p_actor, 'policy.changed', 'policy_config', p_key,
            jsonb_build_object('version', v_version, 'old', v_old, 'new', p_value, 'reason', p_reason));
  RETURN v_version;
END
$$;
--> statement-breakpoint
-- Releases a hold once and logs it. Returns the release time.
CREATE FUNCTION release_legal_hold(p_id uuid, p_actor text, p_reason text, p_actor_kind actor_kind DEFAULT 'owner')
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_released timestamptz;
BEGIN
  IF coalesce(p_actor, '') = '' OR coalesce(p_reason, '') = '' THEN
    RAISE EXCEPTION 'release_legal_hold: actor and reason are required' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE legal_holds SET released_at = now()
    WHERE id = p_id AND released_at IS NULL
    RETURNING released_at INTO v_released;
  IF v_released IS NULL THEN
    IF EXISTS (SELECT FROM legal_holds WHERE id = p_id) THEN
      RAISE EXCEPTION 'legal hold % is already released', p_id USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RAISE EXCEPTION 'legal hold % does not exist', p_id USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO audit_log (actor_kind, actor, action, subject_type, subject_id, details)
    VALUES (p_actor_kind, p_actor, 'legal_hold.released', 'legal_hold', p_id::text,
            jsonb_build_object('reason', p_reason));
  RETURN v_released;
END
$$;
--> statement-breakpoint
-- Deletes audit_log rows older than `retention.audit_months` (24, NFR row 11) that no active hold
-- covers, logs the count and returns it. p_now is the fake clock for tests.
-- Active hold: not released, and no `until` or `until` after p_now.
-- A hold covers a row when each of its non-null scope fields matches the row.
CREATE FUNCTION retention_audit_purge(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_months integer;
  v_cutoff timestamptz;
  v_deleted integer;
BEGIN
  -- `app` may call this function, so a caller must not be able to widen the delete: a clock in
  -- the future, or a retention period under the NFR row 11 minimum, would remove rows that must be
  -- kept. A clock in the past only deletes less. 5 minutes allow for worker and database clock skew.
  IF p_now IS NULL OR p_now > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'retention_audit_purge: p_now % is in the future (now() is %)', p_now, now()
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT (value #>> '{}')::integer INTO v_months
    FROM policy_config_current WHERE key = 'retention.audit_months';
  IF v_months IS NULL THEN
    RAISE EXCEPTION 'policy retention.audit_months is not set' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_months < 24 THEN
    RAISE EXCEPTION 'policy retention.audit_months is %, under the 24-month minimum (NFR row 11)', v_months
      USING ERRCODE = 'invalid_parameter_value',
            HINT = 'A shorter period needs a PO decision and a migration.';
  END IF;
  v_cutoff := p_now - make_interval(months => v_months);
  WITH gone AS (
    DELETE FROM audit_log a
    WHERE a.occurred_at < v_cutoff
      AND NOT EXISTS (
        SELECT FROM legal_holds h
        WHERE h.released_at IS NULL
          AND (h.until IS NULL OR h.until > p_now)
          AND (h.channel_id IS NULL OR h.channel_id = a.channel_id)
          AND (h.subject_type IS NULL OR h.subject_type = a.subject_type)
          AND (h.subject_id IS NULL OR h.subject_id = a.subject_id)
          AND (h.covers_from IS NULL OR a.occurred_at >= h.covers_from)
          AND (h.covers_to IS NULL OR a.occurred_at <= h.covers_to))
    RETURNING 1)
  SELECT count(*) INTO v_deleted FROM gone;
  INSERT INTO audit_log (actor_kind, actor, action, subject_type, details)
    VALUES ('job', 'retention.audit', 'retention.audit.purged', 'audit_log',
            jsonb_build_object('deleted', v_deleted, 'cutoff', v_cutoff, 'months', v_months, 'now', p_now));
  RETURN v_deleted;
END
$$;
--> statement-breakpoint
-- Privileges for `app`: read the policy, insert ledger, hold and audit rows. No update or delete
-- anywhere; policy changes, hold releases and the audit purge go through the functions above.
REVOKE ALL ON policy_keys, policy_config, policy_config_current, cost_ledger, legal_holds, audit_log FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app;
--> statement-breakpoint
GRANT SELECT ON policy_keys, policy_config, policy_config_current TO app;
--> statement-breakpoint
GRANT SELECT, INSERT ON cost_ledger, legal_holds, audit_log TO app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION set_policy(text, jsonb, actor_kind, text, text),
  release_legal_hold(uuid, text, text, actor_kind),
  retention_audit_purge(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION set_policy(text, jsonb, actor_kind, text, text),
  release_legal_hold(uuid, text, text, actor_kind),
  retention_audit_purge(timestamptz) TO app;
--> statement-breakpoint
-- Policy keys and their first values (data-model.md §11.1). Each value is logged by set_policy.
INSERT INTO policy_keys (key, description, value_schema) VALUES
  ('dedupe.source_near_duplicate', 'Cosine (bge-m3) at or above which two sources are near-duplicates.', 'cosine'),
  ('collision.same_platform', 'Cosine at or above which two drafts for the same platform collide.', 'cosine'),
  ('collision.band_low', 'Cosine below which two drafts are unrelated; from here up to collision.same_platform the same-event check decides.', 'cosine'),
  ('history.channel_repeat', 'Cosine at or above which a topic repeats the channel history.', 'cosine'),
  ('history.window_days', 'Days of channel history the repeat check looks back over.', 'days'),
  ('retention.audit_months', 'Months an audit_log row is kept unless a legal hold covers it.', 'months');
--> statement-breakpoint
SELECT set_policy(key, value, 'system', 'migration 0000_cross_cutting', reason)
FROM (VALUES
  ('dedupe.source_near_duplicate', '0.88'::jsonb, 'Initial value from nuoikenh#48 (bge-m3); provisional until 30 real pairs are checked on nuoikenh#62 slice C'),
  ('collision.same_platform', '0.84'::jsonb, 'Initial value from nuoikenh#48'),
  ('collision.band_low', '0.60'::jsonb, 'Initial value from nuoikenh#48: unrelated pairs score at most 0.555'),
  ('history.channel_repeat', '0.84'::jsonb, 'Initial value from nuoikenh#48'),
  ('history.window_days', '90'::jsonb, 'Initial value from nuoikenh#62'),
  ('retention.audit_months', '24'::jsonb, 'Initial value from NFR row 11 (nuoikenh#46)')
) AS seed(key, value, reason)
ORDER BY key;
