# PERF-07 — Result: JavaScript bundles and lazy loading

**Verdict: PASS with the measurement leg NOT RUN (rig).** The bundle
boundary is now enforced by a route-wide gate whose rules are proven
on fixtures; the source-level audit confirms zero editor/admin-only
leakage onto ordinary public routes; chunk-load failures gained a
real recovery path. Route-level size attribution from a production
build could not be produced on this rig (one solo build attempted —
BENCH.md) and is filed forward with the exact procedure, together
with the budget values that must come from it.

- **Branch:** `v1-perf-07-bundle-boundaries`, base fresh main
  `45c499e` (PERF-06 via #240 and the #246 format fix included).
- **Scope source:** adopted plan §PERF-07. Detail: SCOPE.md
  (claims/findings), INVENTORY.md (import-graph audit), BENCH.md
  (build attempt + measurement procedure).

## What was delivered

1. **Extended bundle gate** — `scripts/verify-presentation-bundles.mjs`
   rewritten from a 2-route check into a route-table gate: it
   discovers every `(page|layout)_client-reference-manifest.js` in the
   build, classifies each route (public / app / builder /
   builder-preview / rooms / payload-admin), detects Puck, Monaco,
   the Lexical editor stack, Yjs and HLS.js via manifest module
   markers + chunk-content fingerprints, enforces per-class
   forbidden/required rules (builder must carry Puck; HLS allowed
   only on rooms; Payload admin keeps its own stack but not Puck),
   and reports each manifest's JS as raw (decoded) and gzip
   (compressed-transfer estimate) bytes with budget enforcement where
   budgets are set. CLI contract unchanged
   (`npm run verify:presentation-bundles`, exit 0/1 after a build).
2. **Budget mechanism** — `scripts/presentation-bundle-budgets.json`:
   per-class + per-route compressed-JS budgets with the ratchet rule
   documented in the file. All values are null in this landing: no
   honest number exists without a completed build, and the PERF
   budget package remains the owner's to ratify.
3. **Chunk-failure recovery** — `src/app/(frontend)/error.tsx`: chunk
   load errors (stale page vs new build) now trigger one
   session-guarded full reload, and the manual retry reloads for
   chunk failures instead of re-rendering against the stale document.
   Ordinary errors keep the previous reset behavior; UI copy
   unchanged.
4. **Tests** — `tests/unit/perf07-bundle-gate.test.ts` (13 tests:
   classification, detection, per-class rules, budgets, CLI exit
   codes, all against synthetic `.next` fixtures) and
   `tests/unit/perf07-chunk-recovery.test.ts` (2 tests).

## Leakage verdict (acceptance line 1)

**Zero confirmed editor/admin-only leakage onto ordinary public
routes** — established at source level (INVENTORY.md): Puck's import
chain terminates at the builder route only; Monaco and Yjs have no
first-party import sites at all (Payload-admin transitive pins,
deduped to one version each); the Lexical editor is configured only
in server-side Payload config; HLS.js is a dynamic import on the
rooms surface, its one legitimate home. Build-manifest confirmation
of the same verdict is the extended gate's first full-build run —
NOT RUN here (below).

## Budgets (acceptance line 2)

**NOT RUN (rig).** No route sizes were measured, so no budget values
are claimed and no budget PASS is asserted. The gate mechanism,
budgets file and population procedure (BENCH.md §"How attribution
gets measured") are the deliverable; first full build — CI's
`verify:release` clean-clone build or a build-capable rig —
produces the baseline table.

## Gauntlet (final tree, solo/serialized against HARD-08)

| Leg                                      | Result                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production build                         | **NOT RUN** — one solo attempt died silently at "Creating an optimized production build …" (documented OOM signature; BENCH.md). CI arbitrates                                                                                                                                                                |
| Extended bundle gate vs a real build     | **NOT RUN** — no valid build exists. Gate verified on synthetic fixtures (13/13) and confirmed to fail cleanly with build guidance against the incomplete local `.next`                                                                                                                                       |
| format:check (repo-wide, Prettier 3.6.2) | **PASS**                                                                                                                                                                                                                                                                                                      |
| Lint (`eslint . --max-warnings=0`)       | **PASS** (exit 0)                                                                                                                                                                                                                                                                                             |
| Typecheck                                | **PASS** (exit 0). First attempt died at the default V8 heap — environment only, passed with `NODE_OPTIONS=--max-old-space-size=4096` (the HARD-07 accommodation). The leg caught one real defect — an untyped dynamic object in the gate script degraded its exported types — fixed with a JSDoc record type |
| Unit suite (full)                        | **PASS — 454 files / 3,766 tests**, including the lane's 15 new tests (gate 13/13, chunk recovery 2/2)                                                                                                                                                                                                        |
| Targeted integration                     | **NOT RUN** — no integration surface is touched: the only app-code change is a client error boundary with no server/DB contract, and no integration suite covers it; the gate and detector are covered by unit tests. Stated plainly rather than dressed up                                                   |
| Boundary ratchet                         | **PASS** — 130 accepted edges, shrink-only baseline intact                                                                                                                                                                                                                                                    |
| Import-cycle ratchet                     | **PASS** — 8 accepted clusters, no new cycles                                                                                                                                                                                                                                                                 |
| Privileged-call ratchet                  | **PASS**                                                                                                                                                                                                                                                                                                      |
| Cold/warm navigation, browser journeys   | **NOT RUN** — requires a running production build; joins the attribution follow-up (BENCH.md)                                                                                                                                                                                                                 |

## Findings filed forward

- **Budget population + CI wiring:** from the first full build's
  gate report, populate `presentation-bundle-budgets.json`, record
  the baseline table in BENCH.md, and add the gate to
  `scripts/verify-clean-clone.mjs` after its build step (procedure
  in BENCH.md). Until then the gate runs via the PR-template
  checklist, as the original did.
- **Module page-UI gating (SCOPE F4):** disabled modules lose their
  collections/APIs but not their page shells — a product-behavior
  decision for a later lane; no public-route bundle exposure.
- **PERF-06's data-layer residuals** (depth-2 presentation bundle /
  author-member resolution; serial candidate-probe chain) remain
  filed forward — database call counts, not JavaScript bundles; out
  of this lane's scope per the brief.
- **Attribution venue:** `next build` on a build-capable rig or CI;
  `next analyze` (installed Next 16 tooling) is the interactive
  equivalent. This rig's ceiling is documented in BENCH.md.

## Guard / anomaly record

No runtime execution-risk guard stop occurred in this (second)
re-fire; the lane's two prior setup stops are recorded in
`~/workspace/rc3-wave3-logs/progress-perf07.md`. Anomalies: the build
attempt's silent death (above); one VM replacement preceded the lane
(fresh VM at start, PostgreSQL already rebuilt by the HARD-08 lane);
the typecheck tooling's `next-env.d.ts` churn was reverted before
commit, as in prior lanes. Nothing was pushed; merges are the
owner's.
