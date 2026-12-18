CREATE TABLE "consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_ref" text NOT NULL,
	"scope" text[] NOT NULL,
	"evidence_ref" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "consents_person_ref_not_blank" CHECK (person_ref ~ '\S'),
	CONSTRAINT "consents_evidence_ref_not_blank" CHECK (evidence_ref ~ '\S'),
	CONSTRAINT "consents_scope_not_empty" CHECK (cardinality(scope) > 0),
	CONSTRAINT "consents_scope_entries" CHECK (array_position(scope, NULL) IS NULL AND array_position(scope, '') IS NULL),
	CONSTRAINT "consents_valid_after_effective" CHECK (valid_until IS NULL OR valid_until > effective_from)
);
--> statement-breakpoint
CREATE TABLE "rights_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"classification" "rights_class" NOT NULL,
	"verdict" "rights_verdict" NOT NULL,
	"evidence_ref" text,
	"permitted_uses" text[] DEFAULT '{}'::text[] NOT NULL,
	"permitted_platforms" "platform"[] DEFAULT '{}'::platform[] NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone,
	"no_expiry_reason" "no_expiry_reason",
	"reviewer_id" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"supersedes_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "rights_decisions_subject_id_unique" UNIQUE("subject_kind","subject_id","id"),
	CONSTRAINT "rights_decisions_supersedes_once" UNIQUE("supersedes_id"),
	CONSTRAINT "rights_decisions_subject_kind_known" CHECK (subject_kind IN ('source', 'asset')),
	CONSTRAINT "rights_decisions_eligible_needs_evidence" CHECK (verdict = 'ineligible' OR evidence_ref IS NOT NULL),
	CONSTRAINT "rights_decisions_evidence_ref_not_blank" CHECK (evidence_ref IS NULL OR evidence_ref ~ '\S'),
	CONSTRAINT "rights_decisions_expiry_or_reason" CHECK ((valid_until IS NULL) = (no_expiry_reason IS NOT NULL)),
	CONSTRAINT "rights_decisions_valid_after_effective" CHECK (valid_until IS NULL OR valid_until > effective_from),
	CONSTRAINT "rights_decisions_fact_only_on_sources" CHECK (classification <> 'FACT' OR subject_kind = 'source'),
	CONSTRAINT "rights_decisions_permitted_uses_entries" CHECK (array_position(permitted_uses, NULL) IS NULL AND array_position(permitted_uses, '') IS NULL),
	CONSTRAINT "rights_decisions_permitted_platforms_no_null" CHECK (array_position(permitted_platforms, NULL) IS NULL),
	CONSTRAINT "rights_decisions_not_self_superseding" CHECK (supersedes_id IS DISTINCT FROM id)
);
--> statement-breakpoint
ALTER TABLE "rights_decisions" ADD CONSTRAINT "rights_decisions_supersedes_same_subject_fk" FOREIGN KEY ("subject_kind","subject_id","supersedes_id") REFERENCES "public"."rights_decisions"("subject_kind","subject_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rights_decisions_one_root" ON "rights_decisions" USING btree ("subject_kind","subject_id") WHERE supersedes_id IS NULL;--> statement-breakpoint
CREATE INDEX "rights_decisions_subject_effective_idx" ON "rights_decisions" USING btree ("subject_kind","subject_id","effective_from" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rights_decisions_valid_until_idx" ON "rights_decisions" USING btree ("valid_until") WHERE valid_until IS NOT NULL;--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line (nuoikenh#81, data-model.md §3, §4, mapped to §10): drizzle-kit
-- generated the tables above from src/schema.ts and does not track what follows. See migrations/README.md.
-- ---------------------------------------------------------------------------------------------

-- A rights decision is about a source or an asset that exists. Sources and assets are never deleted
-- (no delete grant), so a check at insert is enough. Runs as the caller: `app` can read both.
CREATE FUNCTION rights_decisions_subject_exists() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF (NEW.subject_kind = 'source' AND NOT EXISTS (SELECT FROM sources WHERE id = NEW.subject_id))
     OR (NEW.subject_kind = 'asset' AND NOT EXISTS (SELECT FROM assets WHERE id = NEW.subject_id)) THEN
    RAISE EXCEPTION 'rights decision subject % % does not exist', NEW.subject_kind, NEW.subject_id
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'rights_decisions_subject_exists';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER rights_decisions_subject_exists BEFORE INSERT ON rights_decisions
  FOR EACH ROW EXECUTE FUNCTION rights_decisions_subject_exists();
--> statement-breakpoint

-- Revokes a consent once, now, and logs who and why. The only change `app` can make to a consent.
CREATE FUNCTION revoke_consent(p_id uuid, p_actor text, p_reason text, p_actor_kind actor_kind DEFAULT 'owner')
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_revoked timestamptz;
BEGIN
  IF coalesce(p_actor, '') !~ '\S' OR coalesce(p_reason, '') !~ '\S' THEN
    RAISE EXCEPTION 'revoke_consent: actor and reason are required' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE consents SET revoked_at = now()
    WHERE id = p_id AND revoked_at IS NULL
    RETURNING revoked_at INTO v_revoked;
  IF v_revoked IS NULL THEN
    IF EXISTS (SELECT FROM consents WHERE id = p_id) THEN
      RAISE EXCEPTION 'consent % is already revoked', p_id USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RAISE EXCEPTION 'consent % does not exist', p_id USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO audit_log (actor_kind, actor, action, subject_type, subject_id, details)
    VALUES (p_actor_kind, p_actor, 'consent.revoked', 'consent', p_id::text, jsonb_build_object('reason', p_reason));
  RETURN v_revoked;
END
$$;
--> statement-breakpoint

-- data-model §4, without brand, atoms or review level. One row per distinct subject: its verdict,
-- the instant it stops being usable (`limit_at`, null = no expiry) and every reason it is not
-- usable now. The proposed use is eligible only if every row is, until the earliest `limit_at`.
-- For a source or asset, the decision that counts is found by walking its chain back from the newest
-- decision to the first with effective_from <= p_at (TL on #81), so a revocation recorded later is never
-- outranked by an older decision with a later effective time. Ineligible when: not found; provenance gaps; no decision;
-- verdict ineligible; class UNKNOWN or THIRD_PARTY (approval never clears it, BA on #22); platform
-- or use not permitted; p_at >= valid_until; validity unresolved. Assets are judged on their own
-- decisions only, so a FACT decision on a source never clears an asset. A consent is ineligible when
-- not found, not yet effective, revoked by p_at, expired, or when the use is outside its scope.
CREATE FUNCTION eligibility(p_source_ids uuid[], p_asset_ids uuid[], p_consent_ids uuid[],
                            p_platform platform, p_use text, p_at timestamptz)
RETURNS TABLE (subject_kind text, subject_id uuid, verdict rights_verdict, limit_at timestamptz, reasons text[])
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
BEGIN
  IF p_platform IS NULL OR p_at IS NULL OR coalesce(p_use, '') !~ '\S' THEN
    RAISE EXCEPTION 'eligibility: platform, use and at are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF coalesce(cardinality(p_source_ids), 0) + coalesce(cardinality(p_asset_ids), 0) + coalesce(cardinality(p_consent_ids), 0) = 0 THEN
    RAISE EXCEPTION 'eligibility: nothing to check' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF array_position(p_source_ids, NULL) IS NOT NULL OR array_position(p_asset_ids, NULL) IS NOT NULL
     OR array_position(p_consent_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'eligibility: an id is null' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  WITH RECURSIVE subjects AS (
    SELECT DISTINCT 'source'::text AS kind, x.id FROM unnest(p_source_ids) AS x(id)
    UNION SELECT DISTINCT 'asset'::text, x.id FROM unnest(p_asset_ids) AS x(id)
  ),
  -- Each subject's history is one chain (rights_decisions_one_root, _supersedes_once). Walk back from
  -- the newest decision, the one nothing supersedes, along supersedes_id.
  chain AS (
    SELECT rd.id, rd.supersedes_id, rd.subject_kind, rd.subject_id, rd.effective_from, 1 AS depth
      FROM rights_decisions rd
      JOIN subjects s ON rd.subject_kind = s.kind AND rd.subject_id = s.id
     WHERE NOT EXISTS (SELECT FROM rights_decisions nx WHERE nx.supersedes_id = rd.id)
    UNION ALL
    SELECT p.id, p.supersedes_id, p.subject_kind, p.subject_id, p.effective_from, c.depth + 1
      FROM chain c JOIN rights_decisions p ON p.id = c.supersedes_id
  ),
  -- The decision that counts: the newest-recorded one already in effect at p_at.
  picked AS (
    SELECT DISTINCT ON (c.subject_kind, c.subject_id) c.subject_kind, c.subject_id, c.id
      FROM chain c
     WHERE c.effective_from <= p_at
     ORDER BY c.subject_kind, c.subject_id, c.depth
  )
  SELECT s.kind, s.id,
         (CASE WHEN cardinality(r.reasons) = 0 THEN 'eligible' ELSE 'ineligible' END)::rights_verdict,
         d.valid_until,
         r.reasons
    FROM subjects s
    LEFT JOIN sources src ON s.kind = 'source' AND src.id = s.id
    LEFT JOIN assets ast ON s.kind = 'asset' AND ast.id = s.id
    LEFT JOIN picked pk ON pk.subject_kind = s.kind AND pk.subject_id = s.id
    LEFT JOIN rights_decisions d ON d.id = pk.id
    CROSS JOIN LATERAL (
      SELECT array_remove(ARRAY[
        CASE WHEN src.id IS NULL AND ast.id IS NULL THEN 'not_found' END,
        CASE WHEN cardinality(coalesce(src.provenance_gaps, ast.provenance_gaps, '{}')) > 0 THEN 'provenance_gaps' END,
        CASE WHEN d.id IS NULL THEN 'no_decision' END,
        CASE WHEN d.verdict = 'ineligible' THEN 'verdict_ineligible' END,
        CASE WHEN d.classification = 'UNKNOWN' THEN 'class_unknown' END,
        CASE WHEN d.classification = 'THIRD_PARTY' THEN 'class_third_party' END,
        CASE WHEN d.id IS NOT NULL AND NOT (p_platform = ANY (d.permitted_platforms)) THEN 'platform_not_permitted' END,
        CASE WHEN d.id IS NOT NULL AND NOT (p_use = ANY (d.permitted_uses)) THEN 'use_not_permitted' END,
        CASE WHEN p_at >= d.valid_until THEN 'expired' END,
        CASE WHEN d.no_expiry_reason = 'unresolved' THEN 'validity_unresolved' END
      ], NULL) AS reasons
    ) r
  UNION ALL
  SELECT 'consent', x.id,
         (CASE WHEN cardinality(r.reasons) = 0 THEN 'eligible' ELSE 'ineligible' END)::rights_verdict,
         least(c.valid_until, c.revoked_at),
         r.reasons
    FROM (SELECT DISTINCT y.id FROM unnest(p_consent_ids) AS y(id)) x
    LEFT JOIN consents c ON c.id = x.id
    CROSS JOIN LATERAL (
      SELECT array_remove(ARRAY[
        CASE WHEN c.id IS NULL THEN 'not_found' END,
        CASE WHEN c.effective_from > p_at THEN 'consent_not_yet_effective' END,
        CASE WHEN c.revoked_at <= p_at THEN 'consent_revoked' END,
        CASE WHEN p_at >= c.valid_until THEN 'consent_expired' END,
        CASE WHEN c.id IS NOT NULL AND NOT (p_use = ANY (c.scope)) THEN 'consent_scope' END
      ], NULL) AS reasons
    ) r
  ORDER BY 1, 2;
END
$$;
--> statement-breakpoint

-- `app` reads and inserts; no update or delete (the privileges test pins this).
REVOKE ALL ON rights_decisions, consents FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON rights_decisions, consents TO app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION eligibility(uuid[], uuid[], uuid[], platform, text, timestamptz),
  revoke_consent(uuid, text, text, actor_kind) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION eligibility(uuid[], uuid[], uuid[], platform, text, timestamptz),
  revoke_consent(uuid, text, text, actor_kind) TO app;
