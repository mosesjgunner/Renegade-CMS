import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * AI-EDIT slice 1 (2026-12-28) — additive only. Registered last in
 * the migration chain (after `20261229_080000_app_builder_artifacts`
 * as of the 2026-12-31 re-lift onto main 9c026cdc).
 *
 * 1. `ai_edit_requests` — one owner edit request and its draft
 *    lifecycle (hash-bound approval, before-snapshot for undo,
 *    email-in confirmation hash). No baseline collection gains a
 *    column, so no verify-upgrade-migration sentinel is touched.
 * 2. `ai_edit_spend` — the per-call spend ledger (social §9 shape:
 *    unique intent key, reserved → settled/waived/unknown).
 * 3. Locked-document rel columns for both new collections.
 *
 * No new payload_jobs slugs (drafting is synchronous and
 * request-scoped).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_ai_edit_requests_source" AS ENUM('admin', 'email');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_ai_edit_requests_status" AS ENUM('awaiting-email-confirmation', 'draft', 'applied', 'declined', 'undone', 'no-provider', 'no-budget', 'rate-limited', 'failed');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_ai_edit_requests_kind" AS ENUM('update-content', 'create-content', 'swap-image');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      CREATE TYPE "public"."enum_ai_edit_spend_status" AS ENUM('reserved', 'settled', 'waived', 'unknown');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_edit_requests" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "connection_id" uuid,
      "prompt" varchar NOT NULL,
      "source" "public"."enum_ai_edit_requests_source" DEFAULT 'admin' NOT NULL,
      "status" "public"."enum_ai_edit_requests_status" DEFAULT 'draft' NOT NULL,
      "kind" "public"."enum_ai_edit_requests_kind",
      "target_collection" varchar DEFAULT 'content' NOT NULL,
      "target_id" varchar,
      "target_updated_at" timestamp(3) with time zone,
      "proposal" jsonb,
      "before" jsonb,
      "draft_hash" varchar,
      "email_sender" varchar,
      "confirmation_token_hash" varchar,
      "confirmation_expires_at" timestamp(3) with time zone,
      "usage" jsonb,
      "audit_id" varchar NOT NULL,
      "failure_code" varchar,
      "requested_by_id" uuid,
      "decided_by_id" uuid,
      "decided_at" timestamp(3) with time zone,
      "undone_by_id" uuid,
      "undone_at" timestamp(3) with time zone,
      "created_content_id" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "ai_edit_spend" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "connection_id" uuid,
      "request_id" uuid,
      "intent_key" varchar NOT NULL,
      "estimated_usd" numeric DEFAULT 0 NOT NULL,
      "actual_usd" numeric,
      "status" "public"."enum_ai_edit_spend_status" DEFAULT 'reserved' NOT NULL,
      "note" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "ai_edit_requests" ADD CONSTRAINT "ai_edit_requests_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_requests" ADD CONSTRAINT "ai_edit_requests_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_requests" ADD CONSTRAINT "ai_edit_requests_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_requests" ADD CONSTRAINT "ai_edit_requests_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_requests" ADD CONSTRAINT "ai_edit_requests_undone_by_id_users_id_fk" FOREIGN KEY ("undone_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_spend" ADD CONSTRAINT "ai_edit_spend_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_spend" ADD CONSTRAINT "ai_edit_spend_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "ai_edit_spend" ADD CONSTRAINT "ai_edit_spend_request_id_ai_edit_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."ai_edit_requests"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_edit_requests_site_id_idx" ON "ai_edit_requests" ("site_id");
    CREATE INDEX IF NOT EXISTS "ai_edit_requests_connection_id_idx" ON "ai_edit_requests" ("connection_id");
    CREATE INDEX IF NOT EXISTS "ai_edit_requests_target_id_idx" ON "ai_edit_requests" ("target_id");
    CREATE INDEX IF NOT EXISTS "ai_edit_requests_draft_hash_idx" ON "ai_edit_requests" ("draft_hash");
    CREATE UNIQUE INDEX IF NOT EXISTS "ai_edit_spend_intent_key_idx" ON "ai_edit_spend" ("intent_key");
    CREATE INDEX IF NOT EXISTS "ai_edit_spend_site_id_idx" ON "ai_edit_spend" ("site_id");
    CREATE INDEX IF NOT EXISTS "ai_edit_spend_connection_id_idx" ON "ai_edit_spend" ("connection_id");
    CREATE INDEX IF NOT EXISTS "ai_edit_spend_request_id_idx" ON "ai_edit_spend" ("request_id");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "ai_edit_requests_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "ai_edit_spend_id" uuid;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_ai_edit_requests_fk" FOREIGN KEY ("ai_edit_requests_id") REFERENCES "public"."ai_edit_requests"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_ai_edit_spend_fk" FOREIGN KEY ("ai_edit_spend_id") REFERENCES "public"."ai_edit_spend"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_ai_edit_requests_id_idx" ON "payload_locked_documents_rels" ("ai_edit_requests_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_ai_edit_spend_id_idx" ON "payload_locked_documents_rels" ("ai_edit_spend_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "ai_edit_requests_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "ai_edit_spend_id";
    DROP TABLE IF EXISTS "ai_edit_spend";
    DROP TABLE IF EXISTS "ai_edit_requests";
    DROP TYPE IF EXISTS "public"."enum_ai_edit_spend_status";
    DROP TYPE IF EXISTS "public"."enum_ai_edit_requests_kind";
    DROP TYPE IF EXISTS "public"."enum_ai_edit_requests_status";
    DROP TYPE IF EXISTS "public"."enum_ai_edit_requests_source";
  `)
}
