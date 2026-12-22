import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-06 — publishing parity, calendar, agency workspace
 * (pre-clear adopted as written 2026-12-21; charter A20–A22).
 *
 * Schema changes, all additive:
 * 1. `social_queue_items` gains the evergreen end conditions
 *    (`recurrence_stop_at`, `recurrence_max_occurrences`): a
 *    recurring series carries a stop date or a max occurrence
 *    count, checked when the publish path spawns the next
 *    occurrence. Nothing repeats forever by default.
 * 2. `social_network_variants` gains the approval binding
 *    snapshot (`approved_account_id`, `approved_placement`): an
 *    approval binds content hash + target + visibility, and the
 *    executor/schedule paths compare the live record against
 *    this snapshot before any send.
 * 3. `social_accounts` gains `queue_slots` (jsonb): the
 *    account's weekly posting slots for next-slot scheduling,
 *    resolved DST-correctly in the account's timezone.
 * 4. `social_account_groups` — named composer destination sets
 *    (hasMany accounts through the standard rels table).
 * 5. `social_review_comments` — staff revision comments on a
 *    draft under review (approval-chain furniture; team mode).
 *
 * The altered collections all existed at the frozen
 * 20260914_110000 baseline; their verify-upgrade-migration
 * sentinels already seed baseline-only columns via raw
 * insertRow (the SOI-13A / RC3-16 pattern), so the upgrade
 * harness exercises these ALTERs against baseline-shaped rows
 * unchanged. The two new collections are post-baseline, so no
 * sentinel covers them.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "social_queue_items" ADD COLUMN IF NOT EXISTS "recurrence_stop_at" timestamp(3) with time zone;
    ALTER TABLE "social_queue_items" ADD COLUMN IF NOT EXISTS "recurrence_max_occurrences" numeric;
    ALTER TABLE "social_network_variants" ADD COLUMN IF NOT EXISTS "approved_account_id" varchar;
    ALTER TABLE "social_network_variants" ADD COLUMN IF NOT EXISTS "approved_placement" varchar;
    ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "queue_slots" jsonb;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_account_groups" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "label" varchar NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_account_groups_rels" (
      "id" serial PRIMARY KEY NOT NULL,
      "order" integer,
      "parent_id" uuid NOT NULL,
      "path" varchar NOT NULL,
      "social_accounts_id" uuid
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_review_comments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "draft_id" uuid NOT NULL,
      "variant_id" uuid,
      "author_id" uuid NOT NULL,
      "body" varchar NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups" ADD CONSTRAINT "social_account_groups_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups" ADD CONSTRAINT "social_account_groups_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups" ADD CONSTRAINT "social_account_groups_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups" ADD CONSTRAINT "social_account_groups_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups_rels" ADD CONSTRAINT "social_account_groups_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."social_account_groups"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_account_groups_rels" ADD CONSTRAINT "social_account_groups_rels_social_accounts_fk" FOREIGN KEY ("social_accounts_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_draft_id_social_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."social_drafts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_variant_id_social_network_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."social_network_variants"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_review_comments" ADD CONSTRAINT "social_review_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "social_account_groups_site_id_idx" ON "social_account_groups" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_account_groups_publication_id_idx" ON "social_account_groups" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_account_groups_space_id_idx" ON "social_account_groups" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_account_groups_owner_id_idx" ON "social_account_groups" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_account_groups_label_idx" ON "social_account_groups" ("label");
    CREATE INDEX IF NOT EXISTS "social_account_groups_created_at_idx" ON "social_account_groups" ("created_at");
    CREATE INDEX IF NOT EXISTS "social_account_groups_updated_at_idx" ON "social_account_groups" ("updated_at");
    CREATE INDEX IF NOT EXISTS "social_account_groups_rels_order_idx" ON "social_account_groups_rels" ("order");
    CREATE INDEX IF NOT EXISTS "social_account_groups_rels_parent_idx" ON "social_account_groups_rels" ("parent_id");
    CREATE INDEX IF NOT EXISTS "social_account_groups_rels_path_idx" ON "social_account_groups_rels" ("path");
    CREATE INDEX IF NOT EXISTS "social_account_groups_rels_social_accounts_id_idx" ON "social_account_groups_rels" ("social_accounts_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_site_id_idx" ON "social_review_comments" ("site_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_publication_id_idx" ON "social_review_comments" ("publication_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_space_id_idx" ON "social_review_comments" ("space_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_owner_id_idx" ON "social_review_comments" ("owner_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_draft_id_idx" ON "social_review_comments" ("draft_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_variant_id_idx" ON "social_review_comments" ("variant_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_author_id_idx" ON "social_review_comments" ("author_id");
    CREATE INDEX IF NOT EXISTS "social_review_comments_created_at_idx" ON "social_review_comments" ("created_at");
    CREATE INDEX IF NOT EXISTS "social_review_comments_updated_at_idx" ON "social_review_comments" ("updated_at");
  `)
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_account_groups_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_account_groups_fk" FOREIGN KEY ("social_account_groups_id") REFERENCES "public"."social_account_groups"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_account_groups_id_idx" ON "payload_locked_documents_rels" ("social_account_groups_id");`,
  )
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_review_comments_id" uuid;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_review_comments_fk" FOREIGN KEY ("social_review_comments_id") REFERENCES "public"."social_review_comments"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_review_comments_id_idx" ON "payload_locked_documents_rels" ("social_review_comments_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_review_comments_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_account_groups_id";
  `)
  await db.execute(sql`DROP TABLE IF EXISTS "social_review_comments" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_account_groups_rels" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_account_groups" CASCADE;`)
  await db.execute(sql`
    ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "queue_slots";
    ALTER TABLE "social_network_variants" DROP COLUMN IF EXISTS "approved_placement";
    ALTER TABLE "social_network_variants" DROP COLUMN IF EXISTS "approved_account_id";
    ALTER TABLE "social_queue_items" DROP COLUMN IF EXISTS "recurrence_max_occurrences";
    ALTER TABLE "social_queue_items" DROP COLUMN IF EXISTS "recurrence_stop_at";
  `)
}
