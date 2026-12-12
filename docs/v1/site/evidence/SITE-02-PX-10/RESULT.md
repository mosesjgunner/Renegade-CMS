# SITE-02 PX-10 — Goals and funnel analytics — RESULT

Status: **BUILT and proven at fixture + integration level; parked as one local
commit. NOT pushed, no PR (push waits for the owner's tap).**

Base: fresh main `79d58661` (merge of PR #294). Branch:
`v1-site-02-px10-analytics`. Design: `DESIGN.md` in this folder.

## What was built

PX-10 wires the conversion seams PX-08 and PX-09 filed forward, and puts
owner-set goal definitions over the reconciliation engine that already exists
(the dots' canonical conversion counts, PR #292). No second counting path was
created.

**Event stream (the missing half of PX-09's seam)**

- `overlay_open` / `overlay_close` join the analytics event vocabulary
  (`contracts.ts`); `product_click` — already in the vocabulary — becomes
  reachable for the first time.
- The collect route accepts the three types through the **same** pipeline form
  submissions already use: same-origin allowlist, known-site and bot gates,
  live consent check, retention, dedupe. An optional bounded `contentId`
  (block or product id) is stored as event context.
- A window-event bridge (`beacon.ts`) carries events from public surfaces to
  `ConsentManager`, the single consent-gated forwarder. Producers dispatch and
  never fetch; the forwarder exists only inside the consent-gated effect, so
  without consent nothing is sent — and the server re-checks consent
  regardless.
- The PX-09 interaction runtime emits `overlay_open` only when an overlay
  actually opens (after its frequency-cap check — a cap-suppressed popup
  records nothing) and `overlay_close` only when an open overlay closes,
  keyed by the overlay's block id. The product carousel's slides carry their
  product id; a delegated listener in `ConsentManager` records
  `product_click` for carousel clicks only — generic click recording is
  unchanged.

**Goal definitions (owner-set, validated at write)**

- The pre-existing `analytics-goals` collection (which nothing read) gains a
  step-list contract (`goals.ts`): 2–8 ordered steps, each a known event type
  optionally targeted at one block/product id. Malformed definitions are
  refused at write time with a stated reason — never silently zeroed.
- Presets offered as data: **overlay-to-lead**
  (page_view → overlay_open → form_submit), **product-purchase**
  (page_view → product_click → payment_completed), **direct-lead**
  (page_view → form_submit).

**Funnel reporting (over the reconciliation engine)**

- `funnels.ts` evaluates each enabled goal over the same reportable,
  retention-trimmed rows and the **same canonical verification** the operator
  report uses: a `form_submit` or `payment_completed` step counts only from a
  trusted event whose source id verifies against an in-window form submission
  or a paid, receipted order. Browser-observed steps count from stored events
  regardless of trust (they are observations, labelled as such). An unverified
  or untrusted canonical event never closes a funnel — proven by fixture.
- Denominators are per-step: a step's denominator is the number of subjects
  who reached the previous step. Events are deduplicated defensively on read
  (the collect route dedupes at write), and events with no visitor/subject key
  are tallied as unlinked rather than dropped silently.
- The existing staff telemetry funnel route gains a `goals` section
  (definitions, per-goal funnels, refused definitions with reasons, presets,
  metric definitions). No parallel route, no new privileged calls.

## Proofs

- **PX-10 unit fixtures: 16/16 PASS** (`site02-px10-goals-funnels.test.tsx`) —
  vocabulary/normalizer round-trip; beacon detail validation; runtime emits
  open/close keyed by block id and nothing for a cap-suppressed open; goal
  parse/validate (unknown type, too few/many steps, bad contentId, non-JSON);
  funnel order and denominators (3 entrants → 1 → 1); unverified and
  untrusted canonical events never complete a funnel; dedupe + unlinked
  tally; contentId targeting; ConsentManager forwards beacon events and
  carousel clicks only with consent, and stays silent without it.
- **PX-10 integration: 3/3 PASS** on `px10_release_acceptance` (195/195
  migrations) — collect refuses an overlay event without consent
  (202 consent-required) and a malformed contentId (400); page_view +
  overlay_open recorded through the real consent + collect routes (stored as
  untrusted observations, contentId persisted), replay deduped to one row; a
  real form submission produces the trusted canonical event via
  `recordBrowserOutcome` and the owner's overlay-to-lead goal evaluates
  [1, 1, 1] with the final step marked canonical; an invalid goal definition
  is rejected at create; consent withdrawal empties the funnel.
- **Neighbouring integration:** PX-09 lead journey 1/1 PASS; RC4-16 privacy
  governance 5/5 PASS (the collect-route changes did not disturb consent,
  erasure, or retention legs).
- **Base proofs:** PX-01..09 unit fixtures 243/243 PASS and analytics +
  ratchet suites 51/51 PASS on the untouched base before building.
- **Full unit suite: 511 files / 4,396 tests PASS** (two consecutive clean
  runs; one earlier run overlapped with another lane's suite on the shared
  rig and showed 4 failures — superseded by the two serialized clean runs and
  by solo re-runs of every suspect suite).
- **Typecheck: zero errors** (final tree). **Lint: clean**
  (`eslint --max-warnings=0`). **Repo-wide `format:check`: PASS** (pinned
  Prettier 3.6.2; six packet files were formatted and every affected suite
  re-run green afterwards — 14 files / 198 tests).
- **Privileged-call ratchet: PASS, baseline file untouched** — 622 entries,
  byte-identical to base; `loadGoalFunnels` adds zero privileged calls (it
  reuses the operator report's row helpers). The scanner notes one
  ratchet-down candidate (`campaigns/[id]/route.ts processEnv`) — that entry
  is main's own, pre-dating this packet; it is not PX-10's to remove.
- **Boundary + import-cycle checks: PASS** — no new internal edges (the
  beacon module sits on the analytics domain's public surface).

## NOT RUN — labelled honestly

- **Production build: NOT RUN locally** (rig OOM on this VM; GitHub CI's
  `verify:release` is the build arbiter, as for every SITE-02 packet).
- **Browser journeys: NOT RUN** — no browser harness covers the PX-era public
  surfaces (the CX-00 finding). The event stream is proven at the component
  level (jsdom: runtime emission, ConsentManager forwarding) and end-to-end
  at the HTTP level (integration), not in a real browser.

## Deferred / filed forward

- **P1 experiments / A-B machinery: NOT built** — separately gated in the
  draft (§9 P1); recorded here as deferred, per the adoption reconciliation.
- **Per-form goal targeting: not offered** — canonical outcome events carry
  the submission/order id, not a form id; goals target blocks/products via
  `contentId` and event types. A form-id step target needs the outcome
  contract extended; filed forward rather than faked.
- **R2-b (exit-intent trigger)** remains PX-09's filed contract revision; the
  funnel counts whatever the runtime emits, so an exit-intent open will flow
  through unchanged once the trigger exists.
- The telemetry dashboard UI does not yet render the new `goals` section;
  the data ships on the existing staff route with metric definitions, and
  dashboard rendering is a presentation follow-up, not a counting change.
