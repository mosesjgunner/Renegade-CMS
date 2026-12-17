import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-02: durable inbound runtime and account verification
 * (SOI-01 CONTRACTS §§1–6; charter §7 SOI-02).
 *
 * What genuinely did not exist (SOI-01 BASELINE rows 28–32):
 * 1. `social_inbound_events` — the verified inbound envelope
 *    (CONTRACTS §2): durable receipt before ACK, two dedupe layers,
 *    verification provenance, bounded payload, retention expiry.
 * 2. `social_external_participants` — opaque provider-scoped actors
 *    (§3): never members, never auto-matched; explicit consented
 *    linking only.
 * 3. `social_conversations` + `social_interaction_items` — the
 *    projected thread and its items (§4), with version/tombstone
 *    handling so out-of-order edits/deletes converge.
 * 4. `social_action_intents` — the outbound action intent (§5) with
 *    the frozen state machine; replies never masquerade as posts.
 * 5. `social_sync_checkpoints` — per account + stream poll state
 *    (§6): cursor/watermark/overlap, lease, quota, coverage honesty.
 * Plus the four inbound job slugs in both jobs enums, and the
 * payload_locked_documents_rels columns every new collection needs.
 *
 * All six stores are NEW collections — no column is added to any
 * collection that existed at the frozen baseline, so the
 * verify-upgrade-migration sentinels are untouched. All changes are
 * additive and follow the ACQ-01C migration shape. `down` drops
 * exactly what `up` creates (the jobs enum values are additive-only,
 * per the CSI-05A precedent).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-project';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-project';
  `)
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-poll';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-poll';
  `)
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-poll-sweep';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-poll-sweep';
  `)
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-retention';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-inbound-retention';
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbound_events_transport" AS ENUM('webhook', 'poll');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbound_events_status" AS ENUM('received', 'projected', 'quarantined', 'failed', 'expired');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_inbound_events_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_inbound_events" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "transport" "public"."enum_social_inbound_events_transport" NOT NULL,
      "provider_event_key" varchar NOT NULL,
      "event_type" varchar NOT NULL,
      "stream" varchar,
      "remote_object_id" varchar,
      "verification" jsonb,
      "payload" jsonb,
      "status" "public"."enum_social_inbound_events_status" DEFAULT 'received' NOT NULL,
      "attempts" numeric DEFAULT 0,
      "last_error" jsonb,
      "remote_at" timestamp(3) with time zone,
      "expires_at" timestamp(3) with time zone,
      "retention_category" "public"."enum_social_inbound_events_retention_category" DEFAULT 'envelope' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbound_events" ADD CONSTRAINT "social_inbound_events_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbound_events" ADD CONSTRAINT "social_inbound_events_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbound_events" ADD CONSTRAINT "social_inbound_events_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbound_events" ADD CONSTRAINT "social_inbound_events_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_inbound_events" ADD CONSTRAINT "social_inbound_events_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_site_id_idx" ON "social_inbound_events" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_publication_id_idx" ON "social_inbound_events" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_space_id_idx" ON "social_inbound_events" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_owner_id_idx" ON "social_inbound_events" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_account_id_idx" ON "social_inbound_events" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_provider_event_key_idx" ON "social_inbound_events" ("provider_event_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_stream_idx" ON "social_inbound_events" ("stream");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_remote_object_id_idx" ON "social_inbound_events" ("remote_object_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_expires_at_idx" ON "social_inbound_events" ("expires_at");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_inbound_events_account_provider_event_key_idx" ON "social_inbound_events" ("account_id", "provider_event_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_updated_at_idx" ON "social_inbound_events" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_inbound_events_created_at_idx" ON "social_inbound_events" ("created_at");`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_external_participants_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_external_participants" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "provider_actor_id" varchar NOT NULL,
      "display_name" varchar,
      "handle" varchar,
      "profile_url" varchar,
      "linked_member_id" uuid,
      "link_provenance" jsonb,
      "retention_category" "public"."enum_social_external_participants_retention_category" DEFAULT 'interaction' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_external_participants" ADD CONSTRAINT "social_external_participants_linked_member_id_members_id_fk" FOREIGN KEY ("linked_member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_site_id_idx" ON "social_external_participants" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_publication_id_idx" ON "social_external_participants" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_space_id_idx" ON "social_external_participants" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_owner_id_idx" ON "social_external_participants" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_account_id_idx" ON "social_external_participants" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_provider_actor_id_idx" ON "social_external_participants" ("provider_actor_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_linked_member_id_idx" ON "social_external_participants" ("linked_member_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_external_participants_account_provider_actor_id_idx" ON "social_external_participants" ("account_id", "provider_actor_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_updated_at_idx" ON "social_external_participants" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_external_participants_created_at_idx" ON "social_external_participants" ("created_at");`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_conversations_channel_type" AS ENUM('public-comment', 'mention', 'direct', 'review', 'other');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_conversations_status" AS ENUM('new', 'assigned', 'open', 'pending', 'snoozed', 'resolved');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_conversations_priority" AS ENUM('low', 'normal', 'high');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_conversations_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_conversations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "canonical_key" varchar NOT NULL,
      "channel_type" "public"."enum_social_conversations_channel_type" NOT NULL,
      "thread_remote_id" varchar NOT NULL,
      "root_remote_id" varchar,
      "external_post_id" uuid,
      "remote_url" varchar,
      "status" "public"."enum_social_conversations_status" DEFAULT 'new' NOT NULL,
      "assignee_id" uuid,
      "team" varchar,
      "priority" "public"."enum_social_conversations_priority" DEFAULT 'normal' NOT NULL,
      "version" numeric DEFAULT 1,
      "last_inbound_at" timestamp(3) with time zone,
      "last_outbound_at" timestamp(3) with time zone,
      "policy_expires_at" timestamp(3) with time zone,
      "tags" jsonb,
      "resolution_reason" varchar,
      "retention_category" "public"."enum_social_conversations_retention_category" DEFAULT 'interaction' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_external_post_id_external_posts_id_fk" FOREIGN KEY ("external_post_id") REFERENCES "public"."external_posts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_conversations" ADD CONSTRAINT "social_conversations_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_site_id_idx" ON "social_conversations" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_publication_id_idx" ON "social_conversations" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_space_id_idx" ON "social_conversations" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_owner_id_idx" ON "social_conversations" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_account_id_idx" ON "social_conversations" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_thread_remote_id_idx" ON "social_conversations" ("thread_remote_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_root_remote_id_idx" ON "social_conversations" ("root_remote_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_external_post_id_idx" ON "social_conversations" ("external_post_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_assignee_id_idx" ON "social_conversations" ("assignee_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_conversations_canonical_key_idx" ON "social_conversations" ("canonical_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_updated_at_idx" ON "social_conversations" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_conversations_created_at_idx" ON "social_conversations" ("created_at");`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_interaction_items_direction" AS ENUM('inbound', 'outbound', 'note');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_interaction_items_visibility" AS ENUM('public', 'private');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_interaction_items_moderation_state" AS ENUM('clear', 'review', 'restricted', 'removed');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_interaction_items_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_interaction_items" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "conversation_id" uuid NOT NULL,
      "canonical_key" varchar NOT NULL,
      "direction" "public"."enum_social_interaction_items_direction" NOT NULL,
      "participant_id" uuid,
      "remote_id" varchar NOT NULL,
      "parent_remote_id" varchar,
      "body" varchar,
      "attachments" jsonb,
      "visibility" "public"."enum_social_interaction_items_visibility" DEFAULT 'public' NOT NULL,
      "moderation_state" "public"."enum_social_interaction_items_moderation_state" DEFAULT 'clear' NOT NULL,
      "deleted" boolean DEFAULT false,
      "tombstone" jsonb,
      "version" numeric DEFAULT 1,
      "remote_at" timestamp(3) with time zone NOT NULL,
      "receipt" jsonb,
      "retention_category" "public"."enum_social_interaction_items_retention_category" DEFAULT 'interaction' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_interaction_items" ADD CONSTRAINT "social_interaction_items_participant_id_social_external_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."social_external_participants"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_site_id_idx" ON "social_interaction_items" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_publication_id_idx" ON "social_interaction_items" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_space_id_idx" ON "social_interaction_items" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_owner_id_idx" ON "social_interaction_items" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_account_id_idx" ON "social_interaction_items" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_conversation_id_idx" ON "social_interaction_items" ("conversation_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_participant_id_idx" ON "social_interaction_items" ("participant_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_remote_id_idx" ON "social_interaction_items" ("remote_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_parent_remote_id_idx" ON "social_interaction_items" ("parent_remote_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_interaction_items_canonical_key_idx" ON "social_interaction_items" ("canonical_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_updated_at_idx" ON "social_interaction_items" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_interaction_items_created_at_idx" ON "social_interaction_items" ("created_at");`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_action_intents_operation" AS ENUM('reply-public', 'reply-private', 'direct-message', 'moderate-hide', 'moderate-delete', 'react');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_action_intents_state" AS ENUM('draft', 'approved', 'queued', 'sending', 'confirmed', 'failed', 'unknown', 'manual-handoff', 'canceled');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_action_intents_completion_kind" AS ENUM('provider-confirmed', 'operator-reported');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_action_intents_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_action_intents" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "conversation_id" uuid NOT NULL,
      "action_key" varchar NOT NULL,
      "operation" "public"."enum_social_action_intents_operation" NOT NULL,
      "content_hash" varchar NOT NULL,
      "content" jsonb,
      "actor_id" uuid NOT NULL,
      "conversation_version" numeric NOT NULL,
      "state" "public"."enum_social_action_intents_state" DEFAULT 'draft' NOT NULL,
      "preflight" jsonb,
      "attempts" jsonb,
      "receipt" jsonb,
      "completion_kind" "public"."enum_social_action_intents_completion_kind",
      "retention_category" "public"."enum_social_action_intents_retention_category" DEFAULT 'operational' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_conversation_id_social_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."social_conversations"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_action_intents" ADD CONSTRAINT "social_action_intents_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_site_id_idx" ON "social_action_intents" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_publication_id_idx" ON "social_action_intents" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_space_id_idx" ON "social_action_intents" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_owner_id_idx" ON "social_action_intents" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_account_id_idx" ON "social_action_intents" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_conversation_id_idx" ON "social_action_intents" ("conversation_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_actor_id_idx" ON "social_action_intents" ("actor_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_action_intents_action_key_idx" ON "social_action_intents" ("action_key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_updated_at_idx" ON "social_action_intents" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_action_intents_created_at_idx" ON "social_action_intents" ("created_at");`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_sync_checkpoints_status" AS ENUM('idle', 'running', 'backoff', 'stalled', 'disabled', 'revoked');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_sync_checkpoints_retention_category" AS ENUM('interaction', 'envelope', 'operational');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "social_sync_checkpoints" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "account_id" uuid NOT NULL,
      "stream" varchar NOT NULL,
      "cursor" varchar,
      "watermark_at" timestamp(3) with time zone,
      "overlap_seconds" numeric DEFAULT 300,
      "lease_owner" varchar,
      "lease_until" timestamp(3) with time zone,
      "next_run_at" timestamp(3) with time zone,
      "quota_state" jsonb,
      "backlog" numeric DEFAULT 0,
      "last_error" jsonb,
      "last_success_at" timestamp(3) with time zone,
      "last_complete_coverage_at" timestamp(3) with time zone,
      "status" "public"."enum_social_sync_checkpoints_status" DEFAULT 'idle' NOT NULL,
      "retention_category" "public"."enum_social_sync_checkpoints_retention_category" DEFAULT 'operational' NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_sync_checkpoints" ADD CONSTRAINT "social_sync_checkpoints_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_sync_checkpoints" ADD CONSTRAINT "social_sync_checkpoints_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_sync_checkpoints" ADD CONSTRAINT "social_sync_checkpoints_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_sync_checkpoints" ADD CONSTRAINT "social_sync_checkpoints_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "social_sync_checkpoints" ADD CONSTRAINT "social_sync_checkpoints_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_site_id_idx" ON "social_sync_checkpoints" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_publication_id_idx" ON "social_sync_checkpoints" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_space_id_idx" ON "social_sync_checkpoints" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_owner_id_idx" ON "social_sync_checkpoints" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_account_id_idx" ON "social_sync_checkpoints" ("account_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_next_run_at_idx" ON "social_sync_checkpoints" ("next_run_at");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "social_sync_checkpoints_account_stream_idx" ON "social_sync_checkpoints" ("account_id", "stream");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_updated_at_idx" ON "social_sync_checkpoints" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "social_sync_checkpoints_created_at_idx" ON "social_sync_checkpoints" ("created_at");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_inbound_events_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_inbound_events_fk" FOREIGN KEY ("social_inbound_events_id") REFERENCES "public"."social_inbound_events"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_inbound_events_id_idx" ON "payload_locked_documents_rels" ("social_inbound_events_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_external_participants_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_external_participants_fk" FOREIGN KEY ("social_external_participants_id") REFERENCES "public"."social_external_participants"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_external_participants_id_idx" ON "payload_locked_documents_rels" ("social_external_participants_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_conversations_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_conversations_fk" FOREIGN KEY ("social_conversations_id") REFERENCES "public"."social_conversations"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_conversations_id_idx" ON "payload_locked_documents_rels" ("social_conversations_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_interaction_items_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_interaction_items_fk" FOREIGN KEY ("social_interaction_items_id") REFERENCES "public"."social_interaction_items"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_interaction_items_id_idx" ON "payload_locked_documents_rels" ("social_interaction_items_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_action_intents_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_action_intents_fk" FOREIGN KEY ("social_action_intents_id") REFERENCES "public"."social_action_intents"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_action_intents_id_idx" ON "payload_locked_documents_rels" ("social_action_intents_id");`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "social_sync_checkpoints_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_social_sync_checkpoints_fk" FOREIGN KEY ("social_sync_checkpoints_id") REFERENCES "public"."social_sync_checkpoints"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_social_sync_checkpoints_id_idx" ON "payload_locked_documents_rels" ("social_sync_checkpoints_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_sync_checkpoints_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_action_intents_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_interaction_items_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_conversations_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_external_participants_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "social_inbound_events_id";`,
  )
  await db.execute(sql`DROP TABLE IF EXISTS "social_sync_checkpoints" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_action_intents" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_interaction_items" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_conversations" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_external_participants" CASCADE;`)
  await db.execute(sql`DROP TABLE IF EXISTS "social_inbound_events" CASCADE;`)
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_sync_checkpoints_retention_category";`,
  )
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_sync_checkpoints_status";`)
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_action_intents_retention_category";`,
  )
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_action_intents_completion_kind";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_action_intents_state";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_action_intents_operation";`)
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_interaction_items_retention_category";`,
  )
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_interaction_items_moderation_state";`,
  )
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_interaction_items_visibility";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_interaction_items_direction";`)
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_conversations_retention_category";`,
  )
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_conversations_priority";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_conversations_status";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_conversations_channel_type";`)
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_external_participants_retention_category";`,
  )
  await db.execute(
    sql`DROP TYPE IF EXISTS "public"."enum_social_inbound_events_retention_category";`,
  )
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_inbound_events_status";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_inbound_events_transport";`)
  // The four jobs enum values are additive-only: Postgres enum
  // values cannot be removed safely (CSI-05A precedent).
}
