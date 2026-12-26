import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-05H — invitation sending (charter §3 step 8, §5; gates M10/M12).
 *
 * Chain position: created chained directly after
 * `20261225_120000_soi12_release`, the tail of GitHub main (305e2018)
 * at creation time. CSI-05B landed first (PR #399), so the delivery
 * was recomposed onto main `d2817a84` and this migration now sits
 * directly after `20261225_130000_csi05b_adapter_registry` — the
 * 140000 slot ordered after both, exactly as created.
 *
 * Schema changes, all additive:
 * 1. `migration_invitations` — the durable per-recipient invitation
 *    record (one row per site + project + address). New collection,
 *    post-baseline, so no verify-upgrade-migration sentinel covers
 *    it and no baseline-era collection gains a column.
 * 2. `enum_email_intents_purpose` gains 'migration-invitation' — the
 *    new email purpose (operational class) the invitation service
 *    enqueues through the existing email-intents outbox.
 * 3. `payload_locked_documents_rels` gains the collection's rel
 *    column, per the standing pattern.
 *
 * `down` drops exactly what `up` creates (the enum value cannot be
 * removed safely in Postgres and stays, per the CSI-05A jobs-slug
 * precedent).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_migration_invitations_status" AS ENUM('candidate', 'blocked', 'approved', 'queued', 'sent', 'failed', 'suppressed', 'revoked', 'expired');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    ALTER TYPE "public"."enum_email_intents_purpose" ADD VALUE IF NOT EXISTS 'migration-invitation';
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "migration_invitations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "migration_project_id" varchar NOT NULL,
      "contact_id" uuid NOT NULL,
      "subscriber_id" uuid,
      "email" varchar NOT NULL,
      "email_hash" varchar NOT NULL,
      "status" "public"."enum_migration_invitations_status" DEFAULT 'candidate' NOT NULL,
      "block_reason" varchar,
      "consent_basis" varchar NOT NULL,
      "consent_evidence" varchar,
      "consent_captured_at" timestamp(3) with time zone,
      "token_hash" varchar,
      "token_expires_at" timestamp(3) with time zone,
      "token_used_at" timestamp(3) with time zone,
      "email_intent_id" uuid,
      "approved_by_id" uuid,
      "approved_at" timestamp(3) with time zone,
      "sent_at" timestamp(3) with time zone,
      "events" jsonb DEFAULT '[]'::jsonb,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_subscriber_id_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."subscribers"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_email_intent_id_email_intents_id_fk" FOREIGN KEY ("email_intent_id") REFERENCES "public"."email_intents"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "migration_invitations" ADD CONSTRAINT "migration_invitations_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "migration_invitations_site_idx" ON "migration_invitations" ("site_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_publication_id_idx" ON "migration_invitations" ("publication_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_space_id_idx" ON "migration_invitations" ("space_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_owner_id_idx" ON "migration_invitations" ("owner_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_migration_project_id_idx" ON "migration_invitations" ("migration_project_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_contact_id_idx" ON "migration_invitations" ("contact_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_subscriber_id_idx" ON "migration_invitations" ("subscriber_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_email_hash_idx" ON "migration_invitations" ("email_hash");
    CREATE UNIQUE INDEX IF NOT EXISTS "migration_invitations_token_hash_idx" ON "migration_invitations" ("token_hash");
    CREATE INDEX IF NOT EXISTS "migration_invitations_email_intent_id_idx" ON "migration_invitations" ("email_intent_id");
    CREATE INDEX IF NOT EXISTS "migration_invitations_approved_by_id_idx" ON "migration_invitations" ("approved_by_id");
    CREATE UNIQUE INDEX IF NOT EXISTS "migration_invitations_site_project_email_idx" ON "migration_invitations" ("site_id", "migration_project_id", "email_hash");
    CREATE INDEX IF NOT EXISTS "migration_invitations_updated_at_idx" ON "migration_invitations" ("updated_at");
    CREATE INDEX IF NOT EXISTS "migration_invitations_created_at_idx" ON "migration_invitations" ("created_at");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "migration_invitations_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_migration_invitations_fk" FOREIGN KEY ("migration_invitations_id") REFERENCES "public"."migration_invitations"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_migration_invitations_id_idx" ON "payload_locked_documents_rels" ("migration_invitations_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "migration_invitations_id";
  `)
  await db.execute(sql`
    DROP TABLE IF EXISTS "migration_invitations";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_migration_invitations_status";
  `)
}
