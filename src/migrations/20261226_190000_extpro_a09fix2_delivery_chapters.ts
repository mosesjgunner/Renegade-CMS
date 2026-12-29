import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A09-fix-2: the closed dead-letter chapters on
 * extension_commerce_deliveries. An operator re-drive of a
 * dead-lettered delivery closes the chapter that dead-lettered
 * into this jsonb history (attempts + diagnosis preserved on the
 * record) and reopens the row as pending with a fresh retry
 * budget — a new chapter, not an erasure. Hand-written in the
 * house style and idempotent: the fresh-migration verifier runs
 * every migration twice. Existing rows keep NULL, which the store
 * reads as an empty history.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_commerce_deliveries" ADD COLUMN IF NOT EXISTS "chapters" jsonb DEFAULT '[]'::jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_commerce_deliveries" DROP COLUMN IF EXISTS "chapters";
  `)
}
