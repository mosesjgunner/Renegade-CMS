import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-12 — integrated productization and release
 * (charter §8 SOI-12; gates A39–A42).
 *
 * Schema changes, all additive, chained directly after
 * `20261224_150000_extension_runtime_connections`:
 * 1. `social_release_settings` — one row per site holding the
 *    workspace-level release switches and administrator
 *    defaults: demo fixture mode, the incident kill switch
 *    (operations paused + when), onboarding completion, the
 *    inbound poll interval (account schedule), the inbound
 *    envelope retention days and the default listening alert
 *    daily cap. Per-surface settings that already exist (inbox,
 *    analytics, advocacy, per-stream alert configs, per-account
 *    transport budgets) are NOT duplicated here.
 *
 * No new payload_jobs task slug ships in this pass (the
 * workspace overview and capability matrix are computed on
 * read; the kill switch reuses the SOI-06 pause machinery), so
 * no jobs-enum change is needed. The collection is new
 * (post-baseline), so no verify-upgrade-migration sentinel
 * covers it; no baseline collection gains a column in this
 * pass. No existing row is touched: the CSI/SOI publishing
 * history (queue items, publish attempts, external posts) is
 * preserved verbatim by construction.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_release_settings" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "demo_mode_enabled" boolean DEFAULT false,
      "operations_paused" boolean DEFAULT false,
      "operations_paused_at" timestamp(3) with time zone,
      "onboarding_completed_at" timestamp(3) with time zone,
      "inbound_poll_interval_minutes" numeric DEFAULT 5,
      "inbound_envelope_retention_days" numeric DEFAULT 30,
      "default_alert_daily_cap" numeric DEFAULT 5,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_release_settings" ADD CONSTRAINT "social_release_settings_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_release_settings" ADD CONSTRAINT "social_release_settings_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_release_settings" ADD CONSTRAINT "social_release_settings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_release_settings" ADD CONSTRAINT "social_release_settings_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "social_release_settings_site_idx" ON "social_release_settings" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_release_settings_publication_id_idx" ON "social_release_settings" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_release_settings_space_id_idx" ON "social_release_settings" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_release_settings_owner_id_idx" ON "social_release_settings" ("owner_id");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_release_settings_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_release_settings_fk" FOREIGN KEY ("social_release_settings_id") REFERENCES "public"."social_release_settings"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_release_settings_id_idx" ON "payload_locked_documents_rels" ("social_release_settings_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_release_settings_id";
  `)
  await db.execute(sql`
    DROP TABLE IF EXISTS "social_release_settings";
  `)
}
