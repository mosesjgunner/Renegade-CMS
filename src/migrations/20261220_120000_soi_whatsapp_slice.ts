import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * WhatsApp slice — WhatsApp Business as an extended channel
 * (adopted 2026-12-18/19; pre-clear
 * `whatsapp-preclear-2026-12-19`; built stacked on SOI-05
 * pending PR #369's merge + recomposition).
 *
 * Schema changes, all additive:
 * 1. `whatsapp` joins the shared network select enums (the
 *    SOI-04 google-business pattern): accounts, network
 *    variants, work items, saved queries, API spend.
 * 2. `template-message` joins the action-intent operation
 *    enum — the approved-template send, executed only by the
 *    WhatsApp adapter behind the opt-in + spend preflight.
 * 3. `template-message` / `service-reply` join the
 *    social-api-spend action categories, so WhatsApp
 *    per-message charges record against the CONTRACTS §9
 *    ledger SOI-13A built.
 * 4. `social_whatsapp_opt_ins` — recorded opt-in state per
 *    (account, phone number): no recorded opt-in, no template
 *    initiation; opted-out / blocked refuses every send.
 * 5. `social_whatsapp_templates` — the account's approved
 *    utility/authentication templates synced from the owner's
 *    own WABA (marketing and unapproved templates are refused
 *    at sync and never stored).
 *
 * Both new collections are post-baseline (created here, after
 * the frozen 20260914 baseline), so no verify-upgrade-migration
 * sentinel covers them. Enum values are additive-only: `down`
 * drops exactly the tables and types `up` creates and leaves
 * the enum values in place (the CSI-05A / SOI-03 / SOI-04
 * precedent).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'whatsapp';
    ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'whatsapp';
    ALTER TYPE "public"."enum_social_work_items_network" ADD VALUE IF NOT EXISTS 'whatsapp';
    ALTER TYPE "public"."enum_social_saved_queries_network" ADD VALUE IF NOT EXISTS 'whatsapp';
    ALTER TYPE "public"."enum_social_api_spend_network" ADD VALUE IF NOT EXISTS 'whatsapp';
    ALTER TYPE "public"."enum_social_action_intents_operation" ADD VALUE IF NOT EXISTS 'template-message';
    ALTER TYPE "public"."enum_social_api_spend_action_category" ADD VALUE IF NOT EXISTS 'template-message';
    ALTER TYPE "public"."enum_social_api_spend_action_category" ADD VALUE IF NOT EXISTS 'service-reply';
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_whatsapp_opt_ins_status" AS ENUM('opted-in', 'opted-out', 'blocked');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_whatsapp_opt_ins_source" AS ENUM('inbound-message', 'operator-recorded', 'import');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_whatsapp_opt_ins_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_whatsapp_templates_category" AS ENUM('utility', 'authentication');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_whatsapp_templates_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_whatsapp_opt_ins" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "participant_id" uuid,
      "phone_number" varchar NOT NULL,
      "status" "enum_social_whatsapp_opt_ins_status" DEFAULT 'opted-in' NOT NULL,
      "source" "enum_social_whatsapp_opt_ins_source" NOT NULL,
      "recorded_at" timestamp(3) with time zone NOT NULL,
      "note" varchar,
      "retention_category" "enum_social_whatsapp_opt_ins_retention_category" DEFAULT 'operational' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_whatsapp_templates" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "name" varchar NOT NULL,
      "language" varchar NOT NULL,
      "category" "enum_social_whatsapp_templates_category" NOT NULL,
      "body_text" varchar,
      "parameter_count" numeric DEFAULT 0,
      "synced_at" timestamp(3) with time zone NOT NULL,
      "retention_category" "enum_social_whatsapp_templates_retention_category" DEFAULT 'operational' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_opt_ins" ADD CONSTRAINT "social_whatsapp_opt_ins_participant_id_social_external_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."social_external_participants"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_templates" ADD CONSTRAINT "social_whatsapp_templates_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_templates" ADD CONSTRAINT "social_whatsapp_templates_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_templates" ADD CONSTRAINT "social_whatsapp_templates_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_templates" ADD CONSTRAINT "social_whatsapp_templates_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_whatsapp_templates" ADD CONSTRAINT "social_whatsapp_templates_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_site_id_idx" ON "social_whatsapp_opt_ins" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_publication_id_idx" ON "social_whatsapp_opt_ins" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_space_id_idx" ON "social_whatsapp_opt_ins" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_owner_id_idx" ON "social_whatsapp_opt_ins" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_account_id_idx" ON "social_whatsapp_opt_ins" ("account_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_participant_id_idx" ON "social_whatsapp_opt_ins" ("participant_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_phone_number_idx" ON "social_whatsapp_opt_ins" ("phone_number");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_account_phone_number_idx" ON "social_whatsapp_opt_ins" ("account_id", "phone_number");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_created_at_idx" ON "social_whatsapp_opt_ins" ("created_at");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_opt_ins_updated_at_idx" ON "social_whatsapp_opt_ins" ("updated_at");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_site_id_idx" ON "social_whatsapp_templates" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_publication_id_idx" ON "social_whatsapp_templates" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_space_id_idx" ON "social_whatsapp_templates" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_owner_id_idx" ON "social_whatsapp_templates" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_account_id_idx" ON "social_whatsapp_templates" ("account_id");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_name_idx" ON "social_whatsapp_templates" ("name");
    CREATE UNIQUE INDEX IF NOT EXISTS "social_whatsapp_templates_account_name_language_idx" ON "social_whatsapp_templates" ("account_id", "name", "language");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_created_at_idx" ON "social_whatsapp_templates" ("created_at");
    CREATE INDEX IF NOT EXISTS "social_whatsapp_templates_updated_at_idx" ON "social_whatsapp_templates" ("updated_at");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_whatsapp_opt_ins_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_whatsapp_opt_ins_fk" FOREIGN KEY ("social_whatsapp_opt_ins_id") REFERENCES "public"."social_whatsapp_opt_ins"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_whatsapp_opt_ins_id_idx" ON "payload_locked_documents_rels" ("social_whatsapp_opt_ins_id");`,
  )
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_whatsapp_templates_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_whatsapp_templates_fk" FOREIGN KEY ("social_whatsapp_templates_id") REFERENCES "public"."social_whatsapp_templates"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_whatsapp_templates_id_idx" ON "payload_locked_documents_rels" ("social_whatsapp_templates_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_whatsapp_templates_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_whatsapp_opt_ins_id";
  `)
  await db.execute(sql`DROP TABLE IF EXISTS "social_whatsapp_templates" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_whatsapp_opt_ins" CASCADE;`)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_social_whatsapp_templates_retention_category";
    DROP TYPE IF EXISTS "public"."enum_social_whatsapp_templates_category";
    DROP TYPE IF EXISTS "public"."enum_social_whatsapp_opt_ins_retention_category";
    DROP TYPE IF EXISTS "public"."enum_social_whatsapp_opt_ins_source";
    DROP TYPE IF EXISTS "public"."enum_social_whatsapp_opt_ins_status";
  `)
  // The network / operation / category enum values stay:
  // additive-only by design (see header).
}
