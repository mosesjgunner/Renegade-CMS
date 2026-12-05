# RC4-09 — Commerce Core: Result

Baseline: GitHub `main` at `4221eab` (PR #185 merge). Branch
`rc4-09-commerce-core`. Per RC4 discipline, exit levels do not change
in this pass; the seven areas below move to **IN PROGRESS**. E3 claims
belong to RC4-16.

## The centerpiece: money integrity, proven at the seams where money moves

Two audits (code-level + adversarial) walked every money path in the
commerce core. They found no fabricated settlement, but they found
twelve real defects — silent mislabeling, non-idempotent retries,
fields that were written nowhere and read from nowhere, and one
half-settled renewal path that only an over-HTTP journey could see.
All twelve are fixed, and every fix carries an executed negative or
race test. The map below is the pass's contract: invariant → seam →
proof.

### Money-integrity map

| Invariant                                                                 | Seam                                                                                                                                                                                                                           | Executed proof                                                                                                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A live-mode event can never settle a test-mode order                      | Stripe one-time webhook normalizer rejects `livemode=true` (`payment-provider.ts`)                                                                                                                                             | Unit: livemode event rejected (rc409 unit suite)                                                                                                            |
| Buyer-visible POD tracking is real persisted data, never invented         | `pod_jobs` tracking columns (migration `20261205_140000_rc409_pod_tracking`) persisted by the webhook + operator paths; status route reads the real fields (it previously read a nonexistent field — tracking was always null) | Integration: POD loop over HTTP vs loopback simulator — shipped webhook persists carrier/number/URL/shippedAt; buyer status renders them; replay deduped    |
| A dispute outcome is decided from evidence, never auto-restored           | Dispute-closed transitions `won`/`lost` from recorded evidence (settlement-service / tasks)                                                                                                                                    | Unit: won/lost transitions from evidence fixtures                                                                                                           |
| Retrying affiliate settlement can never mint a second payable batch       | Deterministic batch identity: sha256 of site + currency + sorted ledger IDs (`settlement-service.ts`)                                                                                                                          | Unit: same ledger set → same batch id across retries                                                                                                        |
| Confirmation counts are what was observed, never what was requested       | BTCPay `verifySettlement` keeps the OBSERVED confirmation count (`adapters.ts`)                                                                                                                                                | Unit: observed count preserved through verification                                                                                                         |
| A recurring donation is never a one-time charge wearing a recurring label | Donation intent route refuses `recurrence=recurring` with a precise 503 BEFORE creating any intent/cart/payment state (fix #6)                                                                                                 | Unit (rc1-12c test 2 rewritten to the new contract) + integration: 503, zero donation-intents and zero donations persisted                                  |
| Seller credentials are never stored or read as plaintext in production    | `resolveBtcpayApiKey()` (`adapters.ts`): encrypted envelope preferred; plaintext REFUSED in production posture in checkout + verify routes                                                                                     | Unit: envelope preferred, corrupt envelope reported, plaintext refused in production posture, missing reported                                              |
| A renewal invoice mints exactly one renewal order, replay-safe            | Renewal orders keyed `SUB-<id>-INV-<invoiceReference>`; the initial order's transition log records its invoice so its replay mints nothing (fix #9)                                                                            | Unit (fake payload) + integration over the real signed webhook route: second `invoice_paid` → exactly one renewal order; replays of both invoices mint none |
| A half-settled renewal converges instead of wedging                       | `settleSubscriptionOrder` normalizes the created order's populated `checkoutSession` relation to an id, and converges an existing half-settled renewal (fix #12 — found by the integration journey, see below)                 | Integration: the renewal journey failed on exactly this before the fix (SQL uuid error after order creation) and passes after                               |
| Crypto settlement cannot race itself or hide a reorg                      | Verify route settles under `withExecutionLock` per session; shared reorg-downgrade helper incl. the BTCPay branch (`crypto/verify/route.ts`)                                                                                   | Unit: downgrade helper behavior incl. BTCPay branch                                                                                                         |
| The last unit can be sold exactly once                                    | Proposal route reserves stock inside a DB transaction with `lockCommerceStock` + reserved-stock check                                                                                                                          | Integration: two guests `Promise.all` proposals for a 1-unit product — exactly one 200, exactly one paid order, stock ends 0, loser retry still refused     |
| An abandoned checkout releases its stock                                  | `commerce-abandon-checkouts` task expires session + reservations + proposal                                                                                                                                                    | Integration: session forced past expiry → task run → reservation/proposal expired → second buyer completes the purchase                                     |
| A fulfilled order can be refunded in full, and the buyer sees it          | Admin refund route + fulfillment operator route (SHOP-UX #16 combined journey)                                                                                                                                                 | Integration: pay → acknowledge → ship → fulfilled → full refund → order `refunded`, refund extension `full`, buyer status readback agrees                   |
| A payment interrupted mid-flight completes from durable records alone     | Session/attempt/intent are durable DB records; the provider reference is a record field (SHOP-UX #20, state-level drill)                                                                                                       | Integration: all in-memory checkout state dropped after initiation; payment completed from records alone; settlement replay still yields exactly one order  |
| A 100-product shop paginates completely                                   | Storefront query (24/page) (SHOP-UX #2)                                                                                                                                                                                        | Integration: 100 products published through the real catalog workflow; 5 pages walked, no duplicates, no misses                                             |

### Fix #12 — the defect only the journey could see

The renewal-order fix (#9) passed its unit proof against a fake
payload, but the over-HTTP journey exposed a real bug underneath it:
`payload.create` returns populated relations in this app, so the
renewal branch passed the created order's `checkoutSession` **object**
as an update id — a SQL uuid error thrown _after_ the renewal order
was created. The order was left paid with its session pending, the
webhook returned an error, and a provider retry would have hit the
"renewal already exists" early return and never converged. The fix
normalizes the relation to an id and makes the existing-renewal path
converge a half-settled renewal (mark paid if pending, complete the
session). This is recorded here because it is the pass's clearest
evidence for why money paths get over-HTTP journeys, not just unit
fakes.

## Per-area results

### #46 E-commerce engine — E2 → IN PROGRESS

The engine's remaining unproven claims were the race and recovery
legs of its own E3 requirement. Both are now executed: concurrent
oversell (exactly one reservation, exactly one paid order) and
failed/abandoned checkout recovery (abandon task expires the session,
releases the reservation, a second buyer completes). SHOP-UX matrix
items #2 (100-product pagination), #16 (refund of a fulfilled order)
and #20 (mid-payment restart, honestly labeled a state-level drill)
moved from PARTIAL to proven in the new integration suite
(`tests/integration/rc409-commerce-integrity.integration.test.ts`,
8/8). Live-money legs are unchanged and remain owner-gated.

### #47 Payment gateway system — E2 → IN PROGRESS

Renegade-side contract hardened: livemode rejection in the Stripe
one-time normalizer, dispute outcomes decided from evidence, and a
Stripe test `apiBaseUrl` seam (`COMMERCE_STRIPE_TEST_API_BASE`) so
Stripe wire behavior is provable against a contract stub over real
HTTP (unit seam proof green this pass; the over-HTTP stub lifecycle
proof is a named follow-up, not a blocker). BTCPay credential
handling now prefers the encrypted envelope and refuses plaintext in
production posture. **Live-mode payment proof remains NOT VERIFIED**
— it requires the owner's live Stripe account; the ledger has never
claimed it. Doctrine characterization, recorded not rebuilt: Stripe
keys are platform-global environment variables, not per-merchant
records; the seller-is-merchant-of-record posture is enforced by key
ownership in deployment, and rebuilding the credential architecture
is out of this pass's scope.

### #48 Subscriptions & memberships — E2 → IN PROGRESS

F-02's recurring leg, renewal half: **closed as far as this pass can
close it.** Renewal orders are exactly-one-per-invoice and
replay-safe, proven over the real signed webhook route, and the
half-settled convergence defect found on the way is fixed (fix #12).
The other half — a recurring _real test charge_ through a provider —
remains **NOT VERIFIED**: it needs the owner's Stripe test account
keys. The deterministic fixture lifecycle (activation, invoice,
cancellation, entitlement readback, replay) was already proven by
RC3-13 and stays green.

### #49 Donations & crowdfunding — E2 → IN PROGRESS

F-02's donation half: the dishonest path is closed. A recurring
donation request is refused with a precise 503 — _"Recurring
donations are not available yet. This campaign cannot start a
subscription, so no charge was made; please choose a one-time
donation."_ — before any payment state exists, proven at unit level
(the stale RC1-12C expectation was rewritten to this contract in the
same delivery) and at integration level (zero donation-intents, zero
donations persisted). **Recurring donation origination is a named
NOT VERIFIED follow-up**: building subscription origination for
donations is a feature, not an integrity fix, and it was judged too
large for this pass; the honest refusal is the correct interim state.
One-time donations keep their E2 journey backing; live provider
processing remains NOT VERIFIED (owner keys).

### #50 Affiliate marketing — E2 → IN PROGRESS

Settlement integrity: batch identity is now deterministic (sha256 of
site + currency + sorted ledger IDs), so a retried settlement run
re-derives the same batch instead of minting a second payable one —
unit-proven. Payout execution remains **not-executed by design**
(the system prepares payable batches; it does not move money), and
live network reads remain NOT VERIFIED (disabled by construction;
owner credentials).

### #51 Print-on-demand — E1 → IN PROGRESS (live leg BLOCKED)

The buyer-tracking black hole is fixed: tracking fields are real
persisted columns, written by both the webhook and operator paths,
and rendered by the buyer status route. The full loop — paid order →
job → hold release → submission → signed shipped webhook → tracking
→ fulfilled order — is proven over HTTP against the loopback
simulator (the production adapter seam pointed at 127.0.0.1), incl.
webhook replay dedupe. **The live Printful leg remains BLOCKED** on
the owner's Printful account/credentials; per the charter, the
simulator proof is development evidence, not an E3 claim.

### #53 Simple Crypto Pay — E2 → IN PROGRESS

Settlement integrity hardened: the verify route settles under a
per-session execution lock (concurrent verify calls cannot
double-settle), reorg downgrades flow through one shared helper
including the BTCPay branch, and BTCPay verification preserves the
observed confirmation count instead of substituting the requested
one. No custody exists anywhere in the design and none was added.
**The live BTCPay leg remains NOT VERIFIED** — it requires the
owner's BTCPay instance; fixture and contract-stub proofs stand.

## Blocked legs named (all owner-side)

- Live Stripe payments + recurring test charge (#47, #48): owner
  Stripe account keys.
- Recurring donation origination (#49): not built — named follow-up
  above; the refusal is the shipped behavior.
- Live Printful (#51): owner Printful account/credentials.
- Live BTCPay + custodial processor (#53): owner-authorized instance.
- Affiliate payout execution (#50): not-executed by design; live
  network reads need owner credentials.
- Stripe over-HTTP contract-stub lifecycle proof (#47): seam built
  and unit-proven; the full stub lifecycle run is a follow-up, not a
  gate for this pass.

## Gauntlet (local, CI order)

- Fresh migrations on a clean database (`rc409_release_acceptance`):
  pass, including `20261205_140000_rc409_pod_tracking`.
- Seed (`ALLOW_FIXTURE_SEED=true`): pass.
- Upgrade migrations (rc4-01 baseline → current, dedicated
  `_upgrade_acceptance` database): pass, zero data loss.
- `format:check` repo-wide (pinned Prettier): pass.
- Lint (`eslint . --max-warnings=0`): pass.
- Typecheck: pass.
- Unit (full): **3366 passed, 0 failed** (395 files). The first run
  surfaced one failure — the stale RC1-12C test asserting the pre-fix
  recurring-donation behavior; it was rewritten to the RC4-09 refusal
  contract in this same delivery, and the full suite was re-run to
  this clean count.
- Integration (full, `scripts/run-integration.mjs`): **885 passed,
  15 skipped, 0 failed** (159 files: 154 passed, 5 skipped). The new
  RC4-09 suite contributes 8/8.

Production build and the browser gate are CI-arbitrated: local
production builds OOM on this VM (~6 GB; peaks measured 4.9–5.3 GB in
earlier passes), so they are stated here as not run locally rather
than fought. PG ran at stock defaults throughout
(`max_locks_per_transaction` untouched).
