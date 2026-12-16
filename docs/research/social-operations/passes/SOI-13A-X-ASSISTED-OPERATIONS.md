# SOI-13A — X free assisted operations (pass file)

**Date:** 2026-12-15 · **Branch:** `soi-13a-x-assisted-operations`
**Base:** `8b89d82c` (refs/gh/main, after #331/#333/#334)
**Specs:** SOI-13A charter (adopted Dec 15) + SOI-13A-M media/link
handoff addendum (governing for media-bearing posts). Contracts:
SOI-01 CONTRACTS/BASELINE (staged audit deliverables).

## What shipped, by slice

- **13A.1 Capability record** — `docs/research/social-operations/ASSISTED-TRANSPORT.md`:
  per-action X capability matrix with evidence levels, the M0
  reuse/extend/missing audit, pricing basis. No code.
- **13A.2 Intent toolkit** — `src/modules/social/assisted-intents.ts`
  (pure): documented Web Intent URLs for post/reply/repost/like/
  follow/profile/search/advanced-search/messages; handle and post-ID
  validation (IDs are decimal strings, never numbers); public-
  destination validation refusing credentials, private/loopback
  hosts and non-http(s); X weighted character counting (URLs = 23,
  CJK double-weight) and thread segmentation that never splits a
  URL; X post URL normalization (x.com/twitter.com, `/status/` and
  `/i/web/status/` only, tracking parameters stripped) and
  extraction from pasted share text. The builder is provider-shaped
  (`SocialIntentProvider`): X ships now; Threads' documented intent
  parameters are accommodated by the same shape without a Threads
  build (per the checked generalization map).
- **13A.3 Assisted publishing** — `assisted-workbench.ts` +
  `assisted-share-package.ts` + the Social Command Center panel
  (`AssistedWorkbench.tsx`, route `/api/admin/social/assisted`):
  queue items on `manual-handoff` X accounts prepare a canonical
  share package (M1), open the documented intent, and record an
  explicit operator outcome. Reported publication delegates to the
  existing `completeManualHandoff` writer — the only writer of
  operator-reported external posts. Native share (M2) ships both
  payload shapes as separate, explicitly experimental buttons with
  files prepared before the click; the M3 universal fallback
  (copy caption+link / save media / copy alt text / verify-in-X
  checklist) is always present. Destination metadata (M4): OG/X
  cards already flowed through `discoveryToMetadata` for eligible
  public content; this pass adds `og:type` — no parallel store.
- **13A.4 Manual work items** — `social-work-items` collection on the
  SOI-01 CONTRACTS §4 pattern (bounded surface, explicitly not a
  second inbox): explicit capture only (paste/share text → strict
  post-URL normalization), stable dedupe keys, wrong-site account
  refusal, §4 lifecycle, reply drafts with reply-intent links,
  campaign association by explicit operator choice only.
- **13A.5 Saved searches** — `social-saved-queries`: launcher
  definitions only; opening stamps `lastOpenedAt` and returns the
  documented search URL. Nothing is fetched, polled or counted.
- **13A.6 Transport router + spend ledger** — account-level
  `deliveryTransport` (default assisted), `resolveTransport`
  (policy-blocked stays blocked; managed always refused with the
  reason; direct requires recorded consent + verified connection +
  budget cap not exhausted + emergency stop clear; assisted needs no
  credentials), `social-api-spend` minimal ledger (CONTRACTS §9:
  reserve idempotent per intent key, settle with actuals, monthly
  totals), cost estimator stamped with the 2026-12-15 pricing date.

Schema: one additive migration
`20261215_180000_soi13a_assisted_transport` (3 new tables, account
transport fields, queue `assisted` json, rels columns), appended at
the migrations-index tail. No new job task slugs.

## Evidence map — F01–F16

| Gate                             | Evidence                                                                                                                                                                                                                                       | State                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| F01 zero-API free journey        | Integration test stubs `fetch` to throw on any x.com/twitter.com host and asserts zero X calls across prepare → open → report-published; assisted resolution never reads credentials                                                           | PASS (automated)                                           |
| F02 intent correctness           | Unit tests pin documented intent URLs/params for post/reply/repost/like/follow/search/messages                                                                                                                                                 | PASS (automated); live prefill per-device = owner matrix A |
| F03 no false receipts            | Reported-published is the only completion path and writes through `completeManualHandoff` (`deliveryMethod: 'manual-handoff'`, `evidenceLevel: 'operator-reported'`); opened/recorded states never write external posts (asserted in F01 test) | PASS (automated)                                           |
| F04 current approval             | Prepare and every recorded action recheck `approvalHash` against current item content; stale approval parks `needs-review` and refuses (integration test)                                                                                      | PASS (automated)                                           |
| F05 media integrity              | Package media resolves through `assertMediaIdsPublishable` (checksum/rights gate reused); package carries id/filename/mime/checksum/alt; M3 save uses the exact filename                                                                       | PASS (automated); device behavior = owner matrix C         |
| F06 native scheduling honesty    | Requested vs reported times stored as separate session fields; workbench copy states Renegade never claims to set X's schedule                                                                                                                 | PASS (code); owner matrix D                                |
| F07 withdrawal honesty           | Session `withdrawalNote` + panel copy: withdrawal never claims remote deletion; operator is told to cancel inside X                                                                                                                            | PASS (code)                                                |
| F08 capture integrity            | Integration: normalization strips tracking params, dedupe returns the same row, wrong-site account refused, non-post URL refused                                                                                                               | PASS (automated)                                           |
| F09 work-item lifecycle          | Unit tests pin §4 transitions incl. reopen-on-new-work; integration resolves a captured item end-to-end                                                                                                                                        | PASS (automated)                                           |
| F10 saved searches are launchers | Integration: open returns the documented URL and stamps the row; no fetch occurs (fetch stub)                                                                                                                                                  | PASS (automated)                                           |
| F11 first-party outcomes         | `assistedOutcomeSummary` reports X impressions/reach as unavailable (null), never zero; conversions come from first-party records only                                                                                                         | PASS (code + unit-level shape)                             |
| F12 unknown outcomes quarantined | Session machine: unknown/share-returned outcomes land in `needs-review`; no transition auto-retries; share resolution is recorded as `handoff-returned`, never a receipt                                                                       | PASS (automated state machine)                             |
| F13 prohibited shortcuts absent  | No code path fetches x.com, automates a browser, or reuses a session; integration fetch stub proves the journey; intent URLs are the documented set only                                                                                       | PASS (automated)                                           |
| F14 spend ledger + caps          | Integration: reserve is idempotent per intent key, settle writes actuals, routing refuses direct without consent and refuses managed always                                                                                                    | PASS (automated)                                           |
| F15 transport defaults           | Migration default + router default are `assisted`; direct is opt-in per account with recorded consent fields                                                                                                                                   | PASS (automated)                                           |
| F16 owner smoke                  | `docs/research/social-operations/OWNER-DEVICE-TEST-MATRIX.md` prepared; all rows NOT RUN — they need the owner's devices and X account                                                                                                         | PREPARED / NOT RUN                                         |

## Evidence map — M01–M12 (addendum)

| Gate                                       | Evidence                                                                                                                                                   | State                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| M01 canonical package                      | `buildSharePackage` unit tests: destination exactly once in complete text, caption occurrences stripped via safe URL parse                                 | PASS                                       |
| M02 link never truncated                   | Over-length complete text is refused with the weighted count; segmentation is a separate explicit helper                                                   | PASS                                       |
| M03 credential-shaped destinations refused | Unit tests: `token=`/`session=` style params and credentialed URLs rejected                                                                                | PASS                                       |
| M04 media authorization                    | Package build runs `assertMediaIdsPublishable`; unauthorized media fails the prepare                                                                       | PASS                                       |
| M05 real-device matrix                     | Owner matrix §B/C prepared                                                                                                                                 | NOT RUN (owner)                            |
| M06 shapes are separate + labeled          | Panel renders shape A and B as distinct buttons, both labeled experimental; no automatic fallback between shapes in code                                   | PASS (code)                                |
| M07 share ≠ receipt                        | Share resolution records `handoff-returned`; copy states X may discard any part                                                                            | PASS (code)                                |
| M08 fallback mandatory                     | Panel always renders the M3 block for media packages (copy/save/alt/checklist) regardless of share support                                                 | PASS (code)                                |
| M09 metadata eligibility                   | M4 reuses `discoveryToMetadata`, which is already gated to eligible public content (`NON_PUBLIC_METADATA_REASONS`); private content emits no card metadata | PASS (existing gate + this pass's og:type) |
| M10 preview labeled estimated              | Panel share-package preview carries the "estimated" label; X rendering is never promised                                                                   | PASS (code)                                |
| M11 URL in exactly one field               | `sharePayloadFor` unit tests pin both shapes: A puts the URL in text only, B in the url field only                                                         | PASS                                       |
| M12 no fabricated device claims            | This file and the matrix mark every device item NOT RUN                                                                                                    | PASS (process)                             |

## SOI-13A-U QuickPublish (second amendment, integrated)

The U pass governs UX/presentation; the M addendum still governs
the media package. What it added to this delivery:

- **U1** — transport change is preview-first: `previewTransportChange`
  counts unsent / in-flight-or-unknown / externally scheduled items;
  the route refuses an unconfirmed change (409 + preview) and the
  panel shows the counts with an explicit Confirm. In-flight and
  externally scheduled items are never rerouted — a change governs
  future dispatch only. Assisted accounts are never presented as
  verified API accounts; no upsell surface exists between compose
  and handoff.
- **U2** — weekly workbench in the same panel: Today / This Week /
  Overdue / Needs Review buckets derived from durable queue state;
  weekly slot presets with a preview-then-save bulk assignment
  (local target times only, labeled as such); DST-explicit zoned
  resolution (`resolveZonedLocalTime` names gap-shifted and
  ambiguous-first outcomes); guided session with a derived cursor
  (refresh/device-safe) and optimistic-concurrency outcome recording
  (`expectedUpdatedAt`, U07); batch export manifest (JSON) with
  numbered caption/media entries and checksums — individual media
  downloads already existed; a ZIP archive was not added (optional
  in the spec; the manifest + individual downloads cover the path).
- **U3** — reported-scheduled items whose reported time arrives
  surface as **due for confirmation** (bucket + on-card banner);
  time alone never publishes. No focus/visibility/share-return
  handler records anything — outcomes come only from the explicit
  outcome controls.
- **U4** — `planAssistedReminders`: a pure, deterministic planner
  (opt-in gate, terminal suppression, quiet-hours shifting with DST
  resolution, stable idempotency keys across restarts). Delivery
  rides the existing notification/digest infrastructure; the
  workbench GET exposes the plan (in-app surface) with
  `?reminders=1`. No new sender, store or scheduler was built.
- **U5** — centralized pricing now carries source + checked-at with
  current/stale labels (`pricingFreshness`); all estimate arithmetic
  is integer micro-USD (`estimatedMicroUsd`, `formatMicroUsd`); the
  session summary shows an explicitly illustrative fees-avoided
  figure. U09 is proven by integration: a verified direct-api
  connection on the same site does not change assisted dispatch —
  zero X calls.

### Evidence map — U01–U17

| Gate                                  | Evidence                                                                                                                                       | State                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| U01 zero-credential onboarding        | F01 integration journey (no credentials at all) + assisted default in migration/router/panel                                                   | PASS (automated); live account = owner matrix                           |
| U02 canonical records only            | Everything rides queue items / variants / work items; no second scheduler or inbox built                                                       | PASS (code)                                                             |
| U03 batch preparation                 | Slot preview + assignment integration test; manifest unit test; three-item batch is the same code path                                         | PASS (automated); real-account leg NOT RUN                              |
| U04 native scheduling honesty         | No timestamp is ever sent to an intent; reported time is operator-entered; owner matrix D                                                      | PASS (code); device leg NOT RUN                                         |
| U05 interruption safety               | Session state is durable on the queue row; cursor derived, so refresh/device switch re-derives it; no auto-retry transitions exist             | PASS (automated state machine)                                          |
| U06 no auto-confirm                   | Buckets unit test: reported-scheduled past its time → dueForConfirmation, state unchanged; no focus/visibility handlers record outcomes        | PASS (automated)                                                        |
| U07 concurrency + no silent reroute   | Integration: stale `expectedUpdatedAt` rejected; transport preview counts in-flight; slot assignment refuses opened items                      | PASS (automated)                                                        |
| U08 wrong-site / private rejection    | Capture wrong-site refusal (integration); destination validation refuses private/credentialed URLs (unit); manifest contains no secrets (unit) | PASS (automated)                                                        |
| U09 zero X API calls in assisted mode | Integration fetch stub throws on any X host across the whole journey, now including a verified connection on the same site                     | PASS (automated)                                                        |
| U10 reminders                         | Planner unit tests: opt-in, suppression, deterministic keys, quiet-hours/DST shift                                                             | PASS (planner); live send NOT RUN (rides existing infra, no new sender) |
| U11 direct estimate + budget          | Micro-unit estimator unit tests (exact integers); ledger reserve/settle + cap routing (integration, F14)                                       | PASS (automated)                                                        |
| U12 fallback survives share loss      | M3 fallback always rendered; share failure states route to it (panel)                                                                          | PASS (code); device leg NOT RUN                                         |
| U13 engagement capture honesty        | Capture/reply flow fetches nothing (fetch stub; F08/F10)                                                                                       | PASS (automated)                                                        |
| U14 first-party conversions           | Outcome summary defers to ACQ attribution; X impressions/reach unavailable, never fabricated                                                   | PASS (code)                                                             |
| U15 accessibility / 360px             | Panel uses labeled controls and wraps; no viewport/browser test was run by this lane                                                           | NOT RUN (needs a browser pass)                                          |
| U16 release gauntlet                  | Unit + integration + typecheck + ratchets + fresh-migration on this tree (see Verification); production build is CI's                          | PASS locally; build = CI                                                |
| U17 timed usability (<5 min target)   | No test operator session was run                                                                                                               | NOT RUN — reported honestly per spec                                    |

### Reconciliations (U vs. earlier choices)

- The transport chooser previously applied changes immediately; it
  is now preview-first with explicit confirmation (U1 governs UX).
- The M addendum's package rules are unchanged; U slot times are
  local targets written to the existing `scheduledFor` field, never
  represented as provider-confirmed.

## Reconciliation note (addendum vs. first build choices)

The lane was mid-build when SOI-13A-M arrived. Two choices were
revised to the addendum: (1) the share package now strips destination
occurrences from the caption and appends the destination exactly
once, instead of passing operator text through untouched; (2) native
share ships as two explicitly separate shape buttons rather than one
combined attempt — no code path retries shape B after shape A.
Nothing else in the original slices conflicted with the addendum.

## Known limitations (named, not hidden)

- `twitter:image:alt` is not expressible through Next's Metadata
  API; `og:image:alt` is emitted. Alt text for the card image is a
  named gap for a future metadata-route slice.
- No web-app manifest exists in the product yet (APP-00 territory),
  so PWA share-target registration is not wired; the capture box
  accepts shared `title`/`text`/`url` parameters today and manifest
  registration is a follow-up, not a silent omission.
- X intent composers cannot attach media or select the posting
  account; the workbench states both limits at the point of use.
- Assisted X engagement metrics do not exist; the outcome summary
  says "unavailable" rather than estimating.

## Verification (this tree)

- Unit: soi13a files 45/45 pass (31 base + 14 QuickPublish). Full
  unit suite: 5,006 passed / 1 failed in the penultimate run — the
  single failure was the privileged-call ratchet count test reacting
  to the U-pass additions; the baseline was updated with
  hand-justified counts and that test re-run green (5/5). The two
  registration-golden failures from the first full run were the
  deliberate +3 collections: golden fixture, module-registry counts
  (Lean 81 / all 250) and the payload-domains slug list updated in
  this same change, per the gate's own amendment convention.
- Integration: `soi13a-assisted-operations` 8/8 against the
  migrations-built `rc118b_fix_release_acceptance` DB (5 base + U09
  zero-calls-with-connection, U07 optimistic concurrency, U1/U2
  transport preview + slot assignment).
- Fresh migration chain: `verify-fresh-migration` PASS (full chain
  from empty, applied twice, count verified) — includes the new
  migration at the tail after ACQ-01A. Re-run after a VM replacement
  wiped Postgres mid-pass; the acceptance DB was recreated and the
  chain re-proven end to end.
- Typecheck: clean (0 errors) with regenerated `payload-types.ts`.
- Ratchets: `check:privileged-calls` PASS with three hand-justified
  baseline entries (assisted route adminRoute ×1 + overrideAccess
  ×11; workbench service overrideAccess ×32 — route enforces
  operator grant + per-record site checks first); `check:regression`
  PASS; `check:boundaries` PASS; `check:import-cycles` PASS; ESLint
  clean on shipped files; prettier applied to all shipped files.
- Production build: CI's job (never local, per standing rule).

## Operator runbook (short form)

1. In Social Command Center, an X account defaults to **Assisted**.
   Prepare a queued post → review the package → Open in X → post
   inside X → copy the post URL → record "Posted — paste the X post
   URL". Anything else (deferred, canceled, unsure) has its own
   button; "unsure" parks the item for review and never retries.
2. Media posts: use Save media + Copy caption & link, attach inside
   X, or try a labeled experimental native-share shape; verify with
   the on-screen checklist before recording the result.
3. Engagement: paste or share an X post link into Capture, review,
   then work it from the work-item list; Reply opens the documented
   intent against the exact post.
4. Direct-API stays off until the account records consent and a
   monthly cap in the transport chooser; every reservation lands in
   the spend ledger first. Managed transport cannot be enabled.
