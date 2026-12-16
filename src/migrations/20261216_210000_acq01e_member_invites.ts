import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * ACQ-01E: member invites (charter §8; owner ruling 2026-12-16 —
 * separate random revocable invite token, never commerce referral
 * codes; invites are a different thing than the affiliate).
 *
 * Two NEW collections, no column added to any pre-existing
 * collection, so the verify-upgrade-migration sentinels are
 * untouched:
 * 1. `member_invites` — site-scoped invite links a member explicitly
 *    creates. Only the token hash is stored; aggregate visit/join
 *    counters only, no visitor or joiner identity on the row.
 * 2. `member_invite_joins` — the private dedupe ledger, unique on
 *    (invite, member), so a confirmed join counts exactly once and
 *    self-invites never count. Never reported row-level.
 *
 * Additive, SOI-13A/ACQ-01C shape. `down` drops exactly what `up`
 * creates.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_member_invites_status" AS ENUM('active', 'revoked');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "member_invites" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "inviter_id" uuid NOT NULL,
      "token_hash" varchar NOT NULL,
      "label" varchar,
      "landing_path" varchar DEFAULT '/' NOT NULL,
      "status" "public"."enum_member_invites_status" DEFAULT 'active' NOT NULL,
      "expires_at" timestamp(3) with time zone,
      "revoked_at" timestamp(3) with time zone,
      "visit_count" numeric DEFAULT 0,
      "join_count" numeric DEFAULT 0,
      "last_visit_at" timestamp(3) with time zone,
      "last_join_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "member_invites" ADD CONSTRAINT "member_invites_inviter_id_members_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invites_site_idx" ON "member_invites" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invites_inviter_idx" ON "member_invites" ("inviter_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "member_invites_token_hash_idx" ON "member_invites" ("token_hash");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invites_updated_at_idx" ON "member_invites" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invites_created_at_idx" ON "member_invites" ("created_at");`,
  )

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "member_invite_joins" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "invite_id" uuid NOT NULL,
      "member_id" uuid NOT NULL,
      "joined_at" timestamp(3) with time zone NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "member_invite_joins" ADD CONSTRAINT "member_invite_joins_invite_id_member_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."member_invites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "member_invite_joins" ADD CONSTRAINT "member_invite_joins_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invite_joins_invite_idx" ON "member_invite_joins" ("invite_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invite_joins_member_idx" ON "member_invite_joins" ("member_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "member_invite_joins_invite_member_idx" ON "member_invite_joins" ("invite_id", "member_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invite_joins_updated_at_idx" ON "member_invite_joins" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "member_invite_joins_created_at_idx" ON "member_invite_joins" ("created_at");`,
  )

  // Payload's locked-documents relation table gains one column per
  // registered collection (the SOI-13A pattern).
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "member_invites_id" uuid;`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "member_invite_joins_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_member_invites_fk" FOREIGN KEY ("member_invites_id") REFERENCES "public"."member_invites"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_member_invite_joins_fk" FOREIGN KEY ("member_invite_joins_id") REFERENCES "public"."member_invite_joins"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_member_invites_id_idx" ON "payload_locked_documents_rels" ("member_invites_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_member_invite_joins_id_idx" ON "payload_locked_documents_rels" ("member_invite_joins_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "member_invite_joins_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "member_invites_id";`,
  )
  await db.execute(sql`DROP TABLE IF EXISTS "member_invite_joins";`)
  await db.execute(sql`DROP TABLE IF EXISTS "member_invites";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_member_invites_status";`)
}
