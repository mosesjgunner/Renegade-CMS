import { sql, type SQL } from 'drizzle-orm'

type QueryRows = Promise<{ rows: Record<string, unknown>[] }>
type BookingTransaction = { execute(query: SQL): QueryRows }

type HoldKey = Readonly<{
  siteId: string
  proposalId: string
  slotId: string
  productId: string
}>

export class BookingHoldUnavailable extends Error {
  constructor() {
    super('This booking slot is no longer available for checkout.')
    this.name = 'BookingHoldUnavailable'
  }
}

/**
 * Reservation and settlement seams. Call only from an existing PostgreSQL
 * checkout transaction; effects must roll back with checkout or order creation.
 * For multiple seats/slots, callers must acquire slot locks in sorted ID order.
 */
export async function holdCheckoutSeats(
  tx: BookingTransaction,
  key: HoldKey,
  seats: number,
): Promise<void> {
  if (!Number.isSafeInteger(seats) || seats <= 0 || seats > 2147483647)
    throw new BookingHoldUnavailable()

  await lockSlot(tx, key)
  const result = await tx.execute(sql`
    INSERT INTO service_booking_holds (proposal_id, slot_id, site_id, product_id, seats, expires_at)
    SELECT p.id, s.id, s.site_id, s.product_id, ${seats}, p.expires_at
      FROM checkout_proposals p JOIN service_slots s ON s.site_id = p.site_id
     WHERE p.id = ${key.proposalId} AND p.site_id = ${key.siteId}
       AND p.state = 'active' AND p.expires_at > statement_timestamp()
       AND s.id = ${key.slotId} AND s.product_id = ${key.productId} AND s.status = 'open'
       AND s.starts_at > statement_timestamp()
       AND s.booked_count + ${seats} + (
         SELECT COALESCE(sum(h.seats), 0)
           FROM service_booking_holds h JOIN checkout_proposals owner ON owner.id = h.proposal_id
          WHERE h.slot_id = s.id AND h.proposal_id <> p.id AND h.booking_id IS NULL
            AND owner.state IN ('active', 'consumed') AND h.expires_at > statement_timestamp()
       ) <= s.capacity
    ON CONFLICT (proposal_id, slot_id) DO UPDATE SET seats = service_booking_holds.seats
      WHERE service_booking_holds.booking_id IS NULL
        AND service_booking_holds.seats = EXCLUDED.seats
        AND service_booking_holds.expires_at = EXCLUDED.expires_at
    RETURNING proposal_id
  `)
  if (result.rows.length !== 1) throw new BookingHoldUnavailable()
}

async function lockSlot(tx: BookingTransaction, key: HoldKey) {
  const locked = await tx.execute(sql`
    SELECT id FROM service_slots
     WHERE id = ${key.slotId} AND site_id = ${key.siteId} AND product_id = ${key.productId}
     FOR UPDATE
  `)
  if (locked.rows.length !== 1) throw new BookingHoldUnavailable()
}

/** Must run after verifying payment and creating the order, before committing either effect. */
export async function confirmCheckoutSeats(
  tx: BookingTransaction,
  key: HoldKey,
  orderId: string,
  expectedSeats?: number,
): Promise<string> {
  await lockSlot(tx, key)
  const result = await tx.execute(sql`
    SELECT h.seats, h.booking_id, b.order_id AS previous_order_id,
           h.expires_at > statement_timestamp() AND p.state IN ('active', 'consumed') AS live,
           p.customer ->> 'name' AS buyer_name, p.customer ->> 'email' AS buyer_email
      FROM service_booking_holds h
      JOIN checkout_proposals p ON p.id = h.proposal_id AND p.site_id = h.site_id
      JOIN orders o ON o.id = ${orderId} AND o.site_id = h.site_id
      JOIN checkout_sessions cs ON cs.id = o.checkout_session_id
        AND cs.proposal_id = p.id AND cs.site_id = h.site_id
      LEFT JOIN service_bookings b ON b.id = h.booking_id
     WHERE h.proposal_id = ${key.proposalId} AND h.slot_id = ${key.slotId}
       AND h.site_id = ${key.siteId} AND h.product_id = ${key.productId}
  `)
  const hold = result.rows[0]
  if (!hold || (expectedSeats !== undefined && Number(hold.seats) !== expectedSeats))
    throw new BookingHoldUnavailable()
  if (hold.booking_id) {
    if (String(hold.previous_order_id) !== orderId) throw new BookingHoldUnavailable()
    return String(hold.booking_id)
  }
  if (hold.live !== true) throw new BookingHoldUnavailable()
  const updated = await tx.execute(sql`
    UPDATE service_slots SET booked_count = booked_count + ${Number(hold.seats)}, updated_at = now()
     WHERE id = ${key.slotId} AND status = 'open'
       AND starts_at > statement_timestamp()
       AND booked_count + ${Number(hold.seats)} <= capacity
    RETURNING id
  `)
  if (updated.rows.length !== 1) throw new BookingHoldUnavailable()
  const inserted = await tx.execute(sql`
    INSERT INTO service_bookings (site_id, slot_id, product_id, order_id, buyer_name, buyer_email, seats, state)
    VALUES (${key.siteId}, ${key.slotId}, ${key.productId}, ${orderId}, ${hold.buyer_name},
            ${hold.buyer_email}, ${Number(hold.seats)}, 'confirmed')
    RETURNING id
  `)
  const bookingId = String(inserted.rows[0].id)
  const linked = await tx.execute(sql`
    UPDATE service_booking_holds SET booking_id = ${bookingId}
     WHERE proposal_id = ${key.proposalId} AND slot_id = ${key.slotId}
       AND booking_id IS NULL
    RETURNING booking_id
  `)
  if (linked.rows.length !== 1) throw new BookingHoldUnavailable()
  return bookingId
}

export async function assertLiveCheckoutSeats(
  tx: BookingTransaction,
  key: HoldKey,
  seats: number,
): Promise<void> {
  const result = await tx.execute(sql`
    SELECT h.proposal_id FROM service_booking_holds h
     JOIN checkout_proposals p ON p.id = h.proposal_id AND p.site_id = h.site_id
     JOIN service_slots s ON s.id = h.slot_id AND s.site_id = h.site_id
    WHERE h.proposal_id = ${key.proposalId} AND h.site_id = ${key.siteId}
      AND h.slot_id = ${key.slotId} AND h.product_id = ${key.productId}
      AND h.seats = ${seats} AND h.booking_id IS NULL
      AND h.expires_at > statement_timestamp() AND p.expires_at > statement_timestamp()
      AND p.state IN ('active', 'consumed') AND s.status = 'open'
      AND s.starts_at > statement_timestamp()
  `)
  if (result.rows.length !== 1) throw new BookingHoldUnavailable()
}
