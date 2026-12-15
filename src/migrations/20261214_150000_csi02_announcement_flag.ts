import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-02: the community announcement flag on discussions. An
 * announcement is a forum thread (kind 'thread') the operator has
 * designated as the site's announceable community item; the flag is
 * the only schema CSI-02 adds — author, visibility, moderation state
 * and the canonical path already live on the discussion, and the
 * first post carries the body. Mirrors the RC1 discussion-pins
 * migration shape.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE discussions ADD COLUMN IF NOT EXISTS announcement boolean DEFAULT false;`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`ALTER TABLE discussions DROP COLUMN IF EXISTS announcement;`)
}
