# HARD-06 — Baseline evidence (Worker A, analysis only)

Tree: `v1-hard-06-data-integrity` at base `c6a90d3` (GitHub main merge
PR #236). Code reading only; no test suite was run in this lane (per
assignment). Every claim below carries file:line evidence from this
tree. Line numbers are as read at `c6a90d3`.

Dispositions used: **VERIFIED** (control exists in code + named test
evidence), **GAP** (severity + exact failure scenario), **RESIDUAL**
(control exists, hardening missing), **OUT-OF-SCOPE** (reason).

---

## 1. HC-16 re-verification — money integrity (RC4-09 claim)

HC-16 in the HARD-00 ledger (`docs/v1/hard/evidence/HARD-00/control-ledger.csv:17`)
claims money integrity VERIFIED-BASELINE from RC4-09
(`docs/rc4/evidence/RC4-09/RESULT.md`). Re-verified item by item:

### 1a. Checkout / order creation — server-authoritative money — VERIFIED

- Cart mutation boundary accepts purchase _choices_ only. The allowlist
  is `productId, variantSku, quantity, donationAmountMinor, customOptions`
  (POST) / PATCH fields incl. `expectedVersion`
  (`src/modules/commerce/cart-mutation.ts:1-16`); any other key —
  including any price/amount/currency field — is rejected as
  `Unsupported cart field.` (cart-mutation.ts:17). Quantity is a safe
  integer 1–9999 (POST) (cart-mutation.ts:24-30); `donationAmountMinor`
  is the only client money input and is a bounded digit string
  (cart-mutation.ts:44-48).
- Totals are recomputed from the published catalog, never from the
  cart's stored snapshot: `reResolveCart` looks up the current active
  offer per line, takes `unitPriceMinor = matchingOffer.amountMinor`,
  and only _reports_ a price change vs the snapshot
  (`src/modules/commerce/cart.ts:271-307`); donation lines are the one
  exception — buyer-chosen amount clamped _up_ to the offer minimum
  (cart.ts:288-292). Pricing itself is integer BigInt math with an
  authoritative-total check on tax allocations
  (`src/modules/commerce/pricing.ts:186-335`, tax mismatch throws at
  pricing.ts:285-286) and `quoteOrderLines` rejects any line whose
  `unitAmountMinor × quantity ≠ lineAmountMinor`
  (`src/modules/commerce/contracts.ts:40-54`).
- The proposal (quote) route rejects any body key outside
  `customer, shippingAddress, billingAddress, selectedShippingRateId,
consents` (`src/app/(frontend)/api/commerce/proposal/route.ts:107-121`)
  and derives the payable total from `reResolveCart` over server-loaded
  products/promotions (proposal/route.ts:145-180, 395-402).
- Checkout initiation accepts only `proposalId|sessionId +
capabilityId` (`src/app/(frontend)/api/commerce/checkout/initiate/route.ts:50-56`).
  It recomputes the proposal integrity hash and rejects on mismatch or
  cart-version drift (initiate/route.ts:144-164), creates the session
  with `amountMinor = proposal.pricingSnapshot.grandTotalMinor`
  (initiate/route.ts:262-275), and re-asserts
  `session.amountMinor === proposal.pricingSnapshot.grandTotalMinor`
  before creating any intent, throwing `Checkout amount differs from
the immutable proposal.` (initiate/route.ts:378-383). No
  client-supplied amount, price or currency reaches an order or a
  payment intent on any path read.
- Order creation happens only in `finalizeVerifiedOrder`
  (`src/modules/commerce/service.ts:602ff`), from the session/intent/
  proposal records — `amountMinor: input.session.amountMinor`,
  `totalsSnapshot: proposal.pricingSnapshot` (service.ts:655-676) —
  and orders are `create: () => false, update: () => false` at the
  collection layer (`src/collections/Commerce.ts:691-698`), so no API
  caller can mint or edit an order directly.

### 1b. Payment webhooks — dedupe, signatures, ordering — VERIFIED with one GAP (§1b-3)

1. **Signature first, livemode rejected.** The route rate-limits,
   resolves the adapter, then calls `normalizeSignedWebhook(raw,
signature)` and returns 401 on failure before any DB write
   (`src/app/(frontend)/api/commerce/webhooks/[provider]/route.ts:391-393`).
   Both the deterministic HMAC adapter and the Stripe adapter verify
   with `timingSafeEqual` (`src/modules/commerce/payment-provider.ts:444-448`,
   `1170-1196`) and the Stripe normalizers return `null` for
   `event.livemode === true` (payment-provider.ts:1004, 1196).
2. **Durable dedupe with a DB backstop.** One-time events: replay is
   checked by `(providerKey, providerEventId)` find before inboxing
   (webhooks route:398-409); the inbox row is created in
   `payment-webhook-events`, whose collection carries a **unique index
   on `(providerKey, providerEventId)`**
   (`src/collections/Commerce.ts:799`); a create race re-checks and
   returns `{replay: true}` (webhooks route:466-484). Subscription
   events: dedupe by `eventKey = provider:<p>:<eventId>` inside a DB
   transaction under `withExecutionLock`, with `eventKey` unique on
   `subscription-events` (webhooks route:55-72; Commerce.ts:1425).
   The processing job additionally guards on
   `processingState === 'processed'`, runs under a per-attempt
   execution lock on a single concurrency lane, and the attempt record
   itself carries `processedEventIds`, checked first in the reducer
   (`src/modules/commerce/tasks.ts:189-213`;
   `src/modules/commerce/payment-operations.ts:57`).
   Financial events, donation events, refund records and order
   transition-log entries created downstream are each keyed by the
   provider event id / refund reference and filtered-or-found before
   insert (tasks.ts:339-356, 476-560, 596-660), so a duplicate
   _delivery_ cannot create a duplicate _effect_ on the paths read.
3. **GAP (P2) — reducer terminal-state guard is incomplete for
   non-success kinds.** `applyNormalizedPaymentEvent`
   (payment-operations.ts:55-92):
   - duplicate event id → no-op (L57); wrong provider reference →
     throw (L58-59); amount/currency mismatch on success → `unknown`
     (L61-67); stale sequence (`event.sequence <
attempt.lastProviderSequence`) → recorded, state unchanged
     (L68-73); `failed|cancelled` attempt + late `succeeded` →
     `unknown` + quarantine in the task (L74-75; tasks.ts:283-312).
   - But the terminal guard (L76-80) only blocks
     `succeeded|processing|action-required` against a terminal attempt.
     `terminalStates` includes `refunded` and `disputed`
     (payment-operations.ts:46-51), yet a late **`partially-refunded`
     or `failed` event against a `refunded` attempt is not blocked**:
     it falls through to `nextState = event.kind` (L81). Exact
     scenario: attempt reaches `refunded`; a delayed/duplicated
     provider `failed` (or a partial-refund event for an earlier
     partial) arrives with a _new_ event id and no sequence (Stripe
     events carry no sequence — the sequence guard at L68-73 is inert
     when either side is `undefined`, and the reducer never compares
     `occurredAt`). The attempt regresses `refunded → failed` /
     `refunded → partially-refunded`, and the task then maps
     `partially-refunded` back to intent state `paid`
     (tasks.ts:329-338) — a refunded payment intent flips back to
     paid. No test read covers a post-terminal non-success event
     (see §1f).
4. Subscription events have their own stale guard: `applySubscriptionEvent`
   returns the subscription unchanged when sequence or `occurredAt`
   regresses (`src/modules/commerce/subscription-contract.ts:217-226`),
   and the webhook route persists `lastEventSequence/lastEventOccurredAt`
   (webhooks route:329-331). **VERIFIED** for subscriptions.

### 1c. Refund path — retry-safe — VERIFIED with one RESIDUAL

- Refund creation goes through `previewRefund` (integer-minor
  validation, refundable-state allowlist `paid|fulfilling|fulfilled|exception`,
  `requested ≤ captured − alreadyRefunded`, dual-control threshold flag)
  (`src/modules/commerce/payment-operations.ts:94-127`), invoked by the
  admin route (`src/app/(frontend)/api/admin/commerce/refunds/route.ts:192`),
  which also dedupes on a review/idempotency key before creating
  (refunds route:122, 270-283). `commerce-refunds.idempotencyKey` is
  `unique: true` (`src/collections/Commerce.ts:813`).
- `executeRefund` (`src/modules/commerce/refund-execution.ts:235ff`):
  a `succeeded` refund re-runs only the _local_ effects via
  `persistRefundEffects` and returns `replay: true` — it never calls
  the provider twice (refund-execution.ts:244-263). `processing|failed|unknown`
  states also return `replay: true` without re-driving (L264-265) —
  see residual below. The provider call passes the refund's stored
  `idempotencyKey` (L285-291); the Stripe adapter forwards it as the
  `Idempotency-Key` header (payment-provider.ts:716), and the
  deterministic adapter derives the provider refund reference from it
  (payment-provider.ts:436). Amount mismatch from the provider throws
  a non-retryable reconciliation error before any effect (L292-298).
- Local effects are idempotent by construction and run in one DB
  transaction (`persistRefundEffects`, refund-execution.ts:18-200):
  order transition-log entries are filtered by `refundId` before
  re-append (L43-52), intent financial events likewise (L84-99),
  donation reversal uses the deterministic event key
  `operator-refund:<refund.id>` which `reverseDonation` dedupes
  (L112-120; donation-ingestion.ts:296-301), and the correction-receipt
  email/delivery rows are keyed `commerce-refund-receipt:<refund.id>`
  (L144-190). Provider-originated refunds in the webhook task run
  under `withExecutionLock(commerce.refund.order:<id>)`
  (tasks.ts:636-644); the admin route does the same
  (refunds route:321).
- **RESIDUAL (P3):** `executeRefund`'s entry state check is
  read-then-write, not atomic: two concurrent calls that both read a
  pre-`processing` state can both invoke the provider. The provider
  idempotency key above is the backstop (sound for Stripe and the
  deterministic adapter), and both HTTP entry points serialize per
  order with `withExecutionLock`, so no double-charge path was found;
  the residual is defence-in-depth, not a live defect. A `failed`
  refund is also terminal at this seam (`replay: true`, no re-drive);
  recovery is the reconciliation path, by design.

### 1d. Stock / inventory — VERIFIED

- `inventory.ts` is a pure availability policy module
  (`src/modules/commerce/inventory.ts:55-193`); it performs **no**
  decrement and is not the concurrency boundary — the boundary is the
  proposal transaction:
- Proposal creation runs inside `payload.db.beginTransaction()`,
  takes sorted `SELECT … FOR UPDATE` product row locks plus the cart
  row via `lockCommerceStock`
  (`src/modules/commerce/transactions.ts:36-47`;
  proposal route:455-465), re-reads the cart and rejects on version
  drift (`Your cart changed…`, proposal route:466-472), rejects when
  an open checkout already exists for the cart (L473-484), then for
  every tracked variant checks
  `inventoryQuantity − reservedCommerceStock(...) < quantity` →
  409 `InventoryReservationError` (proposal route:501-520), where
  `reservedCommerceStock` sums active, unexpired reservations inside
  the same transaction (transactions.ts:49-60). Reservations are
  created in the same transaction with a TTL bounded by the proposal
  TTL (proposal route:557-575). Two concurrent checkouts for the last
  unit therefore serialize on the product row lock; the loser sees
  the winner's reservation. This matches the RC4-09 integration proof
  (§1f).
- Settlement decrement: `finalizeVerifiedOrder` computes adjustments
  via `inventoryAdjustmentsForOrder`, which skips any line whose key
  `commerce.inventory:<order>:<product>:<sku>` is already in the
  order's transition log (replay-safe) and throws on insufficient
  tracked stock (`src/modules/commerce/service.ts:358-386`). The
  webhook task calls it inside a DB transaction after
  `lockCommerceStock` on the intent's product ids
  (tasks.ts:458-487), and the decrement + `inventory-applied`
  transition-log entries commit atomically with the order's `paid`
  transition (service.ts:682-730). `finalizeVerifiedOrder` has exactly
  one caller (tasks.ts:476) — no unlocked caller exists.
- Abandoned checkouts release reservations via the
  `commerce-abandon-checkouts` task (RC4-09 RESULT.md; tasks.ts:470
  area lock usage confirmed in tree).

### 1e. Donations — VERIFIED with one RESIDUAL

- `ingestDonationEvidence` (`src/modules/commerce/donation-ingestion.ts:41ff`)
  requires provider + event + payment-intent identity (L42-43),
  hashes the canonical evidence and **throws on replay with different
  evidence** for the same event key (L51-56), dedupes on
  `eventKey = provider:<key>:<eventId>` with `donation-events.eventKey`
  `unique: true` (Commerce.ts:1199), races on create re-check the
  raced row and its hash (donation-ingestion.ts:139-161), refuses to
  settle unless the payment intent state is `paid|succeeded` (L175-176),
  binds amount/currency to the intent's server-side money snapshot via
  `assertDonationPaymentBinding` (L177-188), dedupes the donation
  itself by `paymentIntent` lookup + `createOnce` race fallback
  (L189-192, 231-249, 457-472), and never downgrades a settled
  donation on a later pending/failed notice (L162-174). Reversals
  (`reverseDonation`, L269ff) dedupe on their own `eventKey` (L296-301)
  and revoke entitlements/supporter notifications idempotently.
  Donation intents/donations are immutable snapshots at the collection
  layer (`create/update/delete: () => false` + immutable-field hooks +
  `assertDonationTransition`, Commerce.ts:999-1143).
- Its only caller is the payment-event task (tasks.ts:360), which is
  serialized per attempt (§1b-2), so ingestion for one payment intent
  cannot run concurrently with itself through any wired path.
- **RESIDUAL (P3):** there is **no DB unique constraint on
  `donations.paymentIntent`** (the Donations collection,
  Commerce.ts:1067ff, declares no such index) and none on the
  entitlement-perk lookup (`paymentIntent` find-then-create,
  donation-ingestion.ts:251-271). Dedupe is application-level
  find-then-create; it is safe today only because of the serialized
  caller. A future second caller (or a direct service call) racing
  the first could create two donation rows for one payment intent.
  Hardening = unique index + migration (fix F6-5).

### 1f. Test evidence — what it proves vs does not prove

Read, not run (per assignment):

- `tests/unit/rc409-commerce-integrity.test.ts` (266 lines): Stripe
  one-time normalizer livemode rejection + test-mode normalization +
  API-base seam (L12-78); settlement batch identity determinism
  (L79-128); BTCPay credential resolution incl. plaintext refusal in
  production posture (L129-167); subscription renewal orders against a
  fake payload — exactly one renewal per invoice (L168-266).
  **Proves:** pure-seam invariants. **Does not prove:** reducer
  ordering against terminal states, oversell, or anything over HTTP.
- `tests/integration/rc409-commerce-integrity.integration.test.ts`
  (1394 lines): concurrent oversell race — exactly one reservation,
  one paid order, stock ends 0 (L327-377); abandoned-checkout recovery
  (L378-448); mid-payment restart from durable records (L449-513);
  fulfilled-order full refund over the real routes (L514-613);
  100-product pagination (L614-651); POD loop incl. webhook replay
  dedupe (L652-1109); recurring-donation 503 refusal with zero
  persisted state (L1110-1184); renewal orders over the real signed
  webhook route, replay-safe (L1185-1394). **Proves:** the RC4-09
  RESULT.md map at c6a90d3's ancestors still describes this tree's
  wiring (all seams it names were re-read above and match).
  **Does not prove:** live-provider legs (owner-gated, as RESULT.md
  itself states), reducer regression §1b-3, donation double-create
  under a non-serialized caller.
- `tests/unit/commerce-webhook-retry.test.ts` (71 lines): the _admin
  retry route_ for webhook events — queues a verified event without
  mutating payment records, denies foreign operators, rejects
  mismatched attempts, does not replay a processed event (L39-71).
  It is about operator retry, not provider redelivery ordering.
- `tests/unit/refund-reconciliation.test.ts` (142 lines): confirmed
  refund survives local failure and reconciles **without a second
  provider refund** (L88-114); unknown provider outcome stays pending
  and revokes nothing (L115-126); provider amount mismatch is
  quarantined with no effects (L127+). Directly supports §1c.
- `tests/unit/audience-webhook-ordering.test.ts` (117 lines): this is
  the **audience/email** provider-callback reducer, not commerce —
  exact-replay dedupe, stale callback never regresses status or
  suppresses, terminal status never regresses to deferred (L73-117).
  It proves the _pattern_ exists in the codebase for email; it proves
  nothing about payment events. (The commerce gap in §1b-3 is exactly
  the class this suite pins for email and no suite pins for payments.)

**HC-16 disposition: VERIFIED-BASELINE stands** for (a), (c), (d),
(e) and the dedupe/signature half of (b), with GAP §1b-3 (P2) and
RESIDUALS §1c/§1e (P3) filed to this lane. No P0/P1 found.

---

## 2. HARD-04 F-4 — agent-tool idempotency not bound to input/target

Filed at `docs/v1/hard/evidence/HARD-04/BASELINE.md:84-86` and
`RESULT.md:109` (P3). **Confirmed precisely on all three seams:**

### 2a. Durable seam — CONFIRMED

`src/modules/integrations/agent-service.ts`:

- Lookup is by `(tool, idempotency_key)` only:
  `SELECT id, status, output, audit_id, outcome_unknown FROM agent_tool_calls WHERE tool = $1 AND idempotency_key = $2`
  (agent-service.ts:150-157). A `completed` row immediately replays its
  stored output: `if (call?.status === 'completed') return finish('completed', 'completed', call.output, call.id)` (L159).
- The insert stores **no input at all**:
  `INSERT INTO agent_tool_calls (id, run_id, tool, input, status, audit_id, idempotency_key) VALUES ($1,$2,$3,$4,'proposed',$5,$6)` with
  `$4 = JSON.stringify({})` (agent-service.ts:164-172). The race
  fallback re-selects by the same `(tool, key)` pair and replays on
  `completed` (L173-186).
- The seam's input type, `AgentToolInput` (agent-service.ts:19-38),
  **has no tool-input payload field at all** — the operation is an
  opaque `execute: () => Promise<…>` closure, and the only identity
  inputs available are `tool`, `target {siteId, publicationId,
spaceId}`, `run`, `actorId`, `grants`. So today there is literally
  nothing stored that a replay could be checked against: a key reused
  with a different target (different site/publication/space) or a
  different closure replays the first call's output. (The preflight
  scope check in `invokeScopedAgentTool` runs first, so a cross-scope
  replay is denied — but a same-scope, different-record reuse is not:
  e.g. two different content records on one site under one key.)

### 2b. In-memory seam (same file) — CONFIRMED, same defect class

`invokeInMemoryAgentTool`: the dedupe map key is
`` `${input.tool}:${input.idempotencyKey ?? ''}` ``
(agent-service.ts:104) and a hit returns the stored output without
executing (L105-110); the map is populated after execution (L116).
No input, no target in the key.

### 2c. Extension runtime seam — CONFIRMED, same defect class (+ output loss)

`src/modules/extensions/agent-runtime.ts:76-84`: when a key is present
and the manifest's idempotency is not `none`, it searches
`run.toolCalls` for `(tool === toolName && idempotencyKey === key &&
status === 'completed')` and returns `{ run: { ...run, status:
'completed' } }` — the call's stored `input` (which this seam _does_
record, agent-runtime.ts:86-94) is never compared, and the replay
return does not even carry the prior output.

### 2d. Schema — where `agent_tool_calls` lives

Created by raw-SQL migration (not a Payload collection):
`src/migrations/20261205_120000_rc408_ai_enforcement.ts:47-63` —
`input jsonb NOT NULL DEFAULT '{}'::jsonb`, `output jsonb`, plus the
partial unique index `(tool, idempotency_key) WHERE idempotency_key
IS NOT NULL` (L61-62). **Consequence for the fix: no schema change is
required.** The existing `input` column can carry the real canonical
input/binding JSON; the binding hash can live inside that JSON (or be
compared from the stored JSON directly). A new column is optional
ergonomics only. Fix design is in SCOPE.md (fix F6-1…F6-3).

### 2e. Existing tests that pin current behaviour

- `tests/unit/integrations-service.test.ts:47-125` — in-memory seam:
  approval-then-execute-then-replay with key `k` executes **once**
  (`calls === 1`); note all three invocations use the _same_ target —
  no test reuses a key with a different target/input.
- `tests/unit/rc408-ai-enforcement.test.ts:235-261` — `AgentToolRuntime`
  dedupe: same key + same (empty) input executes once; L262-314 pin
  keyless-required refusal. No different-input reuse case.
- `tests/integration/rc408-ai-enforcement.integration.test.ts:283-324` —
  durable seam: second invocation with the same key replays
  `{n: 1}` without re-executing; L326-430 pin approval resume,
  DB rate limit, timeout `outcome_unknown` never re-executes. All use
  an identical (empty) effective input.
- The one production caller, `agent.draft-read`
  (`src/app/(frontend)/api/admin/integrations/route.ts:1456-1545`),
  passes **no idempotencyKey at all** and the manifest
  (`content.draft.read`, agent-runtime.ts:158-172) declares
  `idempotency: 'none'` — so the defect is **latent**, not reachable
  through the only mounted tool today. Severity stays **P3** as
  filed; it becomes live the moment a second tool (e.g.
  `payments.refund`, manifest at agent-runtime.ts:188-201,
  `idempotency: 'required'`, `approval: 'always'`) is mounted through
  any of the three seams.

---

## 3. Import — preflight, stale-plan rejection, ID preservation

### 3a. Portable import (`src/modules/portability/`) — GAP (P2): preflight is advisory; execute overwrites blindly

- Preflight itself is strong: `preflightPortableManifest`
  (`src/modules/portability/preflight.ts:242ff`) is read-only,
  classifies slug / unique-key / identity / identity-identical /
  intra-manifest collisions against the target's unique constraints
  (table at preflight.ts:72-103), computes the transitive dependent
  (cascade) set for every root collision (preflight.ts:371-403), and
  records the _possible_ resolutions (`skip|rename|overwrite`) as data
  only — "it never decides" (preflight.ts:5-14).
- **But execution ignores it.** `importPortableManifest` re-runs
  preflight for reporting and states the contract in its own comment:
  preflight "NEVER changes which records are attempted: a colliding
  record is still written (and still fails) exactly as before"
  (`src/modules/portability/workflow.ts:96-105`). There is no
  preflight token/fingerprint, no target-state hash, and no
  comparison between the state preflight saw and the state at write
  time — a plan preflighted at T1 executes at T2 against changed
  target state with no stale-plan rejection. The only staleness guard
  in the workflow is the _checkpoint_ source checksum (workflow.ts:112-113),
  which binds the checkpoint to the **source archive**, not to the
  target.
- The real store then overwrites: in `src/scripts/portability.ts:247ff`,
  `write()` finds the existing row (via the id map) and calls
  `payload.update` with the full remapped source data
  (portability.ts:347-356) — an identity-collision ("would-update")
  record is silently overwritten, including fields the target edited
  after the export. Unique-key collisions fail only if the DB
  constraint happens to reject the write; failures surface by name
  from the preflight report (workflow.ts:225-240) but are not
  prevented.
- **Default is non-destructive only at the CLI layer:** workflow
  `dryRun` defaults to `true` (workflow.ts:108) and the CLI writes
  only with `--apply` (portability.ts:419-424). With `--apply`, the
  behaviour above is unconditional — there is no per-collision
  resolution input at all (no skip/rename choice is accepted by
  `importPortableManifest`'s options, workflow.ts:88-92).
- **Original IDs are NOT preserved** on the Payload path: the CLI
  store's own comment states Payload's Postgres adapter assigns ids
  itself, so imported rows live under new ids tracked in an
  `idMap` and references are rewritten through it
  (portability.ts:100-107, 247-256, write at 358-365). Versions are
  carried only insofar as they are ordinary fields inside
  `record.data` — there is no version-preservation or
  version-conflict check. `deterministicImportId` /
  `portableIdentityMap` exist (`src/modules/portability/contracts.ts:254`,
  workflow.ts:268-275) but the CLI store does not use them as the
  written id. Whether this violates contract depends on the consumer:
  the manifest contract (`contracts.ts`) treats source ids as
  identity for collision purposes, so the current behaviour is a
  named gap against the HARD-06 acceptance line "preserve original
  IDs/versions where contract requires", not a silent bug in a
  vacuum.

### 3b. Legacy migration — the contrasting VERIFIED seam

The WordPress conversion apply path does what §3a lacks:
`src/modules/portability/legacy-migration/conversion-apply.ts:16-40`
documents and implements an expected target revision that "refuses
the apply when the target moved", persistent identity bindings, and a
three-way re-import comparison (previous generated output vs current
target vs new source) where a locally edited target wins and the
conflict is surfaced, never silently overwritten. Theme staging
refuses to overwrite an existing layout path and rollback verifies
the theme state still equals the staged snapshot
(`src/modules/portability/legacy-migration/wordpress-theme-apply.ts:16-32`).
**VERIFIED** — and the pattern Worker B should mirror for §3a.

---

## 4. Editing / version conflicts; publishing & revision state machines

- **Payload native versions/drafts are not enabled anywhere:** no
  collection in `src/collections/*.ts` declares a `versions:` config
  (searched at this tree). The revision system is application-level:
  `revision-records` are append-only evidence — `create/update/delete:
() => false` via the API, unique `(article, sequence)`, immutable
  flag, restore creates a _new_ record linked to the retained one
  (`src/collections/Publishing.ts:1721-1760`).
- **Content DOES have optimistic concurrency — for authenticated
  editorial saves.** `guardEditorialReviewWrite`
  (`src/modules/editorial/review-write-guard.ts:16-41`): on update
  inside a transaction it takes `SELECT updated_at … FOR UPDATE` on
  the content row and throws **409** `Another editor saved this
content. Reload before saving your changes.` when the row's
  `updated_at` differs from `originalDoc.updatedAt`.
  `lockEditorialOperation` (review-write-guard.ts:71-90) additionally
  sets `overrideLock = false` (Payload document locking honoured) and
  takes the row lock before lock checks. Both are wired on the
  Content collection (`src/collections/Publishing.ts:1069, 1110`).
  The creator-studio draft path has its own `updatedAt` guard:
  `creatorDraftGuard` compares site/owner/space/**updatedAt** and
  throws `Draft unavailable.` on any mismatch
  (Publishing.ts:1086-1112; set at
  `src/modules/creator-studio/workspace.ts:272`).
- **GAP (P2, proportionate): outside `content`, last-write-wins is
  total.** No other collection or admin/API update path read carries
  a version/`expectedVersion`/`updatedAt` check — taxonomy, products,
  catalog, merchant config, monetization records etc. silently
  overwrite concurrent edits. The one non-content exception is the
  **cart**: PATCH accepts `expectedVersion` and 409s on mismatch
  (`src/app/(frontend)/api/commerce/cart/route.ts:425-431`), but the
  check runs **only when the client supplies it**
  (`expectedVersion !== undefined`, cart route:425; field optional in
  `src/modules/commerce/cart-mutation.ts:33-37`) — omit it and the
  write is unconditional.
- **Publishing state machine — partial guards, no transition table.**
  Content `status` is a plain field; there is no
  `canTransition`-style guard for publish/unpublish/delete on content.
  What exists: `guardEditorialReviewWrite` blocks _direct_ transitions
  into `review|approved|rejected` (must use the review queue, 403),
  blocks staff-role direct transitions into `published|scheduled`
  (403), protects workflow history from direct edits, and resets
  `status → draft` when the body of an approved/in-review/rejected
  record is edited (review-write-guard.ts:42-68). Invalid transitions
  outside those cases (e.g. `published → draft` by an authorized
  publisher role, `archived → published`) are not rejected by any
  guard read. Deletion of content is guarded only for hierarchy
  (`protectHierarchyDelete('content')`, Publishing.ts:1113 area).
  By contrast, donations and sponsorships _do_ have explicit
  transition tables enforced in hooks
  (`src/modules/commerce/donations.ts:102-127`;
  `src/modules/monetization/sponsorship.ts:48-54`). Disposition:
  **GAP (P3)** for content — the money/membership-adjacent machines
  are guarded; the editorial one is role-guarded but not
  transition-guarded.

---

## 5. Spot-checks — subscriptions, memberships/standing, consent, deletion, audit

- **Subscriptions — VERIFIED.** State machine in
  `subscription-contract.ts:193-245` (`applySubscriptionEvent` +
  stale guards §1b-4); webhook path is transactional + locked +
  event-deduped (§1b-2); renewal orders are exactly-one-per-invoice
  (`SUB-<id>-INV-<invoiceReference>` keying, RC4-09 RESULT.md; unit
  rc409 L168-266 + integration L1185-1394 re-read). Plan revisions are
  immutable published snapshots (`publishPlan`,
  subscription-contract.ts:108-140; `plan-revisions` delete/update
  restricted, Commerce.ts:1279ff).
- **Deletion of money records — VERIFIED.** Every financial record
  collection sets `delete: () => false`: payment-attempts,
  payment-intents, orders (also `create/update: () => false`),
  payment-webhook-events, commerce-refunds, commerce-disputes,
  reconciliation cases, donation-intents, donations, donation-events,
  entitlements, plan-revisions, subscriptions, subscription-events,
  digital-delivery grants/events, pod-jobs, manual-fulfillment
  packages (`src/collections/Commerce.ts:573, 627, 695, 766, 805, 836,
859, 1003, 1071, 1148, 1240, 1295, 1341, 1418, 1437, 1461, 1534,
1566, 1618`). **RESIDUAL (P3):** the non-money neighbours that use
  the shared `base()` access (Commerce.ts:31-44) — products, carts,
  supporters, donation-campaigns, merchant-connections — remain
  hard-deletable by a site operator (`delete: operatorSiteReadAccess`).
  Deleting a supporter or campaign does not cascade-check the
  (undeletable) donations that reference it.
- **Audit — partial.** Money paths carry append-style logs with
  references: order `transitionLog` (kind + refund/event ids +
  amounts, service.ts/tasks.ts/refund-execution.ts:43-52),
  refund/dispute `auditLog` json (Commerce.ts:829, 851), donation
  events as an append-only ledger. There is **no generic
  before/after audit** for catalog/product/price or admin edits
  outside content's revision-records. **GAP (P3)** against the HARD-06
  line "audit changes with before/after references excluding
  secrets" — holds for money + content, not for catalog/admin.
- **Memberships / standing / consent — OUT-OF-SCOPE for deep audit in
  this lane** (spot-check only, per assignment): no money-moving path
  read routes through standing/consent state — checkout consent is a
  recorded snapshot on the proposal (terms/privacy must both be true
  or the quote is rejected, proposal route:126-132; snapshot persisted
  at proposal route:415-435 and copied to the order as
  `termsSnapshot`, service.ts:671-676), and entitlement effects of
  money events flow only through the deduped paths in §1. No
  integrity defect touching money/membership was found in the
  spot-check; a full standing/consent state-machine audit belongs to
  its own lane.

---

## Summary of dispositions

| #    | Item                                                                                     | Disposition                                                       |
| ---- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1a   | Server-authoritative price/currency/quantity/totals                                      | VERIFIED                                                          |
| 1b   | Webhook signature + dedupe + duplicate-effect safety                                     | VERIFIED                                                          |
| 1b-3 | Reducer: post-terminal `partially-refunded`/`failed` regresses `refunded` attempt/intent | **GAP P2**                                                        |
| 1c   | Refund retry-safety                                                                      | VERIFIED (RESIDUAL P3: non-atomic entry check)                    |
| 1d   | Stock: transactional reserve + replay-safe decrement                                     | VERIFIED                                                          |
| 1e   | Donation dedupe                                                                          | VERIFIED (RESIDUAL P3: no DB unique on `donations.paymentIntent`) |
| 1f   | RC4-09 test evidence                                                                     | VERIFIED as scoped; gaps named                                    |
| 2    | F-4 agent idempotency (durable + in-memory + runtime seams)                              | **GAP P3 (confirmed, latent)**                                    |
| 3a   | Portable import: stale preflight / blind overwrite / ID preservation                     | **GAP P2**                                                        |
| 3b   | Legacy conversion apply stale-revision guard                                             | VERIFIED                                                          |
| 4    | Content optimistic concurrency                                                           | VERIFIED (content + creator drafts)                               |
| 4    | Version checks everywhere else; cart check optional                                      | **GAP P2**                                                        |
| 4    | Content publish transition table                                                         | GAP P3                                                            |
| 5    | Subscriptions                                                                            | VERIFIED                                                          |
| 5    | Money-record deletion impossible                                                         | VERIFIED (RESIDUAL P3: neighbour collections deletable)           |
| 5    | Before/after audit                                                                       | GAP P3 (money+content only)                                       |
| 5    | Standing/consent deep audit                                                              | OUT-OF-SCOPE (spot-check clean)                                   |

No P0 or P1 findings.
