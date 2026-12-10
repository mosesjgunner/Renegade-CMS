import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * HARD-06 data-integrity backstops (F6-5 + the F6-4 persistence field).
 *
 * F6-5: a named unique index on `donations.payment_intent_id`, the DB
 * backstop for donation dedupe. Donation ingestion dedupes by
 * paymentIntent at the application level (find-then-create with a
 * create-once race fallback), which is only safe while its one caller
 * is serialized; the unique index makes a second donation row for one
 * payment intent impossible for ANY caller. (The original SHOP-07
 * table creation already carried an inline UNIQUE on the column; this
 * index makes the guarantee explicit and named, and is a no-op where
 * it already effectively holds.)
 *
 * The upgrade FAILS LOUDLY when pre-existing duplicate rows are
 * found: money records are never silently deduplicated by a
 * migration. An operator must reconcile duplicates by hand first.
 *
 * F6-4: `payment_attempts.last_event_occurred_at`, the ordering
 * watermark the payment reducer persists beside
 * `last_provider_sequence` so out-of-order events from providers
 * without sequence numbers cannot move a terminal state backwards.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM "donations"
        GROUP BY "payment_intent_id"
        HAVING COUNT(*) > 1
      ) THEN
        RAISE EXCEPTION 'HARD-06 F6-5: duplicate donations rows share one payment_intent_id; reconcile the duplicates manually before applying this migration. Money records are never silently deduplicated.';
      END IF;
    END $$;
    CREATE UNIQUE INDEX IF NOT EXISTS "donations_payment_intent_unique_idx"
      ON "donations" ("payment_intent_id");
    ALTER TABLE "payment_attempts"
      ADD COLUMN IF NOT EXISTS "last_event_occurred_at" timestamptz;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payment_attempts" DROP COLUMN IF EXISTS "last_event_occurred_at";
    DROP INDEX IF EXISTS "donations_payment_intent_unique_idx";
  `)
}
