-- nuoikenh#80 (TL design 2026-12-18): set_policy refuses a value the app would refuse, so a direct call
-- cannot store, say, retention.audit_months = 1 and stop the purge. The rules are the zod schemas in
-- packages/domain/src/policy.ts; test/integration/policy-value.test.ts runs one case table through both.
--   cosine: a JSON number from 0 to 1.
--   days: a JSON number with no fractional part, from 1 to 730 (two years; PO on nuoikenh#80).
--   months: a JSON number with no fractional part, from 1 to 120 (ten years; PO on nuoikenh#80).
--   retention.audit_months: at least 24 (NFR row 11, the purge's floor), so 24 to 120.
--   anything else, JSON null or SQL NULL: refused.
-- plpgsql rather than SQL: a SQL function is inlined, and the planner can fold the numeric cast of a
-- JSON string before the type test, raising a cast error instead of returning false.
CREATE FUNCTION policy_value_ok(p_schema text, p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v numeric;
BEGIN
  IF p_schema IS NULL OR p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM 'number' THEN
    RETURN false;
  END IF;
  v := (p_value #>> '{}')::numeric;
  IF p_schema = 'cosine' THEN
    IF v < 0 OR v > 1 THEN RETURN false; END IF;
  ELSIF p_schema = 'days' THEN
    IF v <> trunc(v) OR v < 1 OR v > 730 THEN RETURN false; END IF;
  ELSIF p_schema = 'months' THEN
    IF v <> trunc(v) OR v < 1 OR v > 120 THEN RETURN false; END IF;
  ELSE
    RETURN false;
  END IF;
  IF p_key = 'retention.audit_months' AND v < 24 THEN
    RETURN false;
  END IF;
  RETURN true;
END
$$;
--> statement-breakpoint
-- set_policy as in 0000, with the value check first. An unknown key still fails on the policy_config
-- foreign key (23503). A whole number written as 24.0 is stored as 24, because jsonb keeps the text as
-- written and the purge casts it to integer.
CREATE OR REPLACE FUNCTION set_policy(p_key text, p_value jsonb, p_actor_kind actor_kind, p_actor text, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_schema text;
  v_value jsonb := p_value;
  v_old jsonb;
  v_version integer;
BEGIN
  SELECT value_schema INTO v_schema FROM policy_keys WHERE key = p_key;
  IF FOUND THEN
    IF NOT coalesce(policy_value_ok(v_schema, p_key, p_value), false) THEN
      RAISE EXCEPTION 'set_policy: % is not a valid value for policy % (value_schema %)',
        coalesce(p_value::text, 'NULL'), p_key, v_schema
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_schema IN ('days', 'months') THEN
      v_value := to_jsonb(((p_value #>> '{}')::numeric)::integer);
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('policy:' || p_key));
  SELECT value, version INTO v_old, v_version
    FROM policy_config WHERE key = p_key ORDER BY version DESC LIMIT 1;
  v_version := coalesce(v_version, 0) + 1;
  INSERT INTO policy_config (key, version, value, changed_by_kind, changed_by, reason)
    VALUES (p_key, v_version, v_value, p_actor_kind, p_actor, p_reason);
  INSERT INTO audit_log (actor_kind, actor, action, subject_type, subject_id, details)
    VALUES (p_actor_kind, p_actor, 'policy.changed', 'policy_config', p_key,
            jsonb_build_object('version', v_version, 'old', v_old, 'new', v_value, 'reason', p_reason));
  RETURN v_version;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION policy_value_ok(text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION policy_value_ok(text, text, jsonb) TO app;
--> statement-breakpoint
-- A database whose current values break the new rules stops here, before anything else runs on it.
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(format('%s = %s', c.key, c.value), ', ' ORDER BY c.key) INTO v_bad
    FROM policy_config_current c JOIN policy_keys k USING (key)
   WHERE NOT coalesce(policy_value_ok(k.value_schema, c.key, c.value), false);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'policy values that set_policy would now refuse: %', v_bad
      USING ERRCODE = 'invalid_parameter_value', HINT = 'set each one to a valid value with set_policy, then migrate again';
  END IF;
END
$$;
