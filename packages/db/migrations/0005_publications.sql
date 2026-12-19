CREATE TABLE "publication_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"kind" "pub_event_kind" NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"actor" text NOT NULL,
	"reason" text,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publication_events_actor_not_blank" CHECK (actor ~ '\S'),
	CONSTRAINT "publication_events_reason_not_blank" CHECK (reason IS NULL OR reason ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "publications_channel_id_unique" UNIQUE("channel_id","id"),
	CONSTRAINT "publications_channel_external_id_unique" UNIQUE("channel_id","external_id"),
	CONSTRAINT "publications_attempt_unique" UNIQUE("attempt_id"),
	CONSTRAINT "publications_external_id_not_blank" CHECK (external_id ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "publish_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"body_sha256" "bytea" NOT NULL,
	"idempotency_key" text GENERATED ALWAYS AS (draft_id::text || ':' || revision::text || ':' || encode(body_sha256, 'hex')) STORED NOT NULL,
	"attempt_no" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" "attempt_outcome" DEFAULT 'pending' NOT NULL,
	"external_id" text,
	"error" jsonb,
	"finished_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"eligibility_snapshot" jsonb NOT NULL,
	CONSTRAINT "publish_attempts_channel_id_unique" UNIQUE("channel_id","id"),
	CONSTRAINT "publish_attempts_draft_revision_attempt_unique" UNIQUE("draft_id","revision","attempt_no"),
	CONSTRAINT "publish_attempts_id_draft_external_unique" UNIQUE("id","draft_id","external_id"),
	CONSTRAINT "publish_attempts_attempt_no_positive" CHECK (attempt_no >= 1),
	CONSTRAINT "publish_attempts_body_sha256_length" CHECK (octet_length(body_sha256) = 32),
	CONSTRAINT "publish_attempts_succeeded_has_external_id" CHECK (outcome <> 'succeeded' OR external_id IS NOT NULL),
	CONSTRAINT "publish_attempts_external_id_only_when_succeeded" CHECK (external_id IS NULL OR outcome = 'succeeded'),
	CONSTRAINT "publish_attempts_external_id_not_blank" CHECK (external_id IS NULL OR external_id ~ '\S'),
	CONSTRAINT "publish_attempts_finished_when_final" CHECK ((outcome IN ('succeeded', 'failed')) = (finished_at IS NOT NULL)),
	CONSTRAINT "publish_attempts_escalated_not_pending" CHECK (escalated_at IS NULL OR outcome <> 'pending'),
	CONSTRAINT "publish_attempts_eligibility_snapshot_object" CHECK (jsonb_typeof(eligibility_snapshot) = 'object')
);
--> statement-breakpoint
-- Moved above the foreign keys: publish_attempts_revision_body_fk needs it.
ALTER TABLE "draft_revisions" ADD CONSTRAINT "draft_revisions_draft_revision_body_unique" UNIQUE("draft_id","revision","body_sha256");--> statement-breakpoint
ALTER TABLE "publication_events" ADD CONSTRAINT "publication_events_publication_same_channel_fk" FOREIGN KEY ("channel_id","publication_id") REFERENCES "public"."publications"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_draft_same_channel_fk" FOREIGN KEY ("channel_id","draft_id") REFERENCES "public"."channel_drafts"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_attempt_same_channel_fk" FOREIGN KEY ("channel_id","attempt_id") REFERENCES "public"."publish_attempts"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_attempt_succeeded_fk" FOREIGN KEY ("attempt_id","draft_id","external_id") REFERENCES "public"."publish_attempts"("id","draft_id","external_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_attempts" ADD CONSTRAINT "publish_attempts_draft_same_channel_fk" FOREIGN KEY ("channel_id","draft_id") REFERENCES "public"."channel_drafts"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_attempts" ADD CONSTRAINT "publish_attempts_revision_body_fk" FOREIGN KEY ("draft_id","revision","body_sha256") REFERENCES "public"."draft_revisions"("draft_id","revision","body_sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "publication_events_one_deletion" ON "publication_events" USING btree ("publication_id") WHERE kind = 'deletion_confirmed';--> statement-breakpoint
CREATE INDEX "publication_events_publication_idx" ON "publication_events" USING btree ("publication_id","observed_at");--> statement-breakpoint
CREATE INDEX "publications_channel_published_idx" ON "publications" USING btree ("channel_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "publish_attempts_idempotency_key_live" ON "publish_attempts" USING btree ("idempotency_key") WHERE outcome <> 'failed';--> statement-breakpoint
CREATE INDEX "publish_attempts_open_idx" ON "publish_attempts" USING btree ("outcome") WHERE outcome IN ('pending', 'uncertain');--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line (nuoikenh#82, data-model.md §3, §5, §10.1): drizzle-kit generated the
-- tables above from src/schema.ts and does not track what follows. See migrations/README.md.
-- ---------------------------------------------------------------------------------------------

-- §5 state machine (TL on #82): pending → succeeded | failed | uncertain; uncertain → succeeded | failed.
-- succeeded and failed are final: the row no longer changes. escalated_at is set at most once. The
-- identity of an attempt (channel, draft, revision, body, number, start, snapshot) never changes.
CREATE FUNCTION publish_attempts_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.channel_id, NEW.draft_id, NEW.revision, NEW.body_sha256, NEW.attempt_no, NEW.started_at, NEW.eligibility_snapshot)
     IS DISTINCT FROM
     (OLD.channel_id, OLD.draft_id, OLD.revision, OLD.body_sha256, OLD.attempt_no, OLD.started_at, OLD.eligibility_snapshot) THEN
    RAISE EXCEPTION 'publish attempt %: only its outcome columns may change', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publish_attempts_outcome_transition';
  END IF;
  IF OLD.outcome IN ('succeeded', 'failed') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'publish attempt % is %, which is final', OLD.id, OLD.outcome
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publish_attempts_outcome_transition';
  END IF;
  IF NEW.outcome IS DISTINCT FROM OLD.outcome AND NOT (
       (OLD.outcome = 'pending' AND NEW.outcome IN ('succeeded', 'failed', 'uncertain'))
    OR (OLD.outcome = 'uncertain' AND NEW.outcome IN ('succeeded', 'failed'))) THEN
    RAISE EXCEPTION 'publish attempt %: % → % is not allowed', OLD.id, OLD.outcome, NEW.outcome
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publish_attempts_outcome_transition';
  END IF;
  IF OLD.escalated_at IS NOT NULL AND NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'publish attempt % was already escalated', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publish_attempts_outcome_transition';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER publish_attempts_transition BEFORE UPDATE ON publish_attempts
  FOR EACH ROW EXECUTE FUNCTION publish_attempts_transition();
--> statement-breakpoint
-- §5 deletion: deleted_at is set once, and only after the publication's deletion_confirmed event, so
-- a 403 or a timeout (an observation) can never set it. Nothing else on a publication changes.
CREATE FUNCTION publications_deleted_once()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.channel_id, NEW.draft_id, NEW.attempt_id, NEW.external_id, NEW.published_at)
     IS DISTINCT FROM (OLD.id, OLD.channel_id, OLD.draft_id, OLD.attempt_id, OLD.external_id, OLD.published_at) THEN
    RAISE EXCEPTION 'publication %: only deleted_at may change', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publications_deleted_once';
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION 'publication % was already deleted at %', OLD.id, OLD.deleted_at
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publications_deleted_once';
  END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL AND NOT EXISTS (
       SELECT FROM publication_events WHERE publication_id = OLD.id AND kind = 'deletion_confirmed') THEN
    RAISE EXCEPTION 'publication %: deleted_at needs a deletion_confirmed event first', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'publications_deleted_once';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER publications_deleted_once BEFORE UPDATE ON publications
  FOR EACH ROW EXECUTE FUNCTION publications_deleted_once();
--> statement-breakpoint
-- `app` reads all three. It inserts an attempt without the outcome columns, so an attempt always starts
-- pending, and then updates only those columns (the trigger above checks the move). Publications and
-- events are insert-only, apart from deleted_at. No delete or truncate (privileges test).
REVOKE ALL ON publish_attempts, publications, publication_events FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON publish_attempts, publications, publication_events TO app;
--> statement-breakpoint
GRANT INSERT (id, channel_id, draft_id, revision, body_sha256, attempt_no, started_at, eligibility_snapshot)
  ON publish_attempts TO app;
--> statement-breakpoint
GRANT UPDATE (outcome, external_id, error, finished_at, escalated_at) ON publish_attempts TO app;
--> statement-breakpoint
GRANT INSERT ON publications, publication_events TO app;
--> statement-breakpoint
GRANT UPDATE (deleted_at) ON publications TO app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION publish_attempts_transition(), publications_deleted_once() FROM PUBLIC;
