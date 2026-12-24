import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-09 — analytics, benchmarking and decision support
 * (charter §7 SOI-09; gates A30–A33; pre-clear adopted
 * 2026-12-23).
 *
 * Schema changes, all additive:
 * 1. `social_metric_snapshots` — one row per (account, post,
 *    metric, observation) written by the analytics ingestion
 *    service. A stored row always holds a real measured value;
 *    a metric a platform does not report is absent, never a
 *    fabricated zero (A30). `published_at` and `observed_at`
 *    stay distinct so restatements add rows instead of
 *    rewriting history; `dimension` keeps paid separate from
 *    organic in the data (every row `unknown` until SOI-11).
 *    Unique per `dedupe_key`, so re-running one poll converges
 *    instead of duplicating.
 * 2. `social_analytics_reports` — saved report configurations
 *    with their last generated aggregate payload, plus the
 *    weekly summary rows the summary job writes (one per site +
 *    ISO week). Aggregates only — no message content.
 * 3. `social_analytics_settings` — one row per site: the weekly
 *    summary toggle (adopted default ON; an absent row reads as
 *    enabled) and the owner's X read cap (X analytics stays off
 *    until a cap is recorded — Dec 18 ruling).
 * 4. The two analytics job slugs join both jobs enums in the
 *    same delivery (the SOI-03/SOI-07 precedent).
 *
 * All three collections are new (post-baseline), so no
 * verify-upgrade-migration sentinel covers them; no baseline
 * collection gains a column in this pass.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_metric_snapshots_network" AS ENUM('activitypub', 'mastodon', 'bluesky', 'x', 'threads', 'facebook', 'instagram', 'linkedin', 'youtube', 'tiktok', 'pinterest', 'telegram', 'discord', 'google-business', 'whatsapp', 'manual');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_metric_snapshots_metric" AS ENUM('impressions', 'reach', 'views', 'clicks', 'likes', 'comments', 'shares', 'saves', 'followersCount', 'postsCount');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_metric_snapshots_value_kind" AS ENUM('cumulative', 'delta');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_metric_snapshots_dimension" AS ENUM('organic', 'paid', 'unknown');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_metric_snapshots" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "external_post_id" uuid,
      "network" "public"."enum_social_metric_snapshots_network" NOT NULL,
      "metric" "public"."enum_social_metric_snapshots_metric" NOT NULL,
      "value" numeric NOT NULL,
      "value_kind" "public"."enum_social_metric_snapshots_value_kind" DEFAULT 'cumulative' NOT NULL,
      "dimension" "public"."enum_social_metric_snapshots_dimension" DEFAULT 'unknown' NOT NULL,
      "published_at" timestamp(3) with time zone,
      "observed_at" timestamp(3) with time zone NOT NULL,
      "window_start" timestamp(3) with time zone,
      "window_end" timestamp(3) with time zone,
      "dedupe_key" varchar NOT NULL,
      "raw" jsonb,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_analytics_reports" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "label" varchar NOT NULL,
      "config" jsonb,
      "last_generated_at" timestamp(3) with time zone,
      "last_report" jsonb,
      "created_by_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_analytics_settings" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "weekly_summary_enabled" boolean DEFAULT true,
      "x_read_cap_usd" numeric,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_metric_snapshots" ADD CONSTRAINT "social_metric_snapshots_external_post_id_external_posts_id_fk" FOREIGN KEY ("external_post_id") REFERENCES "public"."external_posts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_reports" ADD CONSTRAINT "social_analytics_reports_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_reports" ADD CONSTRAINT "social_analytics_reports_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_reports" ADD CONSTRAINT "social_analytics_reports_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_reports" ADD CONSTRAINT "social_analytics_reports_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_reports" ADD CONSTRAINT "social_analytics_reports_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_settings" ADD CONSTRAINT "social_analytics_settings_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_settings" ADD CONSTRAINT "social_analytics_settings_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_settings" ADD CONSTRAINT "social_analytics_settings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_analytics_settings" ADD CONSTRAINT "social_analytics_settings_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_site_id_idx" ON "social_metric_snapshots" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_publication_id_idx" ON "social_metric_snapshots" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_space_id_idx" ON "social_metric_snapshots" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_owner_id_idx" ON "social_metric_snapshots" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_account_id_idx" ON "social_metric_snapshots" ("account_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_external_post_id_idx" ON "social_metric_snapshots" ("external_post_id");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_network_idx" ON "social_metric_snapshots" ("network");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_metric_idx" ON "social_metric_snapshots" ("metric");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_value_kind_idx" ON "social_metric_snapshots" ("value_kind");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_dimension_idx" ON "social_metric_snapshots" ("dimension");
    CREATE INDEX IF NOT EXISTS "social_metric_snapshots_observed_at_idx" ON "social_metric_snapshots" ("observed_at");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_metric_snapshots_dedupe_key_idx" ON "social_metric_snapshots" ("dedupe_key");
    CREATE INDEX IF NOT EXISTS "social_analytics_reports_site_id_idx" ON "social_analytics_reports" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_reports_publication_id_idx" ON "social_analytics_reports" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_reports_space_id_idx" ON "social_analytics_reports" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_reports_owner_id_idx" ON "social_analytics_reports" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_reports_created_by_id_idx" ON "social_analytics_reports" ("created_by_id");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_analytics_settings_site_idx" ON "social_analytics_settings" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_settings_publication_id_idx" ON "social_analytics_settings" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_settings_space_id_idx" ON "social_analytics_settings" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_analytics_settings_owner_id_idx" ON "social_analytics_settings" ("owner_id");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_metric_snapshots_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_analytics_reports_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_analytics_settings_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_metric_snapshots_fk" FOREIGN KEY ("social_metric_snapshots_id") REFERENCES "public"."social_metric_snapshots"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_analytics_reports_fk" FOREIGN KEY ("social_analytics_reports_id") REFERENCES "public"."social_analytics_reports"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_analytics_settings_fk" FOREIGN KEY ("social_analytics_settings_id") REFERENCES "public"."social_analytics_settings"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_metric_snapshots_id_idx" ON "payload_locked_documents_rels" ("social_metric_snapshots_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_analytics_reports_id_idx" ON "payload_locked_documents_rels" ("social_analytics_reports_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_analytics_settings_id_idx" ON "payload_locked_documents_rels" ("social_analytics_settings_id");
  `)
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-analytics-poll-sweep';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-analytics-poll-sweep';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-analytics-summary';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-analytics-summary';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_metric_snapshots_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_analytics_reports_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_analytics_settings_id";
  `)
  await db.execute(sql`
    DROP TABLE IF EXISTS "social_metric_snapshots";
    DROP TABLE IF EXISTS "social_analytics_reports";
    DROP TABLE IF EXISTS "social_analytics_settings";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_social_metric_snapshots_dimension";
    DROP TYPE IF EXISTS "public"."enum_social_metric_snapshots_value_kind";
    DROP TYPE IF EXISTS "public"."enum_social_metric_snapshots_metric";
    DROP TYPE IF EXISTS "public"."enum_social_metric_snapshots_network";
  `)
}
