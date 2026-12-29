import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A06: Extension Center columns on extension_records —
 * the operator configuration validated against the manifest's
 * configSchema (configure action) and the last completed export stamp
 * that gates export-policy uninstalls. Hand-written in the house style
 * and idempotent: the fresh-migration verifier runs every migration
 * twice. Existing rows keep NULL export stamps and pick up the config
 * default; the lifecycle hydrates either as empty config / no export.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "config" jsonb DEFAULT '{}'::jsonb;
ALTER TABLE "extension_records" ADD COLUMN IF NOT EXISTS "last_export_at" timestamp(3) with time zone;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "last_export_at";
ALTER TABLE "extension_records" DROP COLUMN IF EXISTS "config";
  `)
}
