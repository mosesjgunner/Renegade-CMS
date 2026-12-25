import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-10 — advocacy and audience sovereignty bridge
 * (charter §8 SOI-10; gates A34–A35).
 *
 * Schema changes, all additive, chained directly after
 * `20261224_120000_soi09_analytics`:
 * 1. `social_advocacy_items` — the curated library: approved,
 *    public content with editable variants and a first-party
 *    destination. Only approved + public + safe-path items are
 *    shareable (enforced again in the advocacy service).
 * 2. `social_advocacy_enrollments` — voluntary opt-in records,
 *    unique per (site, participant type, participant id).
 *    Opt-out is a status flip on this row, read live at share
 *    time, so it is immediate. No quota, leaderboard or
 *    incentive column exists by design.
 * 3. `social_advocacy_shares` — recorded share actions. A row
 *    proves an advocate took a share card; there is no delivery
 *    or conversion column to fabricate into.
 * 4. `social_advocacy_handoffs` — inbox-to-first-party offers.
 *    `marketing_consent` defaults false and the service only
 *    ever writes false: a conversation never consents anyone to
 *    email marketing (A35).
 * 5. `social_advocacy_settings` — one row per site; the program
 *    is off until the owner enables it (an absent row reads as
 *    disabled).
 *
 * No new payload_jobs task slug ships in this pass (the report
 * is computed on read; notifications ride the existing
 * automation), so no jobs-enum change is needed. All five
 * collections are new (post-baseline), so no
 * verify-upgrade-migration sentinel covers them; no baseline
 * collection gains a column in this pass.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_items_destination_kind" AS ENUM('content', 'event', 'product', 'support', 'faq', 'community', 'onboarding');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_items_status" AS ENUM('draft', 'approved', 'archived');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_items_visibility" AS ENUM('public', 'members-only');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_enrollments_participant_type" AS ENUM('staff', 'member');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_enrollments_status" AS ENUM('opted-in', 'opted-out');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_shares_method" AS ENUM('manual-copy', 'native-share');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_handoffs_destination_kind" AS ENUM('content', 'event', 'product', 'support', 'faq', 'community', 'onboarding');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_advocacy_handoffs_status" AS ENUM('offered', 'initiated', 'participated');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_advocacy_items" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "title" varchar NOT NULL,
      "summary" varchar,
      "destination_kind" "public"."enum_social_advocacy_items_destination_kind" NOT NULL,
      "destination_path" varchar NOT NULL,
      "campaign_id" uuid,
      "status" "public"."enum_social_advocacy_items_status" DEFAULT 'draft' NOT NULL,
      "visibility" "public"."enum_social_advocacy_items_visibility" DEFAULT 'public' NOT NULL,
      "share_text" varchar,
      "variants" jsonb,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_advocacy_enrollments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "participant_type" "public"."enum_social_advocacy_enrollments_participant_type" NOT NULL,
      "participant_id" varchar NOT NULL,
      "status" "public"."enum_social_advocacy_enrollments_status" DEFAULT 'opted-in' NOT NULL,
      "opted_in_at" timestamp(3) with time zone,
      "opted_out_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_advocacy_shares" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "item_id" uuid NOT NULL,
      "enrollment_id" uuid NOT NULL,
      "tracked_link_id" uuid,
      "link_key" varchar NOT NULL,
      "method" "public"."enum_social_advocacy_shares_method" NOT NULL,
      "variant_label" varchar,
      "shared_text" varchar,
      "recorded_at" timestamp(3) with time zone NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_advocacy_handoffs" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "conversation_id" uuid,
      "item_id" uuid,
      "destination_kind" "public"."enum_social_advocacy_handoffs_destination_kind" NOT NULL,
      "destination_path" varchar NOT NULL,
      "tracked_link_id" uuid,
      "link_key" varchar,
      "status" "public"."enum_social_advocacy_handoffs_status" DEFAULT 'offered' NOT NULL,
      "marketing_consent" boolean DEFAULT false,
      "contact_link_consented" boolean DEFAULT false,
      "linked_participant_id" varchar,
      "offered_at" timestamp(3) with time zone NOT NULL,
      "initiated_at" timestamp(3) with time zone,
      "participated_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_advocacy_settings" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "enabled" boolean DEFAULT false,
      "staff_advocates_enabled" boolean DEFAULT true,
      "member_advocates_enabled" boolean DEFAULT true,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_items" ADD CONSTRAINT "social_advocacy_items_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_items" ADD CONSTRAINT "social_advocacy_items_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_items" ADD CONSTRAINT "social_advocacy_items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_items" ADD CONSTRAINT "social_advocacy_items_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_items" ADD CONSTRAINT "social_advocacy_items_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_enrollments" ADD CONSTRAINT "social_advocacy_enrollments_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_enrollments" ADD CONSTRAINT "social_advocacy_enrollments_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_enrollments" ADD CONSTRAINT "social_advocacy_enrollments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_enrollments" ADD CONSTRAINT "social_advocacy_enrollments_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_item_id_social_advocacy_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."social_advocacy_items"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_enrollment_id_social_advocacy_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."social_advocacy_enrollments"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_shares" ADD CONSTRAINT "social_advocacy_shares_tracked_link_id_acquisition_links_id_fk" FOREIGN KEY ("tracked_link_id") REFERENCES "public"."acquisition_links"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_item_id_social_advocacy_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."social_advocacy_items"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_handoffs" ADD CONSTRAINT "social_advocacy_handoffs_tracked_link_id_acquisition_links_id_fk" FOREIGN KEY ("tracked_link_id") REFERENCES "public"."acquisition_links"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_settings" ADD CONSTRAINT "social_advocacy_settings_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_settings" ADD CONSTRAINT "social_advocacy_settings_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_settings" ADD CONSTRAINT "social_advocacy_settings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_advocacy_settings" ADD CONSTRAINT "social_advocacy_settings_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_site_id_idx" ON "social_advocacy_items" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_publication_id_idx" ON "social_advocacy_items" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_space_id_idx" ON "social_advocacy_items" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_owner_id_idx" ON "social_advocacy_items" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_campaign_id_idx" ON "social_advocacy_items" ("campaign_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_destination_kind_idx" ON "social_advocacy_items" ("destination_kind");
    CREATE INDEX IF NOT EXISTS "social_advocacy_items_status_idx" ON "social_advocacy_items" ("status");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_site_id_idx" ON "social_advocacy_enrollments" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_publication_id_idx" ON "social_advocacy_enrollments" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_space_id_idx" ON "social_advocacy_enrollments" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_owner_id_idx" ON "social_advocacy_enrollments" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_participant_type_idx" ON "social_advocacy_enrollments" ("participant_type");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_participant_id_idx" ON "social_advocacy_enrollments" ("participant_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_enrollments_status_idx" ON "social_advocacy_enrollments" ("status");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_advocacy_enrollments_site_participant_idx" ON "social_advocacy_enrollments" ("site_id", "participant_type", "participant_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_site_id_idx" ON "social_advocacy_shares" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_publication_id_idx" ON "social_advocacy_shares" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_space_id_idx" ON "social_advocacy_shares" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_owner_id_idx" ON "social_advocacy_shares" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_item_id_idx" ON "social_advocacy_shares" ("item_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_enrollment_id_idx" ON "social_advocacy_shares" ("enrollment_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_tracked_link_id_idx" ON "social_advocacy_shares" ("tracked_link_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_link_key_idx" ON "social_advocacy_shares" ("link_key");
    CREATE INDEX IF NOT EXISTS "social_advocacy_shares_recorded_at_idx" ON "social_advocacy_shares" ("recorded_at");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_site_id_idx" ON "social_advocacy_handoffs" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_publication_id_idx" ON "social_advocacy_handoffs" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_space_id_idx" ON "social_advocacy_handoffs" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_owner_id_idx" ON "social_advocacy_handoffs" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_conversation_id_idx" ON "social_advocacy_handoffs" ("conversation_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_item_id_idx" ON "social_advocacy_handoffs" ("item_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_destination_kind_idx" ON "social_advocacy_handoffs" ("destination_kind");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_status_idx" ON "social_advocacy_handoffs" ("status");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_offered_at_idx" ON "social_advocacy_handoffs" ("offered_at");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_tracked_link_id_idx" ON "social_advocacy_handoffs" ("tracked_link_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_handoffs_link_key_idx" ON "social_advocacy_handoffs" ("link_key");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_advocacy_settings_site_idx" ON "social_advocacy_settings" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_settings_publication_id_idx" ON "social_advocacy_settings" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_settings_space_id_idx" ON "social_advocacy_settings" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_advocacy_settings_owner_id_idx" ON "social_advocacy_settings" ("owner_id");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_advocacy_items_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_advocacy_enrollments_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_advocacy_shares_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_advocacy_handoffs_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_advocacy_settings_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_advocacy_items_fk" FOREIGN KEY ("social_advocacy_items_id") REFERENCES "public"."social_advocacy_items"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_advocacy_enrollments_fk" FOREIGN KEY ("social_advocacy_enrollments_id") REFERENCES "public"."social_advocacy_enrollments"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_advocacy_shares_fk" FOREIGN KEY ("social_advocacy_shares_id") REFERENCES "public"."social_advocacy_shares"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_advocacy_handoffs_fk" FOREIGN KEY ("social_advocacy_handoffs_id") REFERENCES "public"."social_advocacy_handoffs"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_advocacy_settings_fk" FOREIGN KEY ("social_advocacy_settings_id") REFERENCES "public"."social_advocacy_settings"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_advocacy_items_id_idx" ON "payload_locked_documents_rels" ("social_advocacy_items_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_advocacy_enrollments_id_idx" ON "payload_locked_documents_rels" ("social_advocacy_enrollments_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_advocacy_shares_id_idx" ON "payload_locked_documents_rels" ("social_advocacy_shares_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_advocacy_handoffs_id_idx" ON "payload_locked_documents_rels" ("social_advocacy_handoffs_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_advocacy_settings_id_idx" ON "payload_locked_documents_rels" ("social_advocacy_settings_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_advocacy_items_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_advocacy_enrollments_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_advocacy_shares_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_advocacy_handoffs_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_advocacy_settings_id";
  `)
  await db.execute(sql`
    DROP TABLE IF EXISTS "social_advocacy_settings";
    DROP TABLE IF EXISTS "social_advocacy_handoffs";
    DROP TABLE IF EXISTS "social_advocacy_shares";
    DROP TABLE IF EXISTS "social_advocacy_enrollments";
    DROP TABLE IF EXISTS "social_advocacy_items";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_handoffs_status";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_handoffs_destination_kind";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_shares_method";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_enrollments_status";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_enrollments_participant_type";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_items_visibility";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_items_status";
    DROP TYPE IF EXISTS "public"."enum_social_advocacy_items_destination_kind";
  `)
}
