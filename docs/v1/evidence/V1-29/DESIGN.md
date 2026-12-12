# V1-29: paid booking seam (proposal, not acceptance)

Baseline: `304e5d33027951d5c30b60fc17fdd5059ddb63b1`. The
[V1-29 acceptance row](../V1-00/requirements.json) requires deposit, cancellation
and refund to agree with both the booking and order. The existing operator route
creates a reservation (optionally linked to an existing order), and cancellation
releases the seat. Neither an order link nor a successful reservation proves
the customer paid or was eligible to book.

## Interfaces to preserve

- `src/modules/monetization/booking-service.ts` owns seat capacity. The slot
  determines which service the buyer is booking. A different service must not
  consume capacity, even if both services are sold by the same business.
- `src/app/(frontend)/api/commerce/proposal/route.ts` already builds the order
  proposal and reserves stock before payment. Proposed next slice: bind an
  expiring seat hold to the reviewed checkout, using a durable idempotency key
  and the booking capacity check. Retrying checkout must return the same hold.
  Do not reuse the generic inventory count as the seat count.
- `src/modules/commerce/tasks.ts` applies verified payment events, calls
  `finalizeVerifiedOrder` inside the settlement transaction, and runs
  `abandonCheckoutTask`. Use the verified settlement seam to confirm a still-held
  seat and link the canonical order; use abandonment to release an expired
  hold, with conditional transitions safe to replay. A late payment after
  capacity was released must enter reconciliation rather than recreating the
  hold or silently giving the seat to two customers.
- `src/modules/commerce/refund-execution.ts` records durable refund outcomes.
  Keep appointment cancellation separate from refund authority and use the
  existing reviewed refund path. Do not infer cancellation from a partial refund,
  silently issue a refund, or hard-code a fee or deposit policy.

## Comparison and proof boundary

[Wix](https://support.wix.com/en/article/wix-bookings-selecting-how-you-charge-for-bookings-services)
offers deposit or full payment for services and
[lets operators choose how to handle money when cancelling](https://support.wix.com/en/article/wix-bookings-canceling-a-session).
[Acuity](https://help.acuityscheduling.com/hc/en-us/articles/28051014042125-Choosing-how-clients-pay-for-appointments)
also distinguishes deposit from full payment, but
[directs refunds to the payment processor](https://help.acuityscheduling.com/hc/en-us/articles/28052155599885-Handle-refunds-and-price-adjustments).
Prefer the existing Renegade checkout/refund records over building a separate
booking payment ledger or delegating reconciliation to a manual side channel.

This change verifies only that a seat cannot be reserved for the wrong service,
and preserves the existing capacity and cancellation checks. The checkout hold,
payment-event replay and late-payment handoff, partial/full refund effects,
private calendars, consented reminders and invoices remain unproven. The next
deciding local test is two checkout attempts on one seat, with an interrupted,
replayed payment event and no unexplained charge or duplicate booking.
