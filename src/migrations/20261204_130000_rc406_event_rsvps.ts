import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-06 WS-5: Events (#18) RSVP storage.
 *
 * Raw-SQL side table in the RC4-05 community pattern (hand-managed
 * tables beside the Payload collections). Until this pass Events had
 * no RSVP at all — only an external `registrationUrl` — and the
 * collection's `capacity` field (already present on `events`) was
 * validated but never enforced. `event_rsvps` is the record the RSVP
 * service (src/modules/events/rsvps.ts) enforces capacity against.
 *
 * Identity model: member-only. `member_id` is NOT NULL — an RSVP is
 * an entitlement-bearing claim on a seat, so it needs the stable
 * member identity the entitlement check and the
 * one-active-registration-per-member rule key on. There are no guest
 * RSVPs in this pass.
 *
 * `idempotency_key` is unique so a retried register can never create
 * a second row; a partial unique index additionally guarantees at
 * most one non-cancelled RSVP per (event, member).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "event_rsvps" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "event_id" uuid NOT NULL REFERENCES "events"("id") ON DELETE CASCADE,
      "site_id" uuid NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
      "member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "status" varchar(16) NOT NULL DEFAULT 'confirmed'
        CHECK ("status" IN ('confirmed', 'cancelled', 'waitlisted')),
      "idempotency_key" varchar(255) NOT NULL,
      "created_at" timestamp with time zone DEFAULT now(),
      "updated_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_event_rsvps_idempotency"
      ON "event_rsvps" ("idempotency_key");
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_event_rsvps_one_active_per_member"
      ON "event_rsvps" ("event_id", "member_id") WHERE "status" <> 'cancelled';
    CREATE INDEX IF NOT EXISTS "idx_event_rsvps_event_status"
      ON "event_rsvps" ("event_id", "status", "created_at");
    CREATE INDEX IF NOT EXISTS "idx_event_rsvps_site_member"
      ON "event_rsvps" ("site_id", "member_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS "event_rsvps";
  `)
}
