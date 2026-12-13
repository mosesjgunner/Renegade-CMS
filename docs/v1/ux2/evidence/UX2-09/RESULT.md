# UX2-09 — Commerce, earnings, payment, bookings and fulfillment: RESULT

**Lane:** V1-UX-02 / UX2-09 (journey proofs against existing V1-27/28
receipts; no commerce rebuild). **Evidence-only: no product code changed,
no verified UX gap, no build in this lane.**
**Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (GitHub main,
merge of PR #314). **Branch:** `v1-ux2-09-commerce-proofs`, clean at base
before this evidence commit. **Resulting commit:** recorded in the lane
report to the integrator (this file is committed as the lane's single
local commit; its own SHA cannot be printed inside itself).
**Hard exclusion honoured:** `src/modules/creator-studio/CreatorWorkspace.tsx`
not touched. No real charges — sandbox / local-test providers only.

---

## 1. Where the V1-27 / V1-28 receipts actually live

There are **no** `docs/v1/evidence/V1-27/` or `docs/v1/evidence/V1-28/`
directories in this tree (the directory holds V1-00, 04, 11, 13, 15–21,
23, 29 only), and no file in the tree is a V1-27 or V1-28 RESULT. The
receipts are scattered, and this lane based its verdicts on the ones
actually found:

| Source                                                  | What it is                                                                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/v1/evidence/V1-00/requirements.json`              | The V1-27 ("Commerce and money correctness") and V1-28 ("Fulfillment, marketplace and affiliate workflows") acceptance texts themselves                                                                                                |
| `docs/rc4/evidence/RC4-09/RESULT.md` (+ `results.json`) | Commerce-core money-integrity receipts: oversell race, abandonment recovery, mid-payment restart, fulfilled-order refund, POD loop, recurring-donation refusal, subscription renewal replay (ledger areas 46–50)                       |
| `docs/rc4/evidence/RC4-10/RESULT.md` (+ `results.json`) | Marketplace receipts (V1-28's core): enrollment, signed catalog, seller-owned checkout, server-authoritative market fee, settlement replay, full-refund reversal, takedown (area 52)                                                   |
| `docs/v1/evidence/V1-19/RESULT.md`                      | Creator monetization: **integrated result BLOCKED** at its report; names V1-27 and V1-29 as prerequisites; its scoped Windows run (4 Earn, 4 sponsorship, 6 ads/rights) is superseded for commerce purposes by the suites re-run below |
| Executable receipts (re-run this lane, §3)              | `tests/integration/rc409-commerce-integrity`, `rc313-membership-journey`, `rc320-shop-journey`, `commerce-runtime-acceptance`, `crypto-verify-tenant`, `rc410-marketplace`, `rc3ce-earn-core`, `shop-08-local-donation-checkout`       |

V1-37 interruption receipts: no `docs/**/V1-37` evidence directory exists
in-tree either. The V1-37 leg therefore could not be reused by candidate
match; it was **re-run** — it lives inside
`rc409-commerce-integrity.integration.test.ts` ("V1-37: payment worker
interruption before order commit") and passed on this exact base (§2).

## 2. Per-leg verdicts

All counts are the runners' own, from solo serial runs on dedicated
migrated databases (§3). "Sandbox payment" = the in-tree local-test /
signed-webhook provider paths the suites exercise; no live provider was
contacted.

| #   | Leg                                                                                                     | Verdict     | Suite + counts                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1  | Product → cart → sandbox payment → receipt → order                                                      | **PASS**    | `rc320-shop-journey` 4/4 ("guest discovers, buys once, and reads the confirmation with the possession token"); `commerce-runtime-acceptance` 1/1 (catalog, cart authority, settlement in one journey); `rc313` shop readback leg (order, session and amounts in agreement)                                                                             |
| L2  | Paid membership → payment → entitlement; cancel-at-period-end; grace-then-expire                        | **PASS**    | `rc313-membership-journey` 11/11: no access before payment, gated page + media access granted on signed payment events, duplicate delivery changes nothing, cancel keeps access until period end then revokes, failed renewal keeps access through grace then expires, second site fully isolated                                                      |
| L3  | Fulfillment (incl. print-on-demand)                                                                     | **PASS**    | `rc409` POD full loop over HTTP vs the loopback simulator (job from a paid order, shipped via signed webhook, buyer status renders persisted tracking); `commerce-runtime-acceptance` fulfillment leg                                                                                                                                                  |
| L4  | Booking: paid service checkout → seat; capacity race; cancellation releases seats                       | **PASS**    | `rc320` "links paid service checkout to its seat and sends late payment to review"; `rc3ce-earn-core` CE-T04/T05 4/4 (atomic slot capacity, last-slot race 200/409, cancellation releases seats, concurrent holds) — see also the routed V1-29 record, §4                                                                                              |
| L5  | Refund / cancel → correct access / balance consequence                                                  | **PASS**    | `rc409` fulfilled-order refund (partial, replay, exact remainder; buyer readback agrees); `rc313` invoice-only refund event revokes membership access; `rc410` full refund reverses the market fee; `rc3ce` CE-T03 (executed refunds and open disputes move the Earn statement from durable records)                                                   |
| L6  | Declined / cancelled payment                                                                            | **PASS**    | `rc409` "V1-27: negative checkout outcomes": failed payment and cancelled payment each produce **no order** and recover stock on expiry (2 of the suite's 11 tests)                                                                                                                                                                                    |
| L7  | Duplicate submit / duplicate & out-of-order webhook replay — no double charge, activation, order or fee | **PASS**    | `rc313` duplicate delivery replay; `rc409` renewal `invoice_paid` replay mints no second order; `shop-08` 1/1 (one gift, one order, one receipt across a replay); `rc410` settlement replay mints no second fee                                                                                                                                        |
| L8  | Ambiguous / out-of-order callback                                                                       | **PASS**    | `rc313` "converges when invoice_paid arrives before activated, and stale events change nothing"; `rc320` late payment after hold expiry is sent to review, not silently seated                                                                                                                                                                         |
| L9  | Worker loss / interruption                                                                              | **PASS**    | `rc409` 11/11 includes the V1-37 leg proper — an actually killed checkout worker is reclaimed with **no duplicate order and no duplicate stock consumption** — plus the SHOP-UX #20 state-level drill (interrupted payment completes from durable records alone). Re-run on this base; not a reused receipt                                            |
| L10 | Stale stock / last slot — no oversell                                                                   | **PASS**    | `rc409` concurrent oversell race (exactly one reservation, exactly one paid order, stock ends 0); `rc3ce` last-slot booking race (one 200, one 409, `booked_count` = 1)                                                                                                                                                                                |
| L11 | Partial refund                                                                                          | **PASS**    | `rc409` fulfilled-order leg: partial refund, safe replay, then refund of the exact remainder. (Market-fee reversal correctly runs only on **full** refund — `rc410` contract)                                                                                                                                                                          |
| L12 | Missing fulfillment acknowledgment                                                                      | **PASS**    | `rc409` POD loop: a lost simulator fulfillment response is reconciled **without sending twice**, then the shipped webhook persists tracking                                                                                                                                                                                                            |
| L13 | Crypto: canonical transaction state, not UI claims                                                      | **PASS**    | `crypto-verify-tenant` 6/6: settles a fresh intent from its own site's host, intent not found from another/unknown host, a transaction that settled another intent cannot be replayed, re-posting against its own intent is a confirmation refresh, fixture evidence is refused in production posture                                                  |
| L14 | Gross / reconciled / available revenue distinguished                                                    | **PASS**    | `rc3ce` CE-T02/T03 (settled tip lands exactly once; refunds/disputes move the statement from durable records); `rc410` Earn statement market + business buckets (per-currency gross market sales, fees accrued / reversed / outstanding, order count; business rollup labels operating costs NOT recorded — an estimate, never a final margin)         |
| L15 | Donation → order → receipt; recurring-donation honesty                                                  | **PASS**    | `shop-08-local-donation-checkout` 1/1; `rc409` recurring donation refused with a precise 503 **before** any payment state exists (zero intents / donations persisted). Recurring donation origination itself remains NOT VERIFIED in RC4-09's own receipt — the honest refusal is the shipped state                                                    |
| L16 | Marketplace / affiliate (V1-28): seller discovery, seller-owned checkout, fee accounting                | **PASS**    | `rc410-marketplace` 9/9 (enrollment + cross-site denial, tampered catalog rejected and recorded, nearest-first discovery, hosted fee 0 vs self-hosted exactly 50 minor + 2% of persisted gross, takedown survives resubmission); affiliate settlement leg inside `commerce-runtime-acceptance` 1/1 and RC4-09's deterministic affiliate batch identity |
| L17 | Booking DST / timezone correctness                                                                      | **PASS**    | `rc3ce` CE-T04/T05 fall-back slot: `2027-11-07T01:30-05:00 → 01:15-06:00` (America/Chicago repeated hour) is accepted as a 45-minute slot with explicit offsets; offset-less and wrong-offset variants and an invalid zone name are each rejected 400                                                                                                  |
| L18 | POS journey (integration)                                                                               | **NOT RUN** | No dedicated POS integration suite was run in this lane; POS is covered at unit level only (`tests/unit/commerce-pos.test.ts`, inside the 4,676-test unit pass, §3). No integration verdict is claimed                                                                                                                                                 |
| L19 | Live provider legs (real Stripe test charge, real Printful / affiliate acceptance)                      | **NOT RUN** | Owner-gated provider keys, per RC4-09/RC4-10's own receipts ("live-mode payment proof remains NOT VERIFIED"). Sandbox/local-test proof above is not presented as live proof                                                                                                                                                                            |

**No leg FAILed. No verified UX gap was found in the run legs, so no
product code was built and no fail-before/pass-after regression applies —
this lane is evidence-only, which the pack accepts as a complete
deliverable.** Vocabulary/totals unification was inspected through the
suites' own assertions (server-authoritative totals, tamper defeat in
the runtime acceptance journey, exact fee math); no inconsistency was
reproduced.

## 3. Commands and runner counts (final tree, serial)

Setup: `npm ci` (877 packages, exit 0), run once and alone. Before every
heavy suite, `pgrep -af "vitest|playwright|next"` showed no other lane
active; every suite ran solo. Each integration suite got a dedicated
database `ux209_<suite>_release_acceptance` (created fresh, owner
`renegade`), migrated first with `npm run db:migrate` from the
`~/workspace/18b-mig.env` template with only the database name changed —
**196/196 migrations applied** on every database. Suites were invoked
via the repo runner (`npm run test:integration -- <file>`, which enforces
the `*_release_acceptance` database name).

| Command                                                                                            | Result                                                                                              |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `npm run db:migrate` × 8 dedicated DBs (rc409, rc313, rc320, runtime, crypto, rc410, earn, shop08) | PASS — 196/196 migrations each                                                                      |
| `tests/integration/rc409-commerce-integrity.integration.test.ts`                                   | **PASS — 1 file, 11/11 tests**                                                                      |
| `tests/integration/rc313-membership-journey.integration.test.ts`                                   | **PASS — 1 file, 11/11 tests**                                                                      |
| `tests/integration/rc320-shop-journey.integration.test.ts`                                         | **PASS — 1 file, 4/4 tests**                                                                        |
| `tests/integration/commerce-runtime-acceptance.integration.test.ts`                                | **PASS — 1 file, 1/1 test**                                                                         |
| `tests/integration/crypto-verify-tenant.integration.test.ts`                                       | **PASS — 1 file, 6/6 tests**                                                                        |
| `tests/integration/rc410-marketplace.integration.test.ts`                                          | **PASS — 1 file, 9/9 tests**                                                                        |
| `tests/integration/rc3ce-earn-core.integration.test.ts`                                            | **PASS — 1 file, 4/4 tests**                                                                        |
| `tests/integration/shop-08-local-donation-checkout.integration.test.ts`                            | **PASS — 1 file, 1/1 test**                                                                         |
| Integration total                                                                                  | **47/47 tests passed, 8/8 files**                                                                   |
| `npx vitest run tests/unit`                                                                        | **PASS — 524 files, 4,676/4,676 tests**                                                             |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`                                         | **PASS** (exit 0)                                                                                   |
| `npm run format:check`                                                                             | **PASS** — "All matched files use Prettier code style!" (run on the final tree including this file) |

## 4. Routed item — V1-29 booking-to-checkout seam (NOT a UX build)

**Design state (as filed):** `docs/v1/evidence/V1-29/DESIGN.md`, baseline
`304e5d33027951d5c30b60fc17fdd5059ddb63b1`, is explicitly "a proposal, not
acceptance." It proposes binding an expiring seat hold to the reviewed
checkout, confirming the seat on verified settlement, releasing the hold
on abandonment, sending late payment to reconciliation, and keeping
appointment cancellation separate from refund authority. At its filing,
the checkout hold, payment-event replay / late-payment handoff, refund
effects, private calendars, reminders and invoices were all unproven.

**Code state at this lane's base `195c7153` (checked directly — the seam
now EXISTS; the design doc is stale relative to the code):**

- Migration `20261212_220000_v129_service_booking_holds` exists and is
  the last of the 196 migrations applied on every database in §3.
- `src/modules/monetization/checkout-booking-holds.ts` implements
  `holdCheckoutSeats` (expiring hold inside the checkout transaction,
  capacity checked against booked seats + other live holds, idempotent
  on replay via `ON CONFLICT`), `confirmCheckoutSeats` (after verified
  payment + order creation; replay returns the same booking for the same
  order and refuses a different order), and `assertLiveCheckoutSeats`.
- `src/modules/monetization/checkout-booking-selection.ts` +
  `src/app/(frontend)/api/commerce/proposal/route.ts`: the proposal
  route binds a `bookingSlotId` selection into the reviewed proposal and
  its pricing snapshot; a service cart without a selection is refused.
- `src/modules/commerce/service.ts`: settlement calls the booking
  confirmation (`confirmBooking`) inside order finalization.
- `src/modules/commerce/tasks.ts`: abandonment expires holds with the
  proposal; a settlement whose hold is gone fails as
  `booking-hold-unavailable` and is routed to reconciliation/review
  rather than recreating the hold; a hosted booking payment is not
  recreated from a worker (`booking-payment-creation-unknown`).
- `src/modules/monetization/booking-service.ts`: the operator path
  (`reserveSeats` / `cancelServiceBooking`) shares the same slot lock and
  counts live checkout holds against capacity, so the two paths cannot
  oversell each other.
- Executed proof on this base: `rc320` "links paid service checkout to
  its seat and sends late payment to review" (PASS, §2 L4/L8) and the
  `rc3ce` concurrent-hold legs (PASS).

**Still open, routed to the V1-29 owner (not built here, per scope):**
deposit / cancellation-fee policy agreement between booking and order;
the effect of a partial or full **refund** on a confirmed booking's seat
(no run suite proves refund → seat release — cancellation remains a
separate operator action by design); private staff calendar vs
customer-only views; consented reminders; invoices. The V1-29
acceptance row as a whole therefore remains the owner's to close;
UX2-09 records the seam as **built and journey-proven for
hold → pay → confirm and late-payment review**, contrary to the design
doc's "unproven" filing, which predates the implementation.

## 5. NOT RUN stages

| Stage                                                            | Reason                                                                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production build                                                 | NOT RUN — rig OOMs on production builds (standing rig practice); CI arbitrates                                                                          |
| Browser standalone journeys                                      | NOT RUN — the browser vehicle requires a production build (above); legs were proven with in-tree integration/unit proofs instead, per lane instructions |
| Live provider charges / external Printful & affiliate acceptance | NOT RUN — owner-gated keys; sandbox only (L19)                                                                                                          |
| POS integration journey                                          | NOT RUN — no dedicated suite run; unit coverage only (L18)                                                                                              |

## 6. Verdict

**UX2-09: PASS (evidence-only)** for every commerce journey leg the
existing suites cover, on base `195c7153`: product and paid-membership
purchase through sandbox payment to receipt, order, entitlement,
fulfillment and booking, with refund/cancel consequences, and the
declined, duplicate, ambiguous-callback, worker-loss, last-slot,
partial-refund and missing-acknowledgment replay legs all proving no
double charge, oversell, double refund or duplicate fulfillment. The
V1-29 seam is recorded as a routed item in §4 — built in code since the
design filing, with its policy/calendar/reminder/invoice remainder
still owned by V1-29. Live-provider legs remain NOT RUN and owner-gated;
nothing in this result claims them.
