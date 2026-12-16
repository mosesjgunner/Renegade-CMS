import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-13A: assisted transport for X (and the bounded manual work
 * surface the SOI-01 contracts froze).
 *
 * What genuinely did not exist (SOI-01 BASELINE rows 32/36 + the
 * SOI-13A spec):
 * 1. On `social_accounts`: the per-account delivery transport
 *    preference (`assisted` default), the direct-api budget posture
 *    and the explicit direct-api consent stamp. Assisted routing
 *    reads only these columns — never the credential envelope.
 * 2. On `social_queue_items`: the assisted session projection
 *    (state, share package, action log) — minimal metadata on the
 *    existing handoff record, per spec 13A.3.
 * 3. `social_work_items` — manually captured inbound work on the
 *    SOI-01 CONTRACTS §4 pattern (link + local notes + provenance;
 *    no fetched remote content, no member creation).
 * 4. `social_saved_queries` — saved listening launchers (13A.5).
 * 5. `social_api_spend` — the CONTRACTS §9 budget ledger in its
 *    minimal form: per-account direct-api estimates/settlements with
 *    a unique intent key so a retry can never double-spend.
 *
 * All changes are additive and follow the ACQ-01A migration shape.
 * `down` drops exactly what `up` creates.
 */
const NETWORKS = `'activitypub', 'mastodon', 'bluesky', 'x', 'threads', 'facebook', 'instagram', 'linkedin', 'youtube', 'tiktok', 'pinterest', 'telegram', 'discord', 'manual'`

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_accounts_delivery_transport" AS ENUM('assisted', 'direct-api', 'managed-api');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "delivery_transport" "public"."enum_social_accounts_delivery_transport" DEFAULT 'assisted' NOT NULL;`,
  )
  await db.execute(
    sql`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "transport_budget" jsonb;`,
  )
  await db.execute(
    sql`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "direct_consent_at" timestamp(3) with time zone;`,
  )
  await db.execute(
    sql`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "direct_consent_by_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_direct_consent_by_id_users_id_fk" FOREIGN KEY ("direct_consent_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_accounts_direct_consent_by_idx" ON "social_accounts" ("direct_consent_by_id");`,
  )
  await db.execute(sql`ALTER TABLE "social_queue_items" ADD COLUMN IF NOT EXISTS "assisted" jsonb;`)

  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_kind" AS ENUM('captured-post', 'reply-task');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_network" AS ENUM(${sql.raw(NETWORKS)});
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_status" AS ENUM('new', 'assigned', 'open', 'pending', 'snoozed', 'resolved');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_priority" AS ENUM('low', 'normal', 'high');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_provenance" AS ENUM('manual-capture');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_work_items_evidence_level" AS ENUM('operator-reported');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_work_items" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid,
      "campaign_id" uuid,
      "kind" "public"."enum_social_work_items_kind" DEFAULT 'captured-post' NOT NULL,
      "network" "public"."enum_social_work_items_network" DEFAULT 'x' NOT NULL,
      "source_url" varchar NOT NULL,
      "remote_id" varchar,
      "intended_handle" varchar,
      "status" "public"."enum_social_work_items_status" DEFAULT 'new' NOT NULL,
      "assignee_id" uuid,
      "priority" "public"."enum_social_work_items_priority" DEFAULT 'normal' NOT NULL,
      "snoozed_until" timestamp(3) with time zone,
      "operator_note" varchar,
      "reply_draft" varchar,
      "dedupe_key" varchar NOT NULL,
      "provenance" "public"."enum_social_work_items_provenance" DEFAULT 'manual-capture' NOT NULL,
      "evidence_level" "public"."enum_social_work_items_evidence_level" DEFAULT 'operator-reported' NOT NULL,
      "captured_by_id" uuid,
      "resolved_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_work_items" ADD CONSTRAINT "social_work_items_captured_by_id_users_id_fk" FOREIGN KEY ("captured_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_site_idx" ON "social_work_items" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_publication_idx" ON "social_work_items" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_space_idx" ON "social_work_items" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_owner_idx" ON "social_work_items" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_account_idx" ON "social_work_items" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_campaign_idx" ON "social_work_items" ("campaign_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_remote_id_idx" ON "social_work_items" ("remote_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_assignee_idx" ON "social_work_items" ("assignee_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_work_items_dedupe_key_idx" ON "social_work_items" ("dedupe_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_updated_at_idx" ON "social_work_items" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_work_items_created_at_idx" ON "social_work_items" ("created_at");`,
  )

  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_saved_queries_kind" AS ENUM('mentions', 'account-replies', 'brand-phrase', 'topic', 'list', 'profile');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_saved_queries_network" AS ENUM(${sql.raw(NETWORKS)});
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_saved_queries" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid,
      "label" varchar NOT NULL,
      "network" "public"."enum_social_saved_queries_network" DEFAULT 'x' NOT NULL,
      "kind" "public"."enum_social_saved_queries_kind" DEFAULT 'brand-phrase' NOT NULL,
      "query" varchar NOT NULL,
      "cadence" varchar,
      "operator_notes" varchar,
      "last_opened_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_queries" ADD CONSTRAINT "social_saved_queries_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_queries" ADD CONSTRAINT "social_saved_queries_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_queries" ADD CONSTRAINT "social_saved_queries_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_queries" ADD CONSTRAINT "social_saved_queries_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_queries" ADD CONSTRAINT "social_saved_queries_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_site_idx" ON "social_saved_queries" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_publication_idx" ON "social_saved_queries" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_space_idx" ON "social_saved_queries" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_owner_idx" ON "social_saved_queries" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_account_idx" ON "social_saved_queries" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_updated_at_idx" ON "social_saved_queries" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_queries_created_at_idx" ON "social_saved_queries" ("created_at");`,
  )

  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_api_spend_network" AS ENUM(${sql.raw(NETWORKS)});
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_api_spend_action_category" AS ENUM('post', 'link-post', 'read', 'search', 'other');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_api_spend_transport" AS ENUM('direct-api');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_api_spend_status" AS ENUM('reserved', 'settled', 'unknown', 'waived');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_api_spend" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "network" "public"."enum_social_api_spend_network" DEFAULT 'x' NOT NULL,
      "action_category" "public"."enum_social_api_spend_action_category" NOT NULL,
      "transport" "public"."enum_social_api_spend_transport" DEFAULT 'direct-api' NOT NULL,
      "intent_key" varchar NOT NULL,
      "estimated_usd" numeric NOT NULL,
      "actual_usd" numeric,
      "status" "public"."enum_social_api_spend_status" DEFAULT 'reserved' NOT NULL,
      "pricing_as_of" varchar,
      "note" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_api_spend" ADD CONSTRAINT "social_api_spend_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_api_spend" ADD CONSTRAINT "social_api_spend_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_api_spend" ADD CONSTRAINT "social_api_spend_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_api_spend" ADD CONSTRAINT "social_api_spend_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_api_spend" ADD CONSTRAINT "social_api_spend_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_site_idx" ON "social_api_spend" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_publication_idx" ON "social_api_spend" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_space_idx" ON "social_api_spend" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_owner_idx" ON "social_api_spend" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_account_idx" ON "social_api_spend" ("account_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_api_spend_intent_key_idx" ON "social_api_spend" ("intent_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_updated_at_idx" ON "social_api_spend" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_api_spend_created_at_idx" ON "social_api_spend" ("created_at");`,
  )

  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_work_items_id" uuid;`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_saved_queries_id" uuid;`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_api_spend_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_work_items_fk" FOREIGN KEY ("social_work_items_id") REFERENCES "public"."social_work_items"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_saved_queries_fk" FOREIGN KEY ("social_saved_queries_id") REFERENCES "public"."social_saved_queries"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_api_spend_fk" FOREIGN KEY ("social_api_spend_id") REFERENCES "public"."social_api_spend"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_work_items_id_idx" ON "payload_locked_documents_rels" ("social_work_items_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_saved_queries_id_idx" ON "payload_locked_documents_rels" ("social_saved_queries_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_api_spend_id_idx" ON "payload_locked_documents_rels" ("social_api_spend_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`DROP INDEX IF EXISTS "payload_locked_documents_rels_social_api_spend_id_idx";`,
  )
  await db.execute(
    sql`DROP INDEX IF EXISTS "payload_locked_documents_rels_social_saved_queries_id_idx";`,
  )
  await db.execute(
    sql`DROP INDEX IF EXISTS "payload_locked_documents_rels_social_work_items_id_idx";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_social_api_spend_fk";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_social_saved_queries_fk";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_social_work_items_fk";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_api_spend_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_saved_queries_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_work_items_id";`,
  )
  await db.execute(sql`DROP TABLE IF EXISTS "social_api_spend";`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_saved_queries";`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_work_items";`)
  await db.execute(sql`ALTER TABLE "social_queue_items" DROP COLUMN IF EXISTS "assisted";`)
  await db.execute(sql`DROP INDEX IF EXISTS "social_accounts_direct_consent_by_idx";`)
  await db.execute(
    sql`ALTER TABLE "social_accounts" DROP CONSTRAINT IF EXISTS "social_accounts_direct_consent_by_id_users_id_fk";`,
  )
  await db.execute(sql`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "direct_consent_by_id";`)
  await db.execute(sql`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "direct_consent_at";`)
  await db.execute(sql`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "transport_budget";`)
  await db.execute(sql`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "delivery_transport";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_api_spend_status";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_api_spend_transport";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_api_spend_action_category";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_api_spend_network";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_saved_queries_network";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_saved_queries_kind";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_evidence_level";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_provenance";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_priority";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_status";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_network";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_work_items_kind";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_accounts_delivery_transport";`)
}
