# HARD-06 — Scope, dispositions, and ordered fix list for Worker B

Program: V1-HARD-01, lane HARD-06 — "Data integrity, commerce and
high-impact mutations" (adopted plan, 2026-12-05).
Tree: `v1-hard-06-data-integrity` at base `c6a90d3`.
Worker A = analysis only (this document + BASELINE.md). Worker B
implements the fixes below. Full evidence for every disposition is in
`BASELINE.md` (same directory); section references below point there.

## Scope as adopted

- Map critical state machines: publishing, revisions, orders /
  payments / refunds, subscription changes, stock, donations,
  memberships, consent, standing, permissions, deletion.
- Verify server-authoritative price, currency, quantities, order
  totals, provider signatures and webhook state transitions;
  transaction boundaries; durable unique/idempotency constraints;
  concurrency. Duplicate or out-of-order webhook events must not
  create duplicate effects.
- Non-destructive import (owner ruling): preview collision classes,
  dependent objects, remapping; reject stale preflight against
  changed target state; preserve original IDs/versions where contract
  requires; no blind overwrite.
- Version/conflict checks for editing/administration; reconcile
  partial external operations; audit changes with before/after
  references excluding secrets.
- Acceptance: monetary and content invariants hold after retry, race
  and failure; no silent overwrite or double charge.

## Per-item disposition (summary; evidence in BASELINE.md)

| Item                                                                                                                                                | Disposition                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| HC-16 money integrity (checkout, signatures, dedupe, refunds, stock, donations)                                                                     | VERIFIED-BASELINE stands (BASELINE §1a–1f), except the two items below |
| Payment reducer post-terminal regression                                                                                                            | **GAP P2** (BASELINE §1b-3) → fix F6-4                                 |
| Portable import stale preflight / blind overwrite / IDs                                                                                             | **GAP P2** (BASELINE §3a) → fixes F6-6, F6-7                           |
| Version/conflict checks outside content                                                                                                             | **GAP P2** (BASELINE §4) → fix F6-8 (scoped)                           |
| HARD-04 F-4 agent idempotency binding (all three seams)                                                                                             | **GAP P3, confirmed, latent** (BASELINE §2) → fixes F6-1…F6-3          |
| Refund entry atomicity; `donations.paymentIntent` unique; neighbour-collection deletion; content transition table; catalog/admin before-after audit | GAP/RESIDUAL P3 (BASELINE §1c, §1e, §4, §5) → fixes F6-5, F6-9…F6-11   |
| Legacy conversion apply; subscriptions; money-record deletion ban; content optimistic concurrency                                                   | VERIFIED — no work                                                     |
| Standing/consent deep state-machine audit                                                                                                           | OUT-OF-SCOPE for this lane (spot-check clean, BASELINE §5)             |

No P0/P1 findings. Nothing in this lane blocks any other lane.

---

## Ordered fix list for Worker B

Order is by severity, then by dependency. Each fix names files, the
change, the negative test to add, and whether a migration is needed.

### F6-1 (P3, F-4) — Bind the durable agent idempotency key to its operation

Files: `src/modules/integrations/agent-service.ts`,
`src/app/(frontend)/api/admin/integrations/route.ts` (the one caller),
new unit/integration tests (below).

Design (decided here so B does not re-litigate):

1. **Give the seam an input.** Add an optional field to `AgentToolInput`
   (agent-service.ts:19-38):
   `toolInput?: Record<string, unknown>` — the canonical tool input
   (for `agent.draft-read`: `{ contentId }`; the target is already a
   separate field). The route caller passes
   `toolInput: { contentId }` (integrations route:1494ff).
2. **What is stored.** On insert, store in the existing `input` jsonb
   column (migration `20261205_120000_rc408_ai_enforcement.ts:50` —
   `input jsonb NOT NULL DEFAULT '{}'`) the canonical binding object:
   `{ v: 1, toolInput: <canonical toolInput ?? {}>, target: { siteId,
publicationId ?? null, spaceId ?? null }, bindingHash }` where
   `bindingHash = sha256(canonicalJSON({ tool, toolInput, target }))`
   using the sorted-key canonical stringify already used for evidence
   hashing in `src/modules/commerce/donation-ingestion.ts:19-27`
   (extract/share it rather than duplicating a third copy).
   **No new column, no migration** — the `input` column exists and
   today only ever receives `JSON.stringify({})`
   (agent-service.ts:166-172).
3. **What is compared.** Every replay lookup (the pre-check at
   agent-service.ts:150-162 and the insert-race re-select at
   L173-186) must also select `input`, recompute the caller's
   `bindingHash`, and compare:
   - hash matches → current behaviour (replay `completed`, refuse
     re-execution of `timed-out`, resume `awaiting-approval` only with
     approval);
   - **hash mismatch → refuse**: return `denied` with a distinct audit
     status (e.g. `idempotency-key-reuse`) and error
     `Idempotency key was already used for a different tool input or target.`
     Never replay the stored output; never silently re-execute —
     especially not for a `required`-idempotency / `approval: 'always'`
     tool such as `payments.refund`. Do not create a second call row
     (the unique index forbids it); the refusal is recorded on the run
     audit only.
   - Legacy rows whose stored `input` is the literal `{}` (everything
     written before this fix): treat as _unbound_ — replay is allowed
     only when the caller also presents no binding (no `toolInput`
     and a target equal to the run's scope is not checkable, so:
     allow, but stamp the row's `input` with the caller's binding on
     that contact so subsequent replays are checked). Document this
     one-generation grace in the code comment; do not backfill.
4. **Scope note.** The lookup stays `(tool, idempotency_key)` — the
   unique index already enforces one row per pair; the binding check
   is what changes. Cross-run reuse is the point of the durable seam,
   so do not add `run_id` to the lookup.

Negative tests to add:

- Unit (`tests/unit/integrations-service.test.ts` style, in-memory
  seam — see F6-2): same key, different target → second call denied,
  executor count stays 1, first output NOT returned.
- Integration (`tests/integration/rc408-ai-enforcement.integration.test.ts`,
  beside the replay test at L283): durable seam — same key, different
  `toolInput` → `denied`, exactly one `agent_tool_calls` row, executor
  count 1; same key + same binding → still replays (existing test
  must stay green).
- Existing tests that pin current behaviour and must keep passing:
  `tests/unit/integrations-service.test.ts:47-125`,
  `tests/integration/rc408-ai-enforcement.integration.test.ts:283-430`,
  `tests/unit/rc408-ai-enforcement.test.ts:235-314` (runtime seam —
  see F6-3).

Migration needed: **N**.

### F6-2 (P3, F-4) — Same binding in the in-memory seam

Files: `src/modules/integrations/agent-service.ts`
(`invokeInMemoryAgentTool`, L52-118).

Change: the caller-owned `completed` map currently keys
`` `${tool}:${key}` `` and stores only the output (L104-116). Change
the stored value shape to `{ bindingHash, output }` computed exactly
as F6-1 (same helper), and apply the same compare/refuse rule on a
hit with a different hash. Keep the map's external type compatible:
it is constructed by callers as `Map<string, Record<string, unknown>>`
(integrations route passes `new Map()`); store the wrapper inside
the record (`{ __bindingHash, output }` is _not_ acceptable — the
returned `output` must remain the tool's own output object). Preferred
shape: keep `completed` for outputs and add an optional parallel
`completedBindings?: Map<string, string>` on `AgentToolInput`; when
absent (legacy test doubles), fall back to today's behaviour. Route
caller passes both maps.

Negative test: unit — same key, different `target.siteId` through
`invokeIntegrationAgentTool` without a payload (in-memory path) →
denied, executor runs once. Existing test
`tests/unit/integrations-service.test.ts:47-125` (same target, key
`k`, executes once) must stay green.

Migration needed: **N**.

### F6-3 (P3, F-4) — Same binding in the extension runtime seam

Files: `src/modules/extensions/agent-runtime.ts` (L76-84).

Change: this seam _does_ record each call's `input` on
`run.toolCalls` (L86-94), so compare directly: a prior completed call
matches only if `call.tool === toolName && call.idempotencyKey ===
key && canonicalHash(call.input) === canonicalHash(input) &&
call.status === 'completed'`. On key match with a different input
hash, return a `denied` tool call (use the existing `deny()` helper)
instead of the silent `completed` return. (Separately, note for the
implementer: today's replay return drops the prior output entirely —
returning the prior call's `output` on a true match is an improvement
in scope for this fix, since the runtime's run shape carries it.)

Negative test: unit in `tests/unit/rc408-ai-enforcement.test.ts`
beside L235 — same key, different input `{ orderId: 'o-2' }` after
`{ orderId: 'o-1' }` completed → denied, executor count 1. Existing
same-input dedupe test (L235-261) must stay green.

Migration needed: **N**.

### F6-4 (P2) — Payment reducer: terminal states are terminal for every kind

Files: `src/modules/commerce/payment-operations.ts` (L46-92),
tests in `tests/unit/rc409-commerce-integrity.test.ts` (new describe
for the reducer — none exists today).

Change: in `applyNormalizedPaymentEvent`, once the attempt is in a
terminal state (`failed, cancelled, refunded, disputed` — and treat
`succeeded` as terminal for non-refund/non-dispute kinds), a later
event may only _record_ itself in `processedEventIds`; it must not
change `state`, except for the explicitly legitimate exits from
`succeeded`: `partially-refunded`, `refunded`, `disputed` (and
`refunded` after `partially-refunded`). Concretely:

- `refunded` attempt + `partially-refunded|failed|succeeded|processing`
  event → state stays `refunded`.
- `disputed` attempt + `failed|processing` → stays `disputed`.
- `failed|cancelled` + `succeeded` → keep today's `unknown` +
  quarantine behaviour (payment-operations.ts:74-75; tasks.ts
  quarantine) — do not weaken it.
- Keep the amount/currency-mismatch → `unknown` rule ahead of this
  guard, and keep the stale-sequence rule. Also compare
  `occurredAt`: if the event's `occurredAt` is older than the
  attempt's last applied event and the event would move the state
  _backwards_ along `processing → succeeded → partially-refunded →
refunded`, record-only. (The attempt snapshot needs a
  `lastEventOccurredAt` field — it is a pure type in
  payment-operations.ts:4-19, persisted by the task alongside
  `lastProviderSequence`, tasks.ts:266-280; the Payload
  `payment-attempts` collection already stores free-form provider
  sequence fields — check before assuming a migration; if a new
  persisted field is required, it is a Payload field addition, not a
  hand migration.)

Negative tests (unit, pure reducer): (1) `refunded` + late
`partially-refunded` (new event id) → state `refunded`, intent
mapping in the task therefore never flips back to `paid`;
(2) `refunded` + late `failed` → `refunded`; (3) `succeeded` +
`partially-refunded` → `partially-refunded` (legitimate path stays);
(4) `partially-refunded` + `refunded` → `refunded`;
(5) existing behaviours: duplicate id no-op, mismatch → `unknown`,
terminal-success conflict → `unknown`.

Migration needed: **N expected** (verify the `payment-attempts`
field question above; if a field must be added, flag it in the PR
rather than hand-writing SQL).

### F6-5 (P3) — DB backstop for donation dedupe

Files: `src/collections/Commerce.ts` (Donations collection,
L1067ff), a new migration under `src/migrations/` following the
repo's dated naming, tests.

Change: add a unique index on `donations.paymentIntent` (and consider
the same for the donation-perk entitlement lookup key,
donation-ingestion.ts:251-271). Before writing the migration, B must
check for pre-existing duplicate rows in the upgrade path and make
the migration fail loudly (not silently dedupe money records) if any
exist — fresh-install and upgrade acceptance both run migrations in
CI.

Negative test: integration — two concurrent `ingestDonationEvidence`
calls with identical settled evidence (bypassing the task lane) →
exactly one `donations` row, second call returns `duplicate`/`settled`
with the same donation id.

Migration needed: **Y** (unique index; see duplicate-check caveat).

### F6-6 (P2) — Portable import: bind execution to a fresh preflight; no blind overwrite

Files: `src/modules/portability/workflow.ts`,
`src/modules/portability/preflight.ts`,
`src/scripts/portability.ts` (store + CLI options).

Change (mirror the legacy conversion-apply pattern, BASELINE §3b):

1. `importPortableManifest` gains a required resolution policy in its
   options: `onCollision: 'abort' | 'skip'` for the `--apply` path,
   defaulting to **`abort`**; `dryRun` behaviour unchanged. A record
   with a root collision finding (any class except
   `identity-identical`, which is a no-op skip) is never written
   under `abort` (whole run stops before any write if any root
   collision exists — preflight already runs before writes) and is
   skipped (with its dependents reported blocked, using the existing
   `blockedBy` cascade) under `skip`. `overwrite` is **not** offered:
   the owner ruling for this lane is non-destructive import; an
   explicit overwrite mode is an owner decision, not B's to add.
2. **Stale-plan rejection:** the preflight used for the decision must
   be the one computed inside `importPortableManifest` at execute
   time (it already is — workflow.ts:100-105) **and** the CLI
   `preflight` command's report gains a target fingerprint:
   `targetFingerprint = sha256(canonical(sorted [collection/id/checksum(data)
for every listed target row]))` computed by
   `preflightPortableManifest` from the same `list`/`read` probes it
   already performs. `--apply` accepts an optional
   `--expect-preflight <fingerprint>`: when supplied, execution
   recomputes the fingerprint and **refuses before any write** if it
   differs (`Preflight is stale: target state changed since the
report was produced.`). When not supplied, execution proceeds on
   its own fresh preflight under rule (1) — a changed target can
   still change the collision set, but can no longer be silently
   overwritten.

Negative tests: unit (workflow, fake store) — (a) target row mutated
between an initial preflight and execute with
`--expect-preflight` → throws, zero writes; (b) identity-collision
record under default policy → run aborts, zero writes, finding
named; (c) `skip` policy → colliding record + its dependents not
written, non-colliding records written, report names both;
(d) `identity-identical` record → skipped as no-op, run succeeds.
Existing portability tests must stay green (search `tests/` for
`importPortableManifest` / `preflightPortableManifest` suites before
changing signatures — make new options optional-with-defaults at the
workflow layer except the collision policy default, whose change is
the point of the fix; update any test that relied on
overwrite-on-collision explicitly).

Migration needed: **N**.

### F6-7 (P2, depends on F6-6) — Portable import: ID/version preservation statement

Files: `src/scripts/portability.ts`, `docs` note in the import report.

Change: the written-id divergence (BASELINE §3a) is currently silent.
With F6-6 in place, make the import report always include the full
`sourceId → writtenId` map (the store already maintains `idMap`,
portability.ts:107) and the per-record source checksum from the
manifest, so a consumer that requires original IDs can detect the
remap instead of discovering it later. Do **not** attempt to force
Payload to honour source ids in this fix — that is an adapter-level
change with its own risk; the deliverable here is that the remap is
explicit, complete, and in the report. If the parent lane wants true
ID preservation, it is a separate owner-scoped item.

Negative test: unit/CLI-level — an import report for a two-record
manifest contains both id mappings and both checksums.

Migration needed: **N**.

### F6-8 (P2, scoped) — Version checks: make the cart check mandatory; extend the content pattern to catalog writes

Files: `src/app/(frontend)/api/commerce/cart/route.ts`,
`src/modules/commerce/cart-mutation.ts`,
`src/modules/commerce/catalog-write.ts` (and its callers).

Change, in two bounded steps (do not boil the ocean — every other
collection is explicitly out of this fix):

1. Cart PATCH: `expectedVersion` becomes required for state-changing
   PATCHes (line quantity / coupon / rate changes). Missing →
   400 `expectedVersion is required.` Update `validateCartMutation`
   accordingly and the cart client caller(s) to always send it.
2. Catalog/product writes: apply the content pattern
   (`guardEditorialReviewWrite`, review-write-guard.ts:16-41 —
   `updatedAt` compare under a row lock, 409 on drift) to the product
   update path via `catalog-write.ts` validation, requiring the
   caller's seen `updatedAt` and 409ing on mismatch.

Negative tests: (1) cart PATCH without `expectedVersion` → 400;
stale version → 409 (existing behaviour, keep pinned); current
version → succeeds. (2) product update with a stale `updatedAt` →
409 and the stored product is unchanged; with the current one →
succeeds.

Migration needed: **N**.

### F6-9 (P3) — Refund entry: claim the state transition atomically

Files: `src/modules/commerce/refund-execution.ts` (L235-285).

Change: replace the read-then-write state claim with a conditional
update (only transition to `processing` when the current state is
the expected pre-execution state; if the conditional update loses,
re-read and follow the `succeeded`/in-flight replay branches). Keep
the provider idempotency key as the second line of defence.

Negative test: unit — two concurrent `executeRefund` calls on one
refund (fake payload + fake provider) → provider `refund` invoked
exactly once.

Migration needed: **N**.

### F6-10 (P3) — Content publish transition table

Files: new guard beside `src/modules/editorial/review-write-guard.ts`,
wired in `src/collections/Publishing.ts` (Content hooks).

Change: add an explicit `canTransitionContentStatus(from, to)` table
for `content.status` (draft/review/approved/rejected/scheduled/
published/archived and peers as they exist on the collection),
enforced in a beforeChange hook for direct writes; editorial-workflow
actions (which already run under `context.editorialWorkflowAction`)
keep their existing path. The table's exact edges are B's design
work, but `archived → published` and `published → draft` direct
writes must not pass silently — they go through the same
unpublish/republish actions as every other transition.

Negative test: unit — direct update `published → draft` and
`archived → published` rejected; `draft → review` via the workflow
context still works.

Migration needed: **N**.

### F6-11 (P3) — Deletion guard for money-adjacent neighbours + audit note

Files: `src/collections/Commerce.ts` (Supporters, DonationCampaigns).

Change: before deleting a supporter or donation-campaign, refuse
(hook `beforeDelete`) when any `donations` row references it —
money records are undeletable (BASELINE §5), so their referents must
not silently disappear. Products/carts/merchant-connections are
explicitly out (operational records with their own lifecycles).
The catalog/admin before-after audit gap (BASELINE §5) is **not**
fixed here: it needs an owner-level call on audit scope; B records
it as a named follow-up in the lane RESULT, not code.

Negative test: unit/integration — delete supporter with a donation →
refused; delete supporter with none → succeeds.

Migration needed: **N**.

---

## Out of scope for Worker B (do not expand)

- Live-provider money legs (Stripe/BTCPay/Printful live accounts) —
  owner-gated, unchanged from RC4-09.
- Recurring donation origination — a feature, not an integrity fix
  (the 503 refusal is the shipped contract).
- True source-ID preservation in portable import (F6-7 makes the
  remap explicit; forcing ids is a separate owner-scoped item).
- Standing/consent/permissions deep state-machine audits — their own
  lanes; this lane spot-checked them clean for money adjacency.
- Generic before/after audit for all admin edits — owner scope call
  (see F6-11 note).
- HARD-04 F-5 (tool-input schema validation) — belongs to HARD-05,
  not this lane; F6-1's binding hash is not a substitute for it.
