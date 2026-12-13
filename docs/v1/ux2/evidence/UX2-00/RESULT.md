# UX2-00 — Final delta audit and journey map: RESULT

**Lane:** V1-UX-02 / UX2-00 (read-only first pass). **No product code changed.**
**Baseline (integrated candidate):** `b28b5b59ae0424ebfd4bb838a77af9080a4c0ef8`
— GitHub main fetched fresh 2026-12-12 (~17:50 CT), merge of PR #308
(Video Studio P1 clip-slip). Branch `v1-ux2-00-audit`, clean tree.
**Delta origin:** RC4 freeze `2c8783fde410e686c113228c437b6eaa40ee3ca4`
(merge of PR #196, RC4-16) — the exact SHA `docs/v1/ux/UX-BACKLOG.md`
froze at. 253 commits separate the pins.
**In-flight at audit time:** PR #312 (SITE-04 sweep + CE-05 portability
fixes, head `dbd8d072`) OPEN and unmerged — recorded in `dependencies.md`,
excluded from this baseline. The pack's A13 freeze notes for #300/#307 are
discharged (both merged before this pin).

**Overall verdict for UX2-00 as an audit: PASS** — every approved surface
and every historical finding carries an explicit disposition below and in
the CSVs. **Product UX acceptance: BLOCKED** — one verified P0 is open
(§0), and the human/independent gates (UX-16, V1-05 proof, UX-17) remain
NOT RUN / BLOCKED exactly as the Dec 9 dependency correction states.

---

## 0. HEADLINE — verified P0: silent unsaved-work loss in the Studio editor

**UX2F-004 (P0, scoped to unsaved work).** In
`src/modules/creator-studio/CreatorWorkspace.tsx`, the writing editor keeps
title/text/draftId only in React state (`:25-27`). **New draft**
(`:171-180`) unconditionally clears all three; **openDraft** (`:79-96`)
unconditionally overwrites them after a successful fetch. There is no
dirty flag, no confirmation, no `beforeunload`, and no
localStorage/sessionStorage persistence anywhere in the file; save is
manual-only (`save`, `:101-121`, "Save draft" button `:212-214`). Unsaved
text therefore exists in exactly one place — component memory — and one
click destroys it irretrievably. Previously _saved_ drafts are safe (the
server copy survives); only edits since the last manual save are lost.
Sibling workspaces in the same module do guard (`MediaEditWorkspace.tsx:523`,
`RecorderWorkspace.tsx:157` use `beforeunload`) — CreatorWorkspace does not.
No existing test covers the loss path (`tests/integration/cre01-studio`
proves only the save round-trip).

Per the pack's severity contract, a verified P0 in a required supported
journey blocks release. Per this pass's orders, **no containment was
applied** (no pre-approval); the repair is assigned to UX2-03 (shared
persistence pattern) + UX2-05 (this surface), with the fail-before/
pass-after browser regression as its acceptance (test-plan TP-A05).

---

## 1. Delta inventory (RC4 2c8783f → b28b5b59) — PASS

Executed via git tree diff (not README or test names):

| Dimension                               | At RC4 freeze | At b28b5b59 | Delta                                                                                                                                                                              |
| --------------------------------------- | ------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app` files                         | 485           | 502         | +17 added, 0 removed                                                                                                                                                               |
| Next pages (`page.tsx`)                 | 93            | 95          | +`/admin/interviews`, +`/studio/catalog-import`                                                                                                                                    |
| API routes (`route.ts`)                 | 349           | 357         | +site-health ×3, interviews, catalog-import, layouts history, operations job detail, telecom webhook                                                                               |
| Payload collections (`src/collections`) | 27 files      | 28 files    | +`Operations.ts`; changed: Analytics, Commerce, PageLayouts, Publishing                                                                                                            |
| Modules (`src/modules`)                 | 41            | 43          | +`guided`, +`site-health`                                                                                                                                                          |
| Payload custom views                    | —             | —           | +`launchControl` (`/launch-control`, CX-03); −5 duplicate views removed by UX-01 (workflow/releases/email-composer/audience/telemetry — frontend pages serve those paths; UXF-039) |
| Whole `src/` tree                       | —             | —           | 433 files changed, +46,606 / −5,475                                                                                                                                                |
| Layout/title shells                     | —             | —           | +`graphics-studio`, `social-studio`, `subscribe`, `subscribe/preferences`, `unsubscribe` layouts; +`global-error.tsx`; +admin `not-found.tsx` (UXF-027 class closures)             |

Feature enablement is the module registry (`src/modules/module-registry.ts`,
`parseEnabledModules` / `gatePayloadRegistrations`) — there is no separate
feature-flag system; surface availability follows enabled modules + role,
which is how the inventory's `disabled_behavior` column is derived.

## 2. Surface, journey and area map — PASS

- `surface-inventory.csv`: **176 surfaces** — the 155 Volume I surfaces
  (111 UNCHANGED, 44 CHANGED since the RC4 baseline) + 21 NEW (17 added
  app files, the launch-control Payload view, the Operations collection,
  the guided and site-health modules). Every row carries owner, persona,
  entry, roles, provider prerequisites (joined from the RC4 area ledger's
  provider_mode), critical task, old receipt, new proof need, priority,
  and route/test link.
- `journeys.csv`: **37 journeys** — the 28 Volume I journey-matrix rows
  plus the pack §5's nine cross-system release journeys (JX-01..09)
  crosswalked to their historical counterparts. Automated and human
  receipts are kept separate in every row.
- Area map: all **90 RC4 areas** reconcile unchanged against
  `docs/rc4/RC4-90-AREA-LEDGER.csv` (63 PASS / 26 BLOCKED / 1 IN PROGRESS
  at the RC4 freeze — those are _area evidence_ verdicts, not UX
  verdicts), and the Volume I UX ledger's area→lane→surface mapping is
  preserved verbatim into the inventory. Approved V1 additions (PX/CX
  site surfaces, V1-16 catalog import, interviews, site-health/launch
  control, telecom webhook) are the 21 NEW rows.
- Orphan/duplicate check: the one known orphan class was already closed
  (UXF-037, /admin/operations linked in UX-01); the five dual-shell
  duplicates were removed by UX-01 (UXF-039). No new orphaned route was
  found in the +17: every added page has an inbound path (interviews via
  OperatorNav's conditional 21st link; catalog-import via the studio —
  though see UX2F-003 on how weak that discoverability is).

## 3. A02–A06 reproduction (source-level, line-verified at b28b5b59)

| ID  | Verdict                   | Severity                | Evidence (abridged)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A02 | **REPRODUCED**            | P2 (UX2F-001)           | `OperatorNav.tsx:6-27` exactly 20 static links; `:29-32` inserts Interviews → 21; `:38` one flat `<nav className="flex flex-wrap gap-2">`, no groups; `:33-36,43` fallback `?? items[0]` marks **Dashboard current on every unmatched route**. `admin/layout.tsx:15` shell roles owner/administrator/staff; `:60-65` Interviews shown only to owner/administrator when the collection exists (staff never see it); `:31-59` active-site errors caught → indicator silently replaced by `<span/>` |
| A03 | **REPRODUCED (positive)** | none (UX2F-002, CLOSED) | `PublisherDashboard.tsx`: attention (`:163-190`), resume (`:191-209`, with the honest "Only saved work can be resumed on another device"), upcoming (`:210-229`), drafts (`:230-235`), discriminated `Read<T>` unavailable states (never fake-empty), public links (`ContentList:58-66`). The pattern exists and is reusable — UX2-01/02 must reuse it, not build a second dashboard engine                                                                                                      |
| A04 | **REPRODUCED**            | P3 (UX2F-003)           | `StudioNavigation.tsx:6-10` exactly 3 destinations; `:15-18` fallback marks **My Studio** current for every other studio route; nav hidden under `/studio/guest/`. `CreatorWorkspace.tsx:129-139` adds exactly the pack's three page links (catalog releases, media-edit, portability). The real route tree has 12+ studio pages (create hub, record, live, upload, submissions, external-video, catalog-import, catalog-release, portfolio, guest) reachable only via hubs/links                |
| A05 | **REPRODUCED**            | **P0** (UX2F-004)       | §0 above. Source reproduction is exact; browser reproduction is assigned as the repair's fail-before test (TP-A05), not claimed here                                                                                                                                                                                                                                                                                                                                                             |
| A06 | **REPRODUCED**            | P2 (UX2F-005)           | `CreatorWorkspace.tsx:30-52,116-125`: failed initial read (incl. the 401 "Please sign in to open your studio.") renders only a `role="status"` line — no sign-in link, no retry; save failure preserves input and the Save button (implicit retry) but offers no dedicated recovery and no re-auth path on session expiry. Same family as UXF-055 (filed UX-14)                                                                                                                                  |

## 4. Receipt reconciliation — PASS (with the tensions in §5 named, not smoothed)

### The three carried gates (per the Dec 9 UX-DEPENDENCY-CORRECTION)

| Gate                                       | State at b28b5b59                                                                                                                                                                                                                                                                                               | UX2 home                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **UX-16** human validation                 | **BLOCKED / NOT RUN** — unchanged. No UX-16 evidence directory exists; every Volume I lane that needed human proof records it NOT RUN (UX-00, UX-01 tree testing, UX-02, UX-03). Automation has never been counted as human evidence and is not here                                                            | UX2-15 (prep may proceed; the gate itself needs consenting participants + a staging candidate — owner-side) |
| **UX-15**                                  | Owner-reported done (Dec 9); **exact-candidate evidence unverified** — no UX-15 evidence directory exists in the tree. The correction's deciding evidence (time-to-useful-action alongside PERF on an identified candidate; throttling/offline/multi-tab drills) has not been produced for any pinned candidate | UX2-14 (drills) + UX2-16 (candidate evidence)                                                               |
| **UX-17**                                  | Owner-reported done as a work item; **final independent acceptance not verified** — no UX-17 evidence directory exists. Nothing in the tree is an independent reviewer's verdict on a frozen artifact                                                                                                           | UX2-16 (independent exit audit; hands to V1-39)                                                             |
| **V1-05** independent create/publish proof | **BLOCKED / NOT RUN** — unchanged; tracked separately from the UX-16 cohort per the correction. Its four consumers' scoped proofs (V1-07 builder, V1-10 admin, V1-20 community, V1-22 email) inherit this state                                                                                                 | UX2-15                                                                                                      |

### Program evidence as found

- **Volume I UX:** evidence directories exist for UX-00, 01, 02, 03, 05,
  06, 08, 09, 10, 11, 12, 13, 14, UX-FIX-01. **None for UX-04, UX-07,
  UX-15, UX-16, UX-17** (UX-04/UX-07 work landed inside other lanes —
  e.g. the Publish button pulled from UX-07 into UX-02 — but no lane
  RESULT of their own exists). UX-06/13/14 have working documents, not
  RESULTs, and state no verdict; UX-14 explicitly does **not** establish
  WCAG conformance.
- **Findings ledger:** `delta-ledger.csv` carries **69 rows** — all 60
  numbered UXF findings (UXF-001..060) + 4 unnumbered FIX-01/gating rows
  - the 5 new UX2F findings. Dispositions: **45 CLOSED, 3 PARTIAL,
    21 OPEN** (17 Volume I filed + UX2F-001/003/004/005). Both Volume I P1s
    are closed (UXF-001 refunds UI via #208 + UX-10; UXF-051 recovery-code
    sign-in in UX-03).
- **V1 feature evidence:** V1-17, V1-18, V1-19, V1-20 all state
  **integrated result: BLOCKED** in their own RESULTs (scoped legs pass;
  the combined journeys are unproven) — the pack's A08/A09 stand.
  V1-16 is BLOCKED with a live failure (INV-10 persisted policy edit
  FAILS). V1-04: INV-01 local PASS, **extension retry prototype FAIL**
  (replay of a completed step), integrated packet BLOCKED. V1-29 is a
  design proposal, "not acceptance." V1-23's integrated result is
  unverified by its own status doc. V1-00: local baseline PASS,
  integrated acceptance BLOCKED.
- **SITE:** PX-01..PX-15 + CX-03 RESULTs all read BUILT/parked with
  production build and browser journeys **NOT RUN locally** in-lane
  (CI-arbitrated on their delivery PRs, which have since merged — the
  in-lane NOT RUN labels are historical, not current doubt). CE-04's
  battery is green with four product defects filed; its FIXES.md states
  all four fixed in the parked fix delivery. **No CE-05 or CE-06 evidence
  exists in this tree** — both arrive with PR #312 (in flight) and the
  frozen candidate respectively.
- **HARD/PERF:** HARD-00..14 and PERF-00..14 evidence complete on their
  scoped surfaces (verdicts as stated per-lane; no consolidated summary
  file exists for either program). **HARD-15 and PERF-15 have no evidence
  anywhere in the tree** — by HARD-14's own gate classification, a missing
  receipt is an incomplete gate, never a pass. They run on the frozen
  candidate, later than this audit.

## 5. Contradictions found during reconciliation (recorded, not rewritten)

- **C1 — UXF-001:** UX-00/UX-02 RESULTs still say "refunds have no
  screen"; UX-10's RESULT and the FIX-01-reconciled backlog say CLOSED
  via #208. The backlog governs (chronological supersession), but the
  stale RESULTs were never amended.
- **C2 — UXF-029 (contrast):** the backlog's disposition carries an open
  residual filed to UX-05 (5 calendar nodes, 1 moderation node,
  admin-center slate-hex palette). This audit's ledger classifies it
  PARTIAL accordingly; any CLOSED reading is wrong.
- **C3 — Filed-open vs implemented:** UXF-007/008/009/025 (→UX-09),
  UXF-013 (→UX-11), UXF-023/024 (→UX-12) remain OPEN in the backlog, yet
  the receiving lanes' RESULTs describe implementing exactly those
  behaviors. History is not rewritten here: the findings stay OPEN with a
  **verify-first** proof need — UX2-08/07/10 confirm against the
  integrated code and close with evidence, or re-open with a reproduction.
  No lane should rebuild what may already exist.
- **C4 — CE-04:** RESULT.md (defects open, on its base) and FIXES.md
  (defects fixed, on the parked fix branch) coexist unamended in one
  directory. Both are true on their own bases; the merged tree contains
  the fixes (PR #300), so the defects are treated as closed-by-merge for
  UX2 purposes, with re-proof at UX2-16.
- **C5 — PERF-01:** PERF-02's RESULT calls it skipped/parked by owner
  decision; its evidence directory holds both an audit RESULT and an
  implementation RESULT. No single final status is stated in-tree;
  flagged for the PERF lane owner, immaterial to UX2 scope.

## 6. Findings by severity (open work only; full ledger in delta-ledger.csv)

- **P0 (1):** UX2F-004 — §0. Blocks release until repaired or owner-ruled.
- **P1 (0 open):** both Volume I P1s closed. (UX-16/V1-05/UX-17 are gate
  states, not findings.)
- **P2 open (10, +1 partial):** UX2F-001 (nav), UX2F-005 (creator error recovery),
  UXF-005 (media-editor labeling — owner naming call, D1–D14 ruled),
  UXF-007/008/009 (comms honesty — verify-first, C3), UXF-011 (save-state
  kit adoption), UXF-012 (migration confirms), UXF-013 (moderation
  consequence summary — verify-first, C3), UXF-055 (studio sign-in gate),
  UXF-029 residual (partial).
- **P3 open (10, +1 partial):** UX2F-003 (studio discoverability), UXF-017 remainder (partial),
  UXF-018 (vocabulary — owner's call), UXF-019 remainder (3 native-confirm
  sites, two of them synchronous guards by design), UXF-023/024
  (verify-first, C3), UXF-025 (verify-first, C3), UXF-034 (320px operator
  overflow), UXF-035 (Payload vendor touch targets), UXF-048 (test
  fixture gap), UXF-049 (stale spec hygiene).

## 7. Video Studio inventory — NOT RUN as a finished editor (by design)

There is **no Video Studio evidence directory in the repo** and no
document states a P1 completion verdict. What is true at b28b5b59: two P1
slices merged via the dots' lane — PR #301 (timeline), PR #307 (project
model), PR #308 (clip-slip) — on top of the pre-existing recipe/EDL
media-edit machinery (UXF-005's labeling caveat still applies to the old
surface). P1 is **in progress**: schema/op-engine wiring is the owning
lane's own description of its state, and the owner's Dec 12 local
recovery test (playable captioned MP4 after a mid-export restart) is
anecdotal, not a receipt. UX2-06 inventories phases separately and
re-pins when the dots declare the accepted phase set landed; no UX
verdict is claimed for the Studio in this pass.

## 8. What the delta actually justifies for UX2-01..16

**Justified build/repair work (in pack order):**

- **UX2-01** — UX2F-001: task-grouped operator nav, truthful current
  marker, visible failure when active site cannot be resolved (A02's
  silent `<span/>`). A03 says reuse PublisherDashboard's pattern.
- **UX2-02** — UX2F-005's shared half (actionable error/recovery states),
  UXF-011 remainder (save-state kit adoption beyond 2 surfaces).
- **UX2-03** — UX2F-004's pattern half: dirty/saving/saved/conflict
  contract for high-value editors. **This is the program's first repair —
  it carries the only P0.**
- **UX2-04** — proof work, not rebuild: SITE surfaces are built; their
  in-lane browser legs were NOT RUN locally and #312 changes portability
  inputs — re-diff on merge, then journey proofs.
- **UX2-05** — UX2F-003 (discoverability/current markers), UX2F-004's
  surface half, UX2F-005, UXF-055's family; V1-16's INV-02 roster/controls
  leg is open in its own evidence.
- **UX2-06** — gated on the dots' phase declaration (§7); V1-17/V1-18
  integrated journeys remain BLOCKED in their own receipts.
- **UX2-07** — V1-20's integrated room journey (reconnect, polls, durable
  readback, digest) is unproven in its own receipt; UXF-013 verify-first.
- **UX2-08** — verify-first on UXF-007/008/009/025 (C3) before any build;
  V1-23 source-to-worker journeys unverified in its own status doc.
- **UX2-09** — journey proofs against existing V1-27/28 receipts;
  V1-29's booking-to-checkout seam is a V1 feature gap (design only),
  routed to its owner — not a UX build.
- **UX2-10** — UXF-023/024 verify-first (C3).
- **UX2-11** — UXF-012 (data-fed migration confirms); site-health/launch
  surfaces are NEW and unproven as UX.
- **UX2-12** — public journey proofs on the changed catch-all/public
  surfaces (44 CHANGED surfaces concentrate here and in admin).
- **UX2-13** — UXF-034/035, UXF-029 residual, UX-14's manual/device/AT
  legs (all still owed; no WCAG claim until they exist).
- **UX2-14** — UX-15's deciding drills (throttle/offline/multi-tab/
  reload) have never been produced for a pinned candidate; V1-37
  receipts (#304–306) are in-tree to reuse where the candidate matches.
- **UX2-15** — BLOCKED (participants). Documents, task scripts and
  staging prep may proceed; the gate may not be marked.
- **UX2-16** — NOT RUN. Last, on the frozen artifact, by an independent
  reviewer; HARD-15/PERF-15/CE-06 receipts are also frozen-candidate
  events and do not exist yet.

**Ruled already-done (do not duplicate):** refund operator UI (UXF-001),
Publish button (UXF-032), setup-draft 409 class (UXF-033), dual-shell
dedupe (UXF-039), operations orphan link (UXF-037), member identity/
recovery family (UX-03's 13 fixes), the PublisherDashboard pattern (A03),
HARD-00..14 / PERF-00..14 scoped surfaces, CE-04's four defects
(closed by merge, C4).

## 9. NOT RUN in this pass (with reasons)

- Browser reproduction of A05 and all runtime journey checks — scoped
  into test-plan.md (TP-A05 etc.); this pass is the pack's read-only
  audit, and the A05 browser leg is the repair lane's fail-before test.
- Seeded-site runtime walks (minimal blog / creator / merchant) — the
  seeded fixtures exist in the tree's suites; standing them up belongs
  to the lanes' proof runs (TP-SEED), not the delta audit.
- Production build — not required for a read-only pass; CI-arbitrated
  per standing rig practice (labeled, not skipped silently).
- Any test-suite execution — none was needed to establish the delta;
  counts in §4 are the documents' own, quoted, never re-run or invented.

## 10. Deliverables in this directory

`surface-inventory.csv` (176 rows) · `journeys.csv` (37 rows) ·
`delta-ledger.csv` (69 rows) · `dependencies.md` · `test-plan.md` ·
this RESULT.md. One parked local commit on `v1-ux2-00-audit`; no push,
no PR — the push is the owner's tap.
