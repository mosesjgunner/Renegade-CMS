# SITE-02 PX-10 — Goals and funnel analytics: DESIGN

**Base:** fresh main `79d58661` (merge of PR #294) · **Branch:** `v1-site-02-px10-analytics`
**Governing:** draft §8 PX-10 row + §9 gates + §5.1 (goal builder, privacy-aware funnel report); adoption reconciliation (NOT 1.0 scope; ratified PERF budgets govern; SITE is Harbor's lane); CX-00 gap ledger §2/§5 PX-10 seam list; owner freeze direction (wire existing seams, do not expand the feature list).

## 1. What the survey found (evidence, not assumption)

- **One event store, two doors.** `PayloadAnalyticsEventStore` is the only writer. Canonical outcomes enter server-side through `recordBrowserOutcome` (forms route, checkout status route) _after_ the canonical record persists — `trusted: true`, `grain: 'canonical-outcome'`, `reconciliation: 'persisted'`, dedupe key `source:<collection>:<id>`. Client observations enter through `POST /api/analytics/collect` from the consent-gated `ConsentManager` island — `trusted: false`, `grain: 'client-observation'`, `reconciliation: 'unverified'`. Both doors apply the same consent discipline: signed consent cookie, internal-actor exclusion, bot filter, current-consent check against policy + persisted consent records, site-scoped subject-hash identity (never caller-supplied IDs).
- **The reconciliation engine is the only counting path.** `summarizeOperatorEvents` counts a conversion only when a trusted event's `sourceEventId` matches a canonical record (paid order / form submission), once per canonical source (PR #292); `loadOperatorReport` additionally verifies form-submit events against actual `form-submissions` rows in the window. PX-10 consumes this engine's verified event set; it does not recount.
- **Goals already have a store; nothing evaluates them.** The `analytics-goals` collection (site-scoped `key`, `name`, `eventTypes` json, `definition`, `enabled`; operator access; unique site+key) exists and is editable in the admin, but no code validates its `eventTypes` or computes anything from it. PX-10 adds validation + evaluation + reporting over this store. No new collection, no migration.
- **The funnel surface already exists.** `/api/admin/telemetry/funnel` (operator-gated, grant-checked) returns campaign funnels. PX-10 extends its response with a `goals` section — no parallel route, no second report.
- **The filed-forward gaps are real.** Overlay open/close (PX-09) execute only inside `InteractionRuntime` (`applyOpenOverlay`/`closeOverlay`) and are recorded nowhere; the collect allowlist has no overlay or product event. Product-carousel clicks (PX-08) render server-side slides with no product identity in the DOM and no event seam.

## 2. Event-stream additions (the minimal approved addition)

The existing seam is extended, not replaced:

1. **Vocabulary:** `overlay_open` and `overlay_close` join `EVENT_TYPES`. `product_click` already exists in the vocabulary but was unreachable from the browser; it becomes collectable. Event types are stored as text — no schema migration.
2. **Collect route:** the allowlist gains exactly those three types, and the route accepts one new bounded field, `contentId` (`^[a-zA-Z0-9_-]{1,100}$`, the same pattern the route already applies to event ids), stored as `context.contentId`. Everything else about the route — consent, origin, site match, bot/internal exclusion, subject-hash identity, dedupe, retention stamping — is untouched, so the new events inherit consent gating identical to the existing client observations, and the CX-00 fixture's standard ("consent gating identical to `recordBrowserOutcome`") is met by construction: same cookie, same current-consent check, same store, same identity derivation.
3. **Client bridge:** a new public-surface module `src/modules/analytics/beacon.ts` defines the `renegade:analytics-event` window event and a typed `emitAnalyticsBeacon()` helper. Producers dispatch; they never fetch. The only forwarder is `ConsentManager`, inside the same consent-gated effect that already sends page views — no consent, no listener, no beacon. The server re-checks consent regardless, so a forged dispatch still records nothing.
   - `InteractionRuntime` emits `overlay_open` only when an overlay actually opens (after the PX-09 frequency-cap check passes) and `overlay_close` only when an open overlay actually closes, with `contentId` = the target's `data-block-id`.
   - The product carousel slide article gains `data-product-id`; `ConsentManager`'s existing delegated click listener additionally emits `product_click` with that product id when a click lands on a product link inside a `commerce.product-carousel` block. Generic internal clicks keep recording exactly as before.
4. **Trust posture:** overlay and product events are client observations (`trusted: false`, `reconciliation: 'unverified'`). They can open a funnel step; they can never _be_ a conversion. Canonical steps in a funnel count only the operator report's verified trusted events (§3).

## 3. Goal definitions owners can actually set

- **Contract:** `src/modules/analytics/goals.ts` parses an `analytics-goals` row into a typed `GoalDefinition`: an ordered list of 2–8 steps; each step is an event type from `EVENT_TYPES`, optionally narrowed by a `contentId` (a block id for overlay steps, a product id for product steps). Parse failures return explicit reasons, never a silent zero.
- **Write-time validation:** the collection's `eventTypes` field gains a Payload `validate` that enforces the same contract, so a definition with an unknown event type or a single step is refused in the admin with a readable message instead of silently never firing.
- **Presets:** `GOAL_PRESETS` in the same module — three definitions an owner can copy verbatim into a goal row: _Overlay to lead_ (`page_view → overlay_open → form_submit`), _Product purchase_ (`page_view → product_click → payment_completed`), _Direct lead_ (`page_view → form_submit`). Presets are offered in the funnel response as data; they are never auto-evaluated as if the owner had chosen them.
- **Honest target limits:** a step can target only what events actually carry — `contentId` for overlay/product steps, nothing else. There is no per-form targeting: canonical form events identify the submission, not the form, and PX-10 does not invent a mapping the data does not support.

## 4. Funnel computation (`src/modules/analytics/funnels.ts`)

- **Loader:** `loadGoalFunnels(payload, siteId, window)` reads events through the operator report's own helpers (`reportRows` with the same window + retention filters, then `reportableAnalyticsRows` for the current-consent filter), verifies canonical events exactly as `loadOperatorReport` does (form submits against in-window `form-submissions`; payments against paid, receipted in-window `orders` via `paidOrder`), reads the site's `analytics-goals` rows, and evaluates each enabled, valid goal. It introduces no new privileged calls — every read goes through already-baselined helpers.
- **Ordered steps, accurate denominators:** per consent subject (site-scoped hash), a subject reaches step _k_ only via an event matching step _k_ at or after the event that reached step _k−1_. Step _k_'s conversion rate divides by the subjects who reached step _k−1_ — the people who actually had the chance to take the step — never by raw page views or by the funnel's total audience. The report also states each step's reached-subject count, its event count, the drop-off from the previous step, and the end-to-end rate against step 1's reached subjects.
- **Dedupe:** rows are deduplicated by their stored dedupe key before computation (the store already dedupes at write; the computation does not trust that blindly). A canonical outcome replayed under two event rows still counts once, because canonical steps accept only verified trusted events and the operator engine's one-count-per-canonical-source rule is preserved by the verification set.
- **Consent and retention:** only current-consent, retained rows are eligible (the reporting filter); expired or withdrawn-consent rows never enter a funnel. Events without a subject hash cannot be ordered to a person-journey and are reported as an `unlinkedEvents` count rather than silently dropped or, worse, attributed.
- **Aggregation:** window semantics are the operator report's (`[start, end)`, explicit-offset ISO, UTC). Aggregation is per goal; campaign funnels remain the existing section's job.

## 5. Surface

`GET /api/admin/telemetry/funnel` gains a `goals` section: `{ definitions, funnels, invalid, presets, definitionsText }` — each funnel carrying its steps with denominators stated in words, plus the program's uncertainty language (consented subjects only; observations open steps, canonical records close them). Two metric definitions (`goal_funnels`, `overlay_events`) join `TELEMETRY_METRIC_DEFINITIONS` so the telemetry center explains the new numbers with the same candor as the old ones.

## 6. Explicitly NOT built (recorded, per the draft's own gating)

- **P1 experiments / A-B machinery** — separately gated in the draft §8; the existing `experiences` module owns whatever exists there. PX-10 records this as DEFERRED and builds none of it.
- **Exit-intent triggers (R2-b)** — a contract revision owned outside this packet; PX-10 records overlay _events_, it does not add triggers.
- **Per-form goal targeting, lead scoring, UTM goal attribution beyond the existing campaign funnels** — not supported by the recorded data or already owned by the campaign section; not invented here.
- **No third-party trackers, no fingerprinting, no cross-site identity** — subject identity remains the site-scoped consent hash, per the product's no-tracking-trail principle.
