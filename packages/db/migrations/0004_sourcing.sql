-- hand-written (nuoikenh#93): pgvector, for the vector(1024) columns below (bge-m3, #48). drizzle-kit does
-- not create extensions, so this one line sits above the generated part. The Postgres image ships it.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "coverage_gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"niche_id" uuid NOT NULL,
	"language" text NOT NULL,
	"day" date NOT NULL,
	"channel_id" uuid,
	"reason" text NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coverage_gaps_language_supported" CHECK (language IN ('en')),
	CONSTRAINT "coverage_gaps_reason_known" CHECK (reason IN ('no_candidates', 'all_stale', 'all_wrong_language', 'all_unverifiable', 'no_fresh_topic')),
	CONSTRAINT "coverage_gaps_counts_object" CHECK (jsonb_typeof(counts) = 'object')
);
--> statement-breakpoint
CREATE TABLE "source_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"registry_id" uuid NOT NULL,
	"url" text NOT NULL,
	"url_sha256" "bytea" NOT NULL,
	"content_sha256" "bytea",
	"title" text,
	"published_at" timestamp with time zone,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"detected_language" text,
	"lang_confidence" real,
	"text_ref" text,
	"embedding" vector(1024),
	"status" text NOT NULL,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_candidates_url_sha256_unique" UNIQUE("url_sha256"),
	CONSTRAINT "source_candidates_url_not_blank" CHECK (url ~ '\S'),
	CONSTRAINT "source_candidates_url_sha256_matches_url" CHECK (url_sha256 = sha256(convert_to(url, 'UTF8'))),
	CONSTRAINT "source_candidates_content_sha256_length" CHECK (octet_length(content_sha256) = 32),
	CONSTRAINT "source_candidates_title_not_blank" CHECK (title IS NULL OR title ~ '\S'),
	CONSTRAINT "source_candidates_detected_language_tag" CHECK (detected_language IS NULL OR detected_language ~ '^[a-z]{2}(-[A-Z]{2})?$'),
	CONSTRAINT "source_candidates_lang_confidence_range" CHECK (lang_confidence IS NULL OR (lang_confidence >= 0 AND lang_confidence <= 1)),
	CONSTRAINT "source_candidates_text_ref_not_blank" CHECK (text_ref IS NULL OR text_ref ~ '\S'),
	CONSTRAINT "source_candidates_status_known" CHECK (status IN ('eligible', 'rejected')),
	CONSTRAINT "source_candidates_reject_reason_known" CHECK (reject_reason IS NULL OR reject_reason IN ('wrong_language', 'stale', 'fetch_failed', 'unverifiable', 'off_niche', 'duplicate')),
	CONSTRAINT "source_candidates_reason_iff_rejected" CHECK ((status = 'rejected') = (reject_reason IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "source_registry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"niche_id" uuid NOT NULL,
	"language" text NOT NULL,
	"kind" text NOT NULL,
	"locator" text NOT NULL,
	"source_type" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"added_by" text NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_registry_niche_language_kind_locator_unique" UNIQUE("niche_id","language","kind","locator"),
	CONSTRAINT "source_registry_language_supported" CHECK (language IN ('en')),
	CONSTRAINT "source_registry_kind_known" CHECK (kind IN ('rss', 'sitemap', 'serp_query', 'site')),
	CONSTRAINT "source_registry_source_type_known" CHECK (source_type IN ('news', 'reference', 'data', 'other')),
	CONSTRAINT "source_registry_locator_not_blank" CHECK (locator ~ '\S'),
	CONSTRAINT "source_registry_added_by_not_blank" CHECK (added_by ~ '\S'),
	CONSTRAINT "source_registry_last_error_not_blank" CHECK (last_error IS NULL OR last_error ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"niche_id" uuid NOT NULL,
	"language" text NOT NULL,
	"topic_date" date NOT NULL,
	"title" text NOT NULL,
	"candidate_ids" uuid[] NOT NULL,
	"centroid" vector(1024),
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "topics_niche_language_date_title_unique" UNIQUE("niche_id","language","topic_date","title"),
	CONSTRAINT "topics_language_supported" CHECK (language IN ('en')),
	CONSTRAINT "topics_title_not_blank" CHECK (title ~ '\S'),
	CONSTRAINT "topics_candidate_ids_present" CHECK (cardinality(candidate_ids) > 0 AND array_position(candidate_ids, NULL) IS NULL),
	CONSTRAINT "topics_status_known" CHECK (status IN ('selected', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "coverage_gaps" ADD CONSTRAINT "coverage_gaps_niche_id_niches_id_fk" FOREIGN KEY ("niche_id") REFERENCES "public"."niches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coverage_gaps" ADD CONSTRAINT "coverage_gaps_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_candidates" ADD CONSTRAINT "source_candidates_registry_id_source_registry_id_fk" FOREIGN KEY ("registry_id") REFERENCES "public"."source_registry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_registry" ADD CONSTRAINT "source_registry_niche_id_niches_id_fk" FOREIGN KEY ("niche_id") REFERENCES "public"."niches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_niche_id_niches_id_fk" FOREIGN KEY ("niche_id") REFERENCES "public"."niches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coverage_gaps_niche_day_idx" ON "coverage_gaps" USING btree ("niche_id","language","day");--> statement-breakpoint
CREATE INDEX "source_candidates_registry_idx" ON "source_candidates" USING btree ("registry_id");--> statement-breakpoint
CREATE INDEX "source_candidates_embedding_hnsw" ON "source_candidates" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "topics_one_selected_per_day" ON "topics" USING btree ("niche_id","language","topic_date") WHERE status = 'selected';--> statement-breakpoint
-- ↑ generated by drizzle-kit from src/schema.ts · ↓ hand-written (nuoikenh#93, design #62 §3)
-- `app` reads and inserts the four tables and never deletes a row. It may update only what the later
-- slices change after insert: a registry entry's switch, type and last fetch result (the owner keeps the
-- list, slice B records fetches), a candidate's status, reason and embedding (dedupe, slice C), and a
-- topic's status (topic.select, slice D). A gap is written once.
GRANT SELECT, INSERT ON source_registry, source_candidates, topics, coverage_gaps TO app;
--> statement-breakpoint
GRANT UPDATE (enabled, source_type, last_ok_at, last_error) ON source_registry TO app;
--> statement-breakpoint
GRANT UPDATE (status, reject_reason, embedding) ON source_candidates TO app;
--> statement-breakpoint
GRANT UPDATE (status) ON topics TO app;
