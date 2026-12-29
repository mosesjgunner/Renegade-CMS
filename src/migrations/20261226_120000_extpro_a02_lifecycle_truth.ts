import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A02: lifecycle truth columns on extension_records —
 * candidate/approved manifest digests (the recorded review binds to the
 * approved digest), the review's reviewer and time, and the monotonic
 * generation used to fence activation. Hand-written in the house style
 * and idempotent: the fresh-migration verifier runs every migration
 * twice. Existing rows keep NULL digests and generation 0; the lifecycle
 * adopts legacy recorded reviews at hydrate time (A02).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "candidate_digest" character varying;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "approved_digest" character varying;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "reviewed_by" character varying;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp(3) with time zone;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "generation" numeric DEFAULT 0;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "generation";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "reviewed_at";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "reviewed_by";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "approved_digest";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "candidate_digest";
  `)
}
