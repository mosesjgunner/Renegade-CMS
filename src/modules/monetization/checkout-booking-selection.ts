import { z } from 'zod'

/** This value is part of the verified pricing snapshot, not an editable cart field. */
const bookingSelectionShape = z
  .object({
    slotId: z.uuid(),
    productId: z.uuid(),
    seats: z.number().int().positive().max(2147483647),
  })
  .strict()

export type BookingCheckoutSelection = z.infer<typeof bookingSelectionShape>

export class InvalidBookingCheckoutSelection extends Error {
  constructor() {
    super('Booking selection is missing or invalid.')
    this.name = 'InvalidBookingCheckoutSelection'
  }
}

export function readBookingCheckoutSelection(
  snapshot: unknown,
): BookingCheckoutSelection | undefined {
  if (!snapshot || typeof snapshot !== 'object' || !('bookingSelection' in snapshot))
    return undefined
  const selection = bookingSelectionShape.safeParse(snapshot.bookingSelection)
  if (!selection.success) throw new InvalidBookingCheckoutSelection()
  return selection.data
}

export function bindBookingCheckoutSelection(
  slotId: unknown,
  line: { productId: string; quantity: number },
): BookingCheckoutSelection {
  const selection = bookingSelectionShape.safeParse({
    slotId,
    productId: line.productId,
    seats: line.quantity,
  })
  if (!selection.success) throw new InvalidBookingCheckoutSelection()
  return selection.data
}

/** These providers settle through the normalized, transactional payment worker. */
export function supportsBookingPaymentProvider(provider: string | null | undefined): boolean {
  return provider === 'stripe-test' || provider === 'deterministic-test'
}
