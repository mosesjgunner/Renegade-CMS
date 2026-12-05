import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-09: POD carrier tracking persistence.
 *
 * Normalized POD shipped/delivered events carry carrier, tracking number and
 * a sanitized tracking URL, but `pod_jobs` had no columns for them — the
 * values survived only inside audit-trail JSON, and the buyer-facing shipment
 * view read a `trackingSource` field that never existed, so buyers always saw
 * null tracking. These additive columns hold the freshest tracking reported
 * by the provider; `shipped_at` records when the provider reported shipment.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "pod_jobs" ADD COLUMN IF NOT EXISTS "tracking_carrier" text;
    ALTER TABLE "pod_jobs" ADD COLUMN IF NOT EXISTS "tracking_number" text;
    ALTER TABLE "pod_jobs" ADD COLUMN IF NOT EXISTS "tracking_url" text;
    ALTER TABLE "pod_jobs" ADD COLUMN IF NOT EXISTS "shipped_at" timestamptz;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "pod_jobs" DROP COLUMN IF EXISTS "shipped_at";
    ALTER TABLE "pod_jobs" DROP COLUMN IF EXISTS "tracking_url";
    ALTER TABLE "pod_jobs" DROP COLUMN IF EXISTS "tracking_number";
    ALTER TABLE "pod_jobs" DROP COLUMN IF EXISTS "tracking_carrier";
  `)
}
