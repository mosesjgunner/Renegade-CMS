import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** Internal checkout state; never exposed as a Payload collection or public API. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS service_booking_holds (
      proposal_id uuid NOT NULL REFERENCES checkout_proposals(id) ON DELETE CASCADE,
      slot_id uuid NOT NULL REFERENCES service_slots(id) ON DELETE CASCADE,
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      seats integer NOT NULL CHECK (seats > 0),
      expires_at timestamptz NOT NULL,
      booking_id uuid UNIQUE REFERENCES service_bookings(id) ON DELETE RESTRICT,
      PRIMARY KEY (proposal_id, slot_id)
    );
    CREATE INDEX IF NOT EXISTS service_booking_holds_capacity_idx
      ON service_booking_holds(slot_id, expires_at) WHERE booking_id IS NULL;
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'Booking hold migration is additive; reconcile in-flight checkouts before removal.',
  )
}
