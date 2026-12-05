# RC4-10 — Marketplace & Business Surfaces: Result

Baseline: GitHub `main` at `66b901a` (PR #187 merge, RC4-09). Branch
`rc4-10-marketplace-business`. Per RC4 discipline, exit levels do not
change in this pass; the one ledger area this pass owns moves to
**IN PROGRESS**. E3 claims belong to RC4-16.

## Scope reconciliation (ledger governs)

PASS-PLAN's RC4-10 row and the 90-area ledger agree: this pass owns
exactly one ledger row — **#52 Marketplace / P2P commerce** (RC3 exit
E0, E3 requirement: "Seller enrollment, signed catalog discovery,
listing/update/delist, seller-owned checkout, refund/takedown, real
distinct shops"). Areas #62–#75 belong to RC4-12 and were not built.
The pass also carries the shelf items PASS-PLAN names alongside #52 —
Business Engine visibility over the existing ledger and Earn Center
depth. The shelf is not a 90-ledger row (per PASS-PLAN it is a separate
tracked commitment alongside the 90); it is built as product depth,
named as such here, and moves no ledger rows. No disagreement between
the brief and the ledger was found.

## The centerpiece: the Market over real distinct shops, no custody

The Market is a discovery and fee-accounting layer over the RC4-09
commerce core. Sellers stay merchants of record on their own keys;
Renegade never holds seller funds. A market fee is a **recorded
receivable** against the seller, accrued server-side at settlement —
never withheld from a payout, never computed by a client.

### Fee / payout integrity map

| Invariant                                                                        | Seam                                                                                                                                                                                                                                                                            | Executed proof                                                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fee math is exact and server-authoritative                                       | `computeMarketFee` (`src/modules/marketplace/contracts.ts`): BigInt arithmetic; hosted → 0; self-hosted → 50 minor + 2% of gross, percent rounded half-up (floor((gross×2 + 50)/100))                                                                                           | Unit: literal cases 1500→80, 1525→81, 25→51, 24→50, 0→50, 100000000000→2000000050 (`tests/unit/rc410-marketplace-contracts.test.ts`)                               |
| The fee base is the money that actually moved                                    | Accrual reads the order's persisted `amountMinor` (price + shipping as quoted by the seller's own checkout), never a client-supplied figure                                                                                                                                     | Integration: shop A order persisted at 2625 minor for a 2000-minor product (shipping included); fee assertions computed against the persisted gross                |
| A fee accrues only for a genuine Market sale                                     | Attribution rule in `accrueMarketFeeForOrder`: the order's site must have an ACTIVE seller enrollment AND ≥1 order line whose productId matches a `market-listings` row (sourceProduct) for that seller                                                                         | Integration: an unlisted product's order accrues nothing (this rule was found by the journey failing on exactly this case before the test listed shop B's product) |
| Fee effects are atomic with the money movement                                   | `accrueMarketFeeForOrder(db, orderId, orderDoc)` is called inside `finalizeVerifiedOrder` (`src/modules/commerce/service.ts`) on the settlement transaction's own handle; `reverseMarketFeeForOrder` inside `persistRefundEffects` (`src/modules/commerce/refund-execution.ts`) | Integration: fee row exists in `accrued` state immediately after the paid order; full refund flips the same row to `reversed`                                      |
| Settlement replay mints no second fee                                            | Find-first idempotency in the service + unique index on `market_fees(order_id)` (migration `20261205_150000_rc410_marketplace`) as the final guard                                                                                                                              | Integration: settlement replayed → still exactly one fee row for the order                                                                                         |
| Partial refunds do not reverse the fee                                           | Reversal runs only on FULL refund inside `persistRefundEffects` (documented in code)                                                                                                                                                                                            | Code-level contract; full-refund reversal executed in the integration journey                                                                                      |
| The fee ledger cannot be hand-rewritten                                          | `market-fees` and `market-catalog-submissions` collections are create/update/delete-locked for API users; only the service writes them                                                                                                                                          | Collection access config in `src/collections/Marketplace.ts`                                                                                                       |
| A signed catalog is the credential; forgeries are recorded, not silently dropped | `POST /api/marketplace/catalog` verifies RSA-SHA256 over the canonical catalog form (sha256 checksum in contracts); rejections are persisted with their reason and answered 422                                                                                                 | Integration: tampered catalog → 422 + recorded rejection; valid catalog → accepted, listings upserted                                                              |
| A takedown cannot be resurrected by re-submission                                | Catalog acceptance upserts by externalRef and delists absent items, but never revives a listing in `taken-down` state                                                                                                                                                           | Integration: operator takedown → listing absent from discovery → same catalog resubmitted → still absent                                                           |
| Cross-site market actions are denied                                             | Admin seller/listing routes are operator-grant scoped, origin-checked; acting on another site's records returns 403                                                                                                                                                             | Integration: cross-site enrollment/listing action and cross-site takedown both denied                                                                              |

### The seam finding: why the fee does not ride an orders hook

The first design accrued the fee from an `orders` afterChange hook.
It cannot work, and the failure was proven by instrumentation:
settlement (`finalizeVerifiedOrder`) and refund effects
(`persistRefundEffects`) run inside their own transactions with
transaction-scoped payloads, and the hook's reads through the request
payload returned **null for every in-flight order**. Fee effects now
ride the money transactions themselves, on the transaction's own
database handle, with the order document already in hand. The hook was
removed; a comment on the Orders collection in
`src/collections/Commerce.ts` records why, so the design is not
re-attempted.

## What was built

- `src/modules/marketplace/contracts.ts` — fee math (BigInt-exact),
  canonical catalog serialization + sha256 checksum, haversine
  distance, catalog item validation.
- `src/modules/marketplace/service.ts` — seller enrollment (one
  seller per site, upsert), suspend/activate, own-product listing,
  listing status changes, signed catalog submission, local-centric
  discovery, fee accrual/reversal, market statement rows.
- `src/collections/Marketplace.ts` — `market-sellers`,
  `market-listings`, `market-fees`, `market-catalog-submissions`,
  registered in the commerce payload domain and the module registry
  (marketplace gates with the commerce module).
- Migration `20261205_150000_rc410_marketplace` (hand-written in house
  style from DDL captured off a temporary push-enabled scratch boot;
  the migration generator prompts interactively in this environment
  and its files never land on disk — same finding as RC3-CE).
- Routes: `GET /api/marketplace/discover` (public),
  `POST /api/marketplace/catalog` (signed submission),
  `POST /api/admin/marketplace/sellers` and
  `POST /api/admin/marketplace/listings` (operator).
- Public page `/market` — server-rendered discovery, nearest first;
  buy links point at the seller's own shop origin and product path;
  page copy states the Market takes no custody.
- Shelf — Earn Center depth (`src/modules/monetization/earn-service.ts`,
  `src/modules/admin/EarnCenter.tsx`): `statementForSite` now also
  returns a `market` bucket (per currency: gross market sales, fees
  accrued/reversed/outstanding, order count) and a `business` rollup
  (Business Engine R&D OPS-01: revenue, refunds, disputes, known
  provider fees, market fees outstanding, affiliate settled,
  net-before-unknown-costs). Operating costs are labeled NOT recorded —
  the rollup is an estimate, never a final margin. `computeStatement`
  and the `Statement` shape were deliberately not changed (unit tests
  pin them); a market-rows failure is swallowed only when the commerce
  collections do not exist on a floor install.

## Per-area results

### #52 Marketplace / P2P commerce — E0 → IN PROGRESS

Every clause of the E3 requirement text now has an executed proof over
HTTP with two real distinct shops (`buildRc2World` sites A and B):
seller enrollment (hosted + self-hosted) with cross-site denial;
RSA-SHA256 signed catalog discovery (tampered catalog rejected and
recorded, valid catalog accepted); listing/update/delist; real guest
purchases through each shop's own seller-owned local-test checkout;
server-authoritative fees (hosted 0; self-hosted exactly 50 + 2% of
the persisted gross); settlement replay safety; full-refund reversal;
operator takedown that survives catalog resubmission; local-centric
discovery ordered nearest-first with real distances (San Antonio →
Austin ≈ 119 km in the contracts suite); Earn Center market and
business buckets verified against the same records.

## Gauntlet (CI order, local)

- Fresh migrations: **PASS** — verifier runs all migrations twice,
  including `20261205_150000_rc410_marketplace`.
- Seed: **PASS** (`ALLOW_FIXTURE_SEED=true npm run db:seed`).
- Upgrade migrations: **PASS** — "Upgrade rehearsal state passed:
  rc4-01 (20261126_120000_rc3_ce_monetization) -> current, zero data
  loss."
- Format check (repo-wide, pinned Prettier): **PASS**.
- Lint: **PASS** (zero warnings).
- Typecheck: **PASS** on the final tree.
- Unit: **396 files / 3,376 tests passed, 0 failed.** (First full run:
  3,375 passed / 1 failed — the payload-domain registration expectation
  did not yet list the four new collections; the expected list was
  updated in this delivery per the registration-expectation rule and
  the full suite re-ran green.)
- Integration: **160 files — 155 passed / 5 skipped; 910 tests —
  896 passed / 14 skipped, 0 failed**, including the new
  `rc410-marketplace` suite (9/9).
- Production build: **NOT RUN TO COMPLETION LOCALLY** — the build was
  OOM-killed at "Creating an optimized production build ..." on this
  ~6 GB VM, the same local ceiling as RC4-07/08/09. CI arbitrates the
  build and the browser gate.
- Environment note: a VM replacement landed mid-run (fresh boot, PG
  data dir wiped). The `renegade` role and the two acceptance
  databases were recreated from the env files and the DB gauntlet
  stages re-ran green before the integration suite was re-run in
  full; no code or evidence was lost (the worktree lives under `~`).

## NOT VERIFIED / blocked

- **A real remote self-hosted install submitting a catalog** — the
  signed-submission leg is proven with a locally generated RSA keypair
  over HTTP against this install, not against a second real install on
  a public host. Blocker: no public HTTPS host exists while the
  year-of-hosting purchase is held (owner decision).
- **Real-money fee collection** — by design there is nothing to
  collect with: the fee is a recorded receivable against the seller
  and Renegade takes no custody. Collection mechanics are a future
  managed-hosting concern, not built here.
- **Live external provider legs** remain owner-key blocked, as in
  prior passes (PROVIDER-ACCEPTANCE.csv).

## Residual owner decisions

None new from this pass. Standing open calls are unchanged (Neo4j,
import-collision default, member-standing enforcement flip, federation
#69 labeling, branch protection A09, guestConsentPolicy warn→block,
PeerTube, Video Studio D1–D14, hosting purchase).
