CREATE TYPE "public"."attempt_outcome" AS ENUM('pending', 'succeeded', 'failed', 'uncertain');--> statement-breakpoint
CREATE TYPE "public"."no_expiry_reason" AS ENUM('reviewed_open_ended', 'unresolved');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('facebook', 'threads', 'youtube');--> statement-breakpoint
CREATE TYPE "public"."pub_event_kind" AS ENUM('confirmed', 'deletion_confirmed', 'observed_forbidden', 'observed_timeout', 'reconciled', 'rights_hold');--> statement-breakpoint
CREATE TYPE "public"."rights_class" AS ENUM('OWNED', 'LICENSED', 'FACT', 'THIRD_PARTY', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "public"."rights_verdict" AS ENUM('eligible', 'ineligible');--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" "bytea" NOT NULL,
	"originator" text,
	"c2pa_present" boolean,
	"provenance_gaps" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "assets_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "assets_kind_known" CHECK (kind IN ('image', 'video', 'audio', 'font', 'logo', 'template', 'character', 'set', 'prop')),
	CONSTRAINT "assets_storage_key_not_blank" CHECK (storage_key ~ '\S'),
	CONSTRAINT "assets_sha256_length" CHECK (octet_length(sha256) = 32),
	CONSTRAINT "assets_originator_not_blank" CHECK (originator IS NULL OR originator ~ '\S'),
	CONSTRAINT "assets_provenance_gaps_entries" CHECK (array_position(provenance_gaps, NULL) IS NULL AND array_position(provenance_gaps, '') IS NULL)
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text,
	"url_sha256" "bytea",
	"content_sha256" "bytea",
	"originator" text,
	"fetched_at" timestamp with time zone,
	"provenance_gaps" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "sources_url_sha256_unique" UNIQUE("url_sha256"),
	CONSTRAINT "sources_url_not_blank" CHECK (url IS NULL OR url ~ '\S'),
	CONSTRAINT "sources_url_sha256_matches_url" CHECK (url_sha256 IS NOT DISTINCT FROM sha256(convert_to(url, 'UTF8'))),
	CONSTRAINT "sources_content_sha256_length" CHECK (octet_length(content_sha256) = 32),
	CONSTRAINT "sources_originator_not_blank" CHECK (originator IS NULL OR originator ~ '\S'),
	CONSTRAINT "sources_provenance_gaps_entries" CHECK (array_position(provenance_gaps, NULL) IS NULL AND array_position(provenance_gaps, '') IS NULL)
);
--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line (nuoikenh#73, data-model.md §1, §10): drizzle-kit generated the
-- types and tables above from src/schema.ts and does not track what follows. See migrations/README.md.
-- ---------------------------------------------------------------------------------------------

-- The library is shared by every channel: `app` reads it and registers new rows. No update or
-- delete: a correction is a new row (or, from slice B, a new rights decision). The `app` role
-- itself comes from 0000_cross_cutting; app_rw (0001) gets these rights through membership.
REVOKE ALL ON sources, assets FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON sources, assets TO app;
