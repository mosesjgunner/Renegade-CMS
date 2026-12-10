# PERF-07 — Build attempt and bundle measurement record

## Verdict: route-level attribution NOT RUN (rig)

The plan's primary measurement — per-route initial/interaction JS
from build output — could not be produced on this rig. One solo
production build was attempted, per the lane brief, and it did not
complete. No numbers in this lane come from build output; the partial
`.next` tree the attempt left behind was **discarded unread** (the
brief and the plan agree: partial-build manifests are not
measurements, and route size is never inferred from chunks on disk).

## The attempt

| Fact          | Value                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command       | `node_modules/.bin/next build` (Next.js 16.4.5, Turbopack) run directly — `scripts/build.mjs`'s SBOM/standalone packaging is not needed for manifests and only adds memory pressure                                                                                                                                                                                                    |
| Started       | 2026-12-10 ~12:44 UTC, from clean `.next`, tree `45c499e`                                                                                                                                                                                                                                                                                                                              |
| Serialization | Solo build: no other build or full suite running; HARD-08 lane was in its DB-bound stage and was notified via the progress logs before and after                                                                                                                                                                                                                                       |
| Last log line | `Creating an optimized production build ...` — never advanced past it                                                                                                                                                                                                                                                                                                                  |
| Failure shape | Process vanished with no error output and an empty `.next/static`; free memory dipped to ~683 MB available during the optimization phase, then recovered to ~6.3 GB after the process died. This is the documented silent-OOM signature on this VM (AGENTS.md: production builds truncated at exactly this log line with no process left). Exit status unobservable (detached process) |
| Retries       | None. The brief allows one solo attempt; a second compile would also have collided with HARD-08's active exercise suite                                                                                                                                                                                                                                                                |

Corroborating context: PERF-05 and PERF-06 both recorded the same
local build outcome (NOT RUN — OOM) on this rig, with CI as the build
arbiter. Nothing about this tree's changes plausibly affects build
memory: the lane touches one client component, one script, tests and
docs.

## What stands in for measurement in this lane

1. **Source-level import-graph attribution** (INVENTORY.md): for each
   named heavy library, the complete import-site enumeration and
   route-reachability trace. This answers the acceptance question
   "does editor/admin-only code reach ordinary public routes" by
   construction — a library with no import path into a route's module
   graph cannot be in its bundle.
2. **The extended gate, fixture-verified**
   (`tests/unit/perf07-bundle-gate.test.ts`): the gate's rules are
   proven against synthetic manifest/chunk fixtures, so the first
   full build it runs against produces trustworthy verdicts and the
   per-route size table.

## How attribution gets measured (filed forward, exact procedure)

1. On any host that can complete the build (CI's `verify:release`
   clean-clone build, or a build-capable rig): `npm run build`.
2. `npm run verify:presentation-bundles` — prints every route
   manifest with JS chunk count, raw (decoded) bytes and gzip
   (compressed-transfer estimate) bytes, and any library detections.
   (`next analyze` offers the same data interactively per the
   installed Next 16 docs; the gate's table is the durable artifact.)
3. Record the table here as the PERF-07 baseline; populate
   `scripts/presentation-bundle-budgets.json` from it (per-class
   ceilings at the highest legitimate route in each class, rounded up
   to the next 10 KB), and wire the gate into
   `scripts/verify-clean-clone.mjs` after its build step so CI
   enforces the boundary on every release verification.
4. Budgets remain PROVISIONAL until the owner ratifies the PERF
   budget package; the gate reports, and only enforces values that
   have been deliberately written into the budgets file.

## Cold/warm navigation and failure/retry testing

NOT RUN (requires a running production build). The failure/retry half
is partially covered without one: the chunk-failure recovery added in
this lane is unit-tested at the detector level
(`tests/unit/perf07-chunk-recovery.test.ts`); the end-to-end
stale-page reload journey joins the browser-gate backlog with the
attribution run above.
