import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-06 WS-4: Interviews (#17) consent enforcement storage.
 *
 * One additive nullable JSON column on `interviews` holding the guest
 * consent attestations captured by createInterviewCapture
 * (Array<{ guestRef, consentGrantedAt, consentMethod, consentScope?,
 * releaseUrl? }>). Existing rows read as "no consent on file", which
 * the publish gate and export backstop correctly treat as fail-closed.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "interviews" ADD COLUMN IF NOT EXISTS "guest_consent" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "interviews" DROP COLUMN IF EXISTS "guest_consent";
  `)
}
