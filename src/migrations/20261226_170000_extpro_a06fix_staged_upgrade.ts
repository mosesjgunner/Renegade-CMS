import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A06-fix: staged-upgrade columns on extension_records —
 * the recorded review of a staged successor candidate (candidate_review)
 * and the release the last upgrade replaced (previous_release), so the
 * operator route can bind a review to the staged digest, gate the
 * upgrade on it, and reconcile the record on rollback. Hand-written in
 * the house style and idempotent: the fresh-migration verifier runs
 * every migration twice. Existing rows keep NULLs; the lifecycle
 * hydrates either as "no candidate review recorded" / "no previous
 * release stashed".
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "candidate_review" jsonb;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "previous_release" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "previous_release";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "candidate_review";
  `)
}
