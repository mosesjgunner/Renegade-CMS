import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-05: unified operations inbox and team workflows
 * (charter §7 SOI-05; acceptance A16–A19; pre-clear defaults
 * adopted 2026-12-18).
 *
 * What genuinely did not exist (SOI-01 BASELINE rows 32–33: no
 * inbox records, no UI):
 * 1. `social_inbox_read_states` — per-staff unread state: unread
 *    is per operator and distinct from the team's unresolved
 *    state (A18). Unique per (user, conversation).
 * 2. `social_saved_replies` — saved replies and per-staff
 *    signatures (kind). AI drafts are not stored here; response
 *    generation arrives after SOI-08 by charter sequencing.
 * 3. `social_inbox_views` — saved filter views, private to their
 *    owner unless shared. A view only stores filters; the inbox
 *    service re-applies grant scoping on every read.
 * 4. `social_inbox_settings` — one row per site holding the team
 *    furniture (business hours, SLA policy, routing, escalation)
 *    behind `team_features_enabled`, default off (pre-clear #1:
 *    built whole, hidden until an install turns it on).
 * 5. `social_inbox_audit` — the append-only staff action audit.
 * Plus `social_conversations.snoozed_until`: the snooze deadline
 * for the queue lifecycle. `social_conversations` is a SOI-02
 * collection (created 2026-12-17, after the frozen baseline), so
 * no verify-upgrade-migration sentinel covers it and the column
 * add is a plain additive change.
 *
 * All five stores are NEW collections; the only altered table is
 * the post-baseline `social_conversations`. All changes are
 * additive and follow the SOI-02 migration shape. `down` drops
 * exactly what `up` creates.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "social_conversations" ADD COLUMN IF NOT EXISTS "snoozed_until" timestamp(3) with time zone;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_saved_replies_kind" AS ENUM('reply', 'signature');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbox_read_states" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "user_id" uuid NOT NULL,
      "conversation_id" uuid NOT NULL,
      "read_through_at" timestamp(3) with time zone,
      "marked_unread" boolean DEFAULT false,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_saved_replies" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "kind" "public"."enum_social_saved_replies_kind" DEFAULT 'reply' NOT NULL,
      "title" varchar NOT NULL,
      "body" varchar NOT NULL,
      "account_id" uuid,
      "created_by_id" uuid NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbox_views" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "name" varchar NOT NULL,
      "filters" jsonb NOT NULL,
      "created_by_id" uuid NOT NULL,
      "shared" boolean DEFAULT false,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbox_settings" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "team_features_enabled" boolean DEFAULT false,
      "business_hours" jsonb,
      "sla_policy" jsonb,
      "routing" jsonb,
      "escalation" jsonb,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbox_audit" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "conversation_id" uuid,
      "actor_id" uuid NOT NULL,
      "action" varchar NOT NULL,
      "detail" jsonb,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_read_states" ADD CONSTRAINT "social_inbox_read_states_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_saved_replies" ADD CONSTRAINT "social_saved_replies_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_views" ADD CONSTRAINT "social_inbox_views_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_views" ADD CONSTRAINT "social_inbox_views_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_views" ADD CONSTRAINT "social_inbox_views_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_views" ADD CONSTRAINT "social_inbox_views_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_views" ADD CONSTRAINT "social_inbox_views_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_settings" ADD CONSTRAINT "social_inbox_settings_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_settings" ADD CONSTRAINT "social_inbox_settings_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_settings" ADD CONSTRAINT "social_inbox_settings_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_settings" ADD CONSTRAINT "social_inbox_settings_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbox_audit" ADD CONSTRAINT "social_inbox_audit_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_site_id_idx" ON "social_inbox_read_states" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_publication_id_idx" ON "social_inbox_read_states" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_space_id_idx" ON "social_inbox_read_states" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_owner_id_idx" ON "social_inbox_read_states" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_user_id_idx" ON "social_inbox_read_states" ("user_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_read_states_conversation_id_idx" ON "social_inbox_read_states" ("conversation_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_inbox_read_states_user_conversation_idx" ON "social_inbox_read_states" ("user_id", "conversation_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_site_id_idx" ON "social_saved_replies" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_publication_id_idx" ON "social_saved_replies" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_space_id_idx" ON "social_saved_replies" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_owner_id_idx" ON "social_saved_replies" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_account_id_idx" ON "social_saved_replies" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_saved_replies_created_by_id_idx" ON "social_saved_replies" ("created_by_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_views_site_id_idx" ON "social_inbox_views" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_views_publication_id_idx" ON "social_inbox_views" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_views_space_id_idx" ON "social_inbox_views" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_views_owner_id_idx" ON "social_inbox_views" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_views_created_by_id_idx" ON "social_inbox_views" ("created_by_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_inbox_settings_site_idx" ON "social_inbox_settings" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_settings_publication_id_idx" ON "social_inbox_settings" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_settings_space_id_idx" ON "social_inbox_settings" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_settings_owner_id_idx" ON "social_inbox_settings" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_site_id_idx" ON "social_inbox_audit" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_publication_id_idx" ON "social_inbox_audit" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_space_id_idx" ON "social_inbox_audit" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_owner_id_idx" ON "social_inbox_audit" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_conversation_id_idx" ON "social_inbox_audit" ("conversation_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_actor_id_idx" ON "social_inbox_audit" ("actor_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbox_audit_action_idx" ON "social_inbox_audit" ("action");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbox_read_states_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbox_read_states_fk" FOREIGN KEY ("social_inbox_read_states_id") REFERENCES "public"."social_inbox_read_states"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbox_read_states_id_idx" ON "payload_locked_documents_rels" ("social_inbox_read_states_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_saved_replies_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_saved_replies_fk" FOREIGN KEY ("social_saved_replies_id") REFERENCES "public"."social_saved_replies"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_saved_replies_id_idx" ON "payload_locked_documents_rels" ("social_saved_replies_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbox_views_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbox_views_fk" FOREIGN KEY ("social_inbox_views_id") REFERENCES "public"."social_inbox_views"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbox_views_id_idx" ON "payload_locked_documents_rels" ("social_inbox_views_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbox_settings_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbox_settings_fk" FOREIGN KEY ("social_inbox_settings_id") REFERENCES "public"."social_inbox_settings"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbox_settings_id_idx" ON "payload_locked_documents_rels" ("social_inbox_settings_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbox_audit_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbox_audit_fk" FOREIGN KEY ("social_inbox_audit_id") REFERENCES "public"."social_inbox_audit"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbox_audit_id_idx" ON "payload_locked_documents_rels" ("social_inbox_audit_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbox_audit_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbox_settings_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbox_views_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_saved_replies_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbox_read_states_id";`,
  )
  await db.execute(sql`DROP TABLE IF EXISTS "social_inbox_audit" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_inbox_settings" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_inbox_views" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_saved_replies" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_inbox_read_states" CASCADE;`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_saved_replies_kind";`)
  await db.execute(sql`ALTER TABLE "social_conversations" DROP COLUMN IF EXISTS "snoozed_until";`)
}
