CREATE TYPE "public"."draft_kind" AS ENUM('post', 'short');--> statement-breakpoint
CREATE TYPE "public"."draft_status" AS ENUM('drafting', 'awaiting_review', 'approved', 'scheduled', 'dispatching', 'published', 'rejected', 'held', 'missed', 'manual_required', 'failed');--> statement-breakpoint
CREATE TYPE "public"."review_mode" AS ENUM('review_first', 'auto_publish');--> statement-breakpoint
CREATE TABLE "channel_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"core_content_version_id" uuid NOT NULL,
	"kind" "draft_kind" NOT NULL,
	"slot_at" timestamp with time zone NOT NULL,
	"status" "draft_status" NOT NULL,
	"hold_reason" text,
	"current_revision" integer DEFAULT 1 NOT NULL,
	"approved_revision" integer,
	CONSTRAINT "channel_drafts_channel_id_unique" UNIQUE("channel_id","id"),
	CONSTRAINT "channel_drafts_channel_kind_slot_unique" UNIQUE("channel_id","kind","slot_at"),
	CONSTRAINT "channel_drafts_current_revision_positive" CHECK (current_revision > 0),
	CONSTRAINT "channel_drafts_approved_revision_range" CHECK (approved_revision IS NULL OR approved_revision BETWEEN 1 AND current_revision),
	CONSTRAINT "channel_drafts_hold_reason_not_blank" CHECK (hold_reason IS NULL OR hold_reason ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "channel_mode_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"from_mode" "review_mode" NOT NULL,
	"to_mode" "review_mode" NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" uuid,
	"reason" text NOT NULL,
	"warning_id" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_mode_changes_actor_kind_known" CHECK (actor_kind IN ('owner', 'system')),
	CONSTRAINT "channel_mode_changes_owner_has_actor_id" CHECK ((actor_kind = 'owner') = (actor_id IS NOT NULL)),
	CONSTRAINT "channel_mode_changes_reason_not_blank" CHECK (reason ~ '\S'),
	CONSTRAINT "channel_mode_changes_mode_changes" CHECK (from_mode <> to_mode)
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"niche_id" uuid NOT NULL,
	"platform" "platform" NOT NULL,
	"external_account_id" text NOT NULL,
	"display_name" text NOT NULL,
	"language" text NOT NULL,
	"timezone" text NOT NULL,
	"review_mode" "review_mode" DEFAULT 'review_first' NOT NULL,
	"posting_plan" jsonb DEFAULT '{"posts_per_day":1,"shorts_per_week":3}'::jsonb NOT NULL,
	"token_ref" text,
	"status" text NOT NULL,
	"nurtured_from" date,
	"brand_id" uuid,
	CONSTRAINT "channels_platform_account_unique" UNIQUE("platform","external_account_id"),
	CONSTRAINT "channels_external_account_id_not_blank" CHECK (external_account_id ~ '\S'),
	CONSTRAINT "channels_display_name_not_blank" CHECK (display_name ~ '\S'),
	CONSTRAINT "channels_language_tag" CHECK (language ~ '^[a-z]{2}(-[A-Z]{2})?$'),
	CONSTRAINT "channels_timezone_not_blank" CHECK (timezone ~ '\S'),
	CONSTRAINT "channels_posting_plan_range" CHECK (jsonb_typeof(posting_plan) = 'object' AND CASE WHEN jsonb_typeof(posting_plan->'posts_per_day') = 'number' THEN (posting_plan->'posts_per_day')::numeric IN (0, 1, 2, 3) ELSE false END AND CASE WHEN jsonb_typeof(posting_plan->'shorts_per_week') = 'number' THEN (posting_plan->'shorts_per_week')::numeric IN (0, 1, 2, 3, 4, 5, 6, 7) ELSE false END),
	CONSTRAINT "channels_token_ref_not_blank" CHECK (token_ref IS NULL OR token_ref ~ '\S'),
	CONSTRAINT "channels_status_known" CHECK (status IN ('setup', 'active', 'paused', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "core_content_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"core_content_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"brief" jsonb NOT NULL,
	"policy_version" text NOT NULL,
	CONSTRAINT "core_content_versions_core_version_unique" UNIQUE("core_content_id","version"),
	CONSTRAINT "core_content_versions_version_positive" CHECK (version > 0),
	CONSTRAINT "core_content_versions_brief_object" CHECK (jsonb_typeof(brief) = 'object'),
	CONSTRAINT "core_content_versions_policy_version_not_blank" CHECK (policy_version ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "core_contents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"niche_id" uuid NOT NULL,
	"language" text NOT NULL,
	"topic_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_contents_niche_language_topic_unique" UNIQUE("niche_id","language","topic_id"),
	CONSTRAINT "core_contents_language_tag" CHECK (language ~ '^[a-z]{2}(-[A-Z]{2})?$')
);
--> statement-breakpoint
CREATE TABLE "draft_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"body" jsonb NOT NULL,
	"body_sha256" "bytea" NOT NULL,
	"media_item_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"voice_profile_id" uuid,
	"created_by" text NOT NULL,
	CONSTRAINT "draft_revisions_draft_revision_unique" UNIQUE("draft_id","revision"),
	CONSTRAINT "draft_revisions_revision_positive" CHECK (revision > 0),
	CONSTRAINT "draft_revisions_body_sha256_length" CHECK (octet_length(body_sha256) = 32),
	CONSTRAINT "draft_revisions_media_item_ids_no_null" CHECK (array_position(media_item_ids, NULL) IS NULL),
	CONSTRAINT "draft_revisions_created_by_not_blank" CHECK (created_by ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "niches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	CONSTRAINT "niches_name_not_blank" CHECK (name ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "platform_warnings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"platform_message" text NOT NULL,
	"external_ref" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_warnings_channel_id_unique" UNIQUE("channel_id","id"),
	CONSTRAINT "platform_warnings_source_known" CHECK (source IN ('owner_entry', 'adapter_error')),
	CONSTRAINT "platform_warnings_recorded_by_matches_source" CHECK ((source = 'owner_entry') = (recorded_by IS NOT NULL)),
	CONSTRAINT "platform_warnings_platform_message_not_blank" CHECK (platform_message ~ '\S'),
	CONSTRAINT "platform_warnings_external_ref_not_blank" CHECK (external_ref IS NULL OR external_ref ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"decision" text NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_decisions_decision_known" CHECK (decision IN ('approve', 'reject', 'edit'))
);
--> statement-breakpoint
ALTER TABLE "channel_drafts" ADD CONSTRAINT "channel_drafts_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_drafts" ADD CONSTRAINT "channel_drafts_core_content_version_id_core_content_versions_id_fk" FOREIGN KEY ("core_content_version_id") REFERENCES "public"."core_content_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mode_changes" ADD CONSTRAINT "channel_mode_changes_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_mode_changes" ADD CONSTRAINT "channel_mode_changes_warning_same_channel_fk" FOREIGN KEY ("channel_id","warning_id") REFERENCES "public"."platform_warnings"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_niche_id_niches_id_fk" FOREIGN KEY ("niche_id") REFERENCES "public"."niches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_content_versions" ADD CONSTRAINT "core_content_versions_core_content_id_core_contents_id_fk" FOREIGN KEY ("core_content_id") REFERENCES "public"."core_contents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_contents" ADD CONSTRAINT "core_contents_niche_id_niches_id_fk" FOREIGN KEY ("niche_id") REFERENCES "public"."niches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_revisions" ADD CONSTRAINT "draft_revisions_draft_same_channel_fk" FOREIGN KEY ("channel_id","draft_id") REFERENCES "public"."channel_drafts"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_warnings" ADD CONSTRAINT "platform_warnings_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_draft_same_channel_fk" FOREIGN KEY ("channel_id","draft_id") REFERENCES "public"."channel_drafts"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_revision_fk" FOREIGN KEY ("draft_id","revision") REFERENCES "public"."draft_revisions"("draft_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_drafts_core_content_version_idx" ON "channel_drafts" USING btree ("core_content_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "niches_name_lower_unique" ON "niches" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line (nuoikenh#74, data-model.md §10.1, §10.2): drizzle-kit generated the
-- types and tables above from src/schema.ts and does not track what follows. See migrations/README.md.
-- ---------------------------------------------------------------------------------------------

-- `app` reads and inserts. History (warnings, mode changes, revisions, decisions) is append-only.
-- The only updates are the columns a channel's settings and a draft's status change through
-- (#61, #63); test/integration/privileges.test.ts lists them, so a new one needs a review.
-- `channels.review_mode` is neither inserted nor updated by `app` (D28, ADR-017): a channel starts in
-- `review_first` (the default), and the switch goes only through `set_review_mode()` (#63, design §5),
-- which writes the `channel_mode_changes` row in the same transaction.
REVOKE ALL ON niches, channels, platform_warnings, channel_mode_changes, core_contents, core_content_versions,
  channel_drafts, draft_revisions, review_decisions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON niches, platform_warnings, channel_mode_changes, core_contents,
  core_content_versions, channel_drafts, draft_revisions, review_decisions TO app;
--> statement-breakpoint
GRANT SELECT ON channels TO app;
--> statement-breakpoint
GRANT INSERT (id, niche_id, platform, external_account_id, display_name, language, timezone, posting_plan, token_ref,
  status, nurtured_from, brand_id) ON channels TO app;
--> statement-breakpoint
GRANT UPDATE (niche_id, display_name, language, timezone, posting_plan, token_ref, status, nurtured_from)
  ON channels TO app;
--> statement-breakpoint
GRANT UPDATE (status, hold_reason, current_revision, approved_revision) ON channel_drafts TO app;
--> statement-breakpoint

-- D29: a niche is never deleted, by any role. `app` has no DELETE grant; this also stops the owner.
CREATE FUNCTION niches_never_deleted() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'niches are never deleted (D29)'
    USING ERRCODE = 'insufficient_privilege',
          HINT = 'A niche with no channel stays listed with its reports (nuoikenh#61).';
END
$$;
--> statement-breakpoint
CREATE TRIGGER niches_never_deleted BEFORE DELETE OR TRUNCATE ON niches
  FOR EACH STATEMENT EXECUTE FUNCTION niches_never_deleted();
--> statement-breakpoint

-- §10.2 same-platform collision. A new revision may not carry the body of the current revision of a
-- non-rejected draft of another channel on the same platform, for the same core content version.
-- The advisory lock serialises inserts per (platform, core content version): the second of two
-- concurrent inserts waits, then reads the first one's committed row, because each statement of a
-- plpgsql function takes a new snapshot under READ COMMITTED (the app's isolation level).
CREATE FUNCTION draft_revisions_same_platform_collision() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_platform platform;
  v_core uuid;
  v_other uuid;
BEGIN
  SELECT c.platform, d.core_content_version_id INTO v_platform, v_core
    FROM channel_drafts d JOIN channels c ON c.id = d.channel_id
   WHERE d.id = NEW.draft_id AND d.channel_id = NEW.channel_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- the composite foreign key rejects the row
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_platform::text || v_core::text));

  SELECT d.id INTO v_other
    FROM channel_drafts d
    JOIN channels c ON c.id = d.channel_id
    JOIN draft_revisions r ON r.draft_id = d.id AND r.revision = d.current_revision
   WHERE d.core_content_version_id = v_core
     AND c.platform = v_platform
     AND d.channel_id <> NEW.channel_id
     AND d.status <> 'rejected'
     AND r.body_sha256 = NEW.body_sha256
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'same body as draft % of another % channel for this core content version', v_other, v_platform
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'draft_revisions_same_platform_collision',
            HINT = 'Each channel on one platform needs its own text (data-model §10.2).';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER draft_revisions_same_platform_collision BEFORE INSERT ON draft_revisions
  FOR EACH ROW EXECUTE FUNCTION draft_revisions_same_platform_collision();
