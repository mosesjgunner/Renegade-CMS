import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-08 — AI assistance for the operations inbox (charter §7
 * SOI-08; gate A27; scope adopted 2026-12-23).
 *
 * Schema changes, all additive:
 * 1. `social_inbox_ai_suggestions` — proposals a human accepts
 *    or dismisses: reply drafts (`body`) and triage assessments
 *    (`suggestion` JSON), each marked with its `source` (`ai` for
 *    the gateway path, `local` for the deterministic fallback).
 *    Accepting never sends and never mutates the conversation;
 *    outbound stays on the SOI-03 action-intent family.
 * 2. `social_inbox_settings.ai_assist` — the site owner's
 *    AI-assist configuration JSON. OWNER-APPROVALS Q6 as adopted:
 *    private (direct) conversation content goes to an external
 *    model only when the owner explicitly sets
 *    `privateContentExternal: true` here. `social_inbox_settings`
 *    is a SOI-05 (post-baseline) collection, so this column is
 *    not a baseline-column addition and no
 *    verify-upgrade-migration sentinel covers it.
 *
 * No new payload_jobs slugs (assist is synchronous and
 * request-scoped), and no baseline collection gains a column.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbox_ai_suggestions_kind" AS ENUM('reply-draft', 'triage');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbox_ai_suggestions_status" AS ENUM('pending', 'accepted', 'dismissed');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbox_ai_suggestions_source" AS ENUM('ai', 'local');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbox_ai_suggestions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "conversation_id" uuid NOT NULL,
      "kind" "public"."enum_social_inbox_ai_suggestions_kind" NOT NULL,
      "status" "public"."enum_social_inbox_ai_suggestions_status" DEFAULT 'pending' NOT NULL,
      "body" varchar,
      "suggestion" jsonb,
      "source" "public"."enum_social_inbox_ai_suggestions_source" NOT NULL,
      "provider_key" varchar,
      "model" varchar,
      "audit_id" varchar NOT NULL,
      "usage" jsonb,
      "created_by_id" uuid NOT NULL,
      "decided_by_id" uuid,
      "decided_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "social_inbox_ai_suggestions" ADD CONSTRAINT "social_inbox_ai_suggestions_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_site_id_idx" ON "social_inbox_ai_suggestions" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_publication_id_idx" ON "social_inbox_ai_suggestions" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_space_id_idx" ON "social_inbox_ai_suggestions" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_owner_id_idx" ON "social_inbox_ai_suggestions" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_conversation_id_idx" ON "social_inbox_ai_suggestions" ("conversation_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_kind_idx" ON "social_inbox_ai_suggestions" ("kind");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_status_idx" ON "social_inbox_ai_suggestions" ("status");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_source_idx" ON "social_inbox_ai_suggestions" ("source");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_audit_id_idx" ON "social_inbox_ai_suggestions" ("audit_id");
    CREATE INDEX IF NOT EXISTS "social_inbox_ai_suggestions_created_by_id_idx" ON "social_inbox_ai_suggestions" ("created_by_id");
  `)
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbox_ai_suggestions_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbox_ai_suggestions_fk" FOREIGN KEY ("social_inbox_ai_suggestions_id") REFERENCES "public"."social_inbox_ai_suggestions"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbox_ai_suggestions_id_idx" ON "payload_locked_documents_rels" ("social_inbox_ai_suggestions_id");`,
  )
  await db.execute(sql`
    ALTER TABLE "social_inbox_settings" ADD COLUMN IF NOT EXISTS "ai_assist" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "social_inbox_settings" DROP COLUMN IF EXISTS "ai_assist";
  `)
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbox_ai_suggestions_id";`,
  )
  await db.execute(sql`
    DROP TABLE IF EXISTS "social_inbox_ai_suggestions";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "public"."enum_social_inbox_ai_suggestions_source";
    DROP TYPE IF EXISTS "public"."enum_social_inbox_ai_suggestions_status";
    DROP TYPE IF EXISTS "public"."enum_social_inbox_ai_suggestions_kind";
  `)
}
