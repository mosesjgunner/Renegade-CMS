import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-07 — social listening, streams, brand and reputation
 * (charter §7 SOI-07; gates A23–A26; pre-clear adopted
 * 2026-12-22 with Matthew's sharpening: listen to the best of
 * our current ability).
 *
 * Schema changes, all additive:
 * 1. `social_listening_streams` — saved, source-scoped listening
 *    queries with honest coverage state (`last_status` keeps a
 *    valid zero distinct from an unavailable source).
 * 2. `social_listening_observations` — deduped things a stream
 *    saw. An observation is not an inbox item and never becomes
 *    an outbound action; `inbox_item_id` only links to an item
 *    that already lives in the inbox. Unique per stream on
 *    `dedupe_key`; `cluster_key` dedupes volume across streams.
 * 3. `social_listening_alerts` — durable alert/digest rows, one
 *    per stream + kind + window (`dedupe_key`), so caps and
 *    silence survive restarts.
 * 4. The three listening job slugs join both jobs enums in the
 *    same delivery (the SOI-03 precedent).
 *
 * All three collections are new (post-baseline), so no
 * verify-upgrade-migration sentinel covers them; no baseline
 * collection gains a column in this pass.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_streams_kind" AS ENUM('owned-mentions', 'keyword-search', 'account-search', 'rss-feed', 'x-notification-email', 'competitor-metrics', 'community-trends', 'licensed-connector');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_streams_status" AS ENUM('active', 'paused', 'silenced', 'disabled');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_streams_last_status" AS ENUM('never', 'ok', 'no-results', 'unavailable', 'cost-blocked', 'error');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_streams_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_observations_sentiment_label" AS ENUM('positive', 'neutral', 'negative', 'unknown');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_observations_evidence_level" AS ENUM('provider-verified', 'operator-reported', 'unverified-candidate');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_observations_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_alerts_kind" AS ENUM('volume-anomaly', 'stream-unavailable', 'cost-cap', 'digest');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_alerts_state" AS ENUM('pending', 'delivered', 'suppressed', 'silenced');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_listening_alerts_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_listening_streams" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "label" varchar NOT NULL,
      "account_id" uuid,
      "network" varchar,
      "kind" "public"."enum_social_listening_streams_kind" DEFAULT 'owned-mentions' NOT NULL,
      "query" jsonb,
      "source_config" jsonb,
      "status" "public"."enum_social_listening_streams_status" DEFAULT 'active' NOT NULL,
      "cadence_minutes" numeric,
      "next_sync_at" timestamp(3) with time zone,
      "last_sync_at" timestamp(3) with time zone,
      "last_status" "public"."enum_social_listening_streams_last_status" DEFAULT 'never' NOT NULL,
      "last_error" jsonb,
      "coverage_note" varchar,
      "alert_config" jsonb,
      "monthly_cost_cap_usd" numeric,
      "retention_category" "public"."enum_social_listening_streams_retention_category" DEFAULT 'interaction' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_listening_observations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "stream_id" uuid NOT NULL,
      "account_id" uuid,
      "dedupe_key" varchar NOT NULL,
      "cluster_key" varchar,
      "network" varchar,
      "source_kind" varchar NOT NULL,
      "remote_id" varchar,
      "author_name" varchar,
      "author_handle" varchar,
      "author_url" varchar,
      "body" varchar,
      "source_url" varchar,
      "remote_at" timestamp(3) with time zone NOT NULL,
      "sentiment_label" "public"."enum_social_listening_observations_sentiment_label" DEFAULT 'unknown' NOT NULL,
      "sentiment_confidence" numeric,
      "metrics" jsonb,
      "evidence_level" "public"."enum_social_listening_observations_evidence_level" DEFAULT 'provider-verified' NOT NULL,
      "replyable" boolean DEFAULT false,
      "inbox_item_id" uuid,
      "retention_category" "public"."enum_social_listening_observations_retention_category" DEFAULT 'interaction' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_listening_alerts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "stream_id" uuid NOT NULL,
      "kind" "public"."enum_social_listening_alerts_kind" NOT NULL,
      "title" varchar NOT NULL,
      "detail" jsonb,
      "state" "public"."enum_social_listening_alerts_state" DEFAULT 'pending' NOT NULL,
      "observation_count" numeric DEFAULT 0,
      "window_start" timestamp(3) with time zone,
      "window_end" timestamp(3) with time zone,
      "delivered_at" timestamp(3) with time zone,
      "dedupe_key" varchar NOT NULL,
      "retention_category" "public"."enum_social_listening_alerts_retention_category" DEFAULT 'operational' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_listening_streams" ADD CONSTRAINT "social_listening_streams_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_streams" ADD CONSTRAINT "social_listening_streams_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_streams" ADD CONSTRAINT "social_listening_streams_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_streams" ADD CONSTRAINT "social_listening_streams_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_streams" ADD CONSTRAINT "social_listening_streams_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_stream_id_social_listening_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."social_listening_streams"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_observations" ADD CONSTRAINT "social_listening_observations_inbox_item_id_social_interaction_items_id_fk" FOREIGN KEY ("inbox_item_id") REFERENCES "public"."social_interaction_items"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_alerts" ADD CONSTRAINT "social_listening_alerts_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_alerts" ADD CONSTRAINT "social_listening_alerts_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_alerts" ADD CONSTRAINT "social_listening_alerts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_alerts" ADD CONSTRAINT "social_listening_alerts_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_listening_alerts" ADD CONSTRAINT "social_listening_alerts_stream_id_social_listening_streams_id_fk" FOREIGN KEY ("stream_id") REFERENCES "public"."social_listening_streams"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_listening_streams_site_id_idx" ON "social_listening_streams" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_publication_id_idx" ON "social_listening_streams" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_space_id_idx" ON "social_listening_streams" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_owner_id_idx" ON "social_listening_streams" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_account_id_idx" ON "social_listening_streams" ("account_id");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_network_idx" ON "social_listening_streams" ("network");
    CREATE INDEX IF NOT EXISTS "social_listening_streams_next_sync_at_idx" ON "social_listening_streams" ("next_sync_at");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_site_id_idx" ON "social_listening_observations" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_publication_id_idx" ON "social_listening_observations" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_space_id_idx" ON "social_listening_observations" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_owner_id_idx" ON "social_listening_observations" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_stream_id_idx" ON "social_listening_observations" ("stream_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_account_id_idx" ON "social_listening_observations" ("account_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_dedupe_key_idx" ON "social_listening_observations" ("dedupe_key");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_cluster_key_idx" ON "social_listening_observations" ("cluster_key");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_network_idx" ON "social_listening_observations" ("network");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_remote_id_idx" ON "social_listening_observations" ("remote_id");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_remote_at_idx" ON "social_listening_observations" ("remote_at");
    CREATE INDEX IF NOT EXISTS "social_listening_observations_inbox_item_id_idx" ON "social_listening_observations" ("inbox_item_id");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_listening_observations_stream_id_dedupe_key_idx" ON "social_listening_observations" ("stream_id", "dedupe_key");
    CREATE INDEX IF NOT EXISTS "social_listening_alerts_site_id_idx" ON "social_listening_alerts" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_listening_alerts_publication_id_idx" ON "social_listening_alerts" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_listening_alerts_space_id_idx" ON "social_listening_alerts" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_listening_alerts_owner_id_idx" ON "social_listening_alerts" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_listening_alerts_stream_id_idx" ON "social_listening_alerts" ("stream_id");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_listening_alerts_dedupe_key_idx" ON "social_listening_alerts" ("dedupe_key");
  `)
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_listening_streams_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_listening_streams_fk" FOREIGN KEY ("social_listening_streams_id") REFERENCES "public"."social_listening_streams"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_listening_streams_id_idx" ON "payload_locked_documents_rels" ("social_listening_streams_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_listening_observations_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_listening_observations_fk" FOREIGN KEY ("social_listening_observations_id") REFERENCES "public"."social_listening_observations"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_listening_observations_id_idx" ON "payload_locked_documents_rels" ("social_listening_observations_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_listening_alerts_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_listening_alerts_fk" FOREIGN KEY ("social_listening_alerts_id") REFERENCES "public"."social_listening_alerts"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_listening_alerts_id_idx" ON "payload_locked_documents_rels" ("social_listening_alerts_id");`,
  )
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-sync';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-sync';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-sync-sweep';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-sync-sweep';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-digest';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-listening-digest';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_listening_alerts_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_listening_observations_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_listening_streams_id";`,
  )
  await db.execute(sql`
    DROP TABLE IF EXISTS "social_listening_alerts";
    DROP TABLE IF EXISTS "social_listening_observations";
    DROP TABLE IF EXISTS "social_listening_streams";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_social_listening_alerts_retention_category";
    DROP TYPE IF EXISTS "public"."enum_social_listening_alerts_state";
    DROP TYPE IF EXISTS "public"."enum_social_listening_alerts_kind";
    DROP TYPE IF EXISTS "public"."enum_social_listening_observations_retention_category";
    DROP TYPE IF EXISTS "public"."enum_social_listening_observations_evidence_level";
    DROP TYPE IF EXISTS "public"."enum_social_listening_observations_sentiment_label";
    DROP TYPE IF EXISTS "public"."enum_social_listening_streams_retention_category";
    DROP TYPE IF EXISTS "public"."enum_social_listening_streams_last_status";
    DROP TYPE IF EXISTS "public"."enum_social_listening_streams_status";
    DROP TYPE IF EXISTS "public"."enum_social_listening_streams_kind";
  `)
  // Job-slug enum values are additive-only (the SOI-03 precedent):
  // a value in use by a historical job row cannot be dropped safely.
  await db.execute(sql`SELECT 1`)
}
