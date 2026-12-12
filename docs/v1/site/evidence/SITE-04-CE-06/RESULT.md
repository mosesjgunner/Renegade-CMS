# SITE-04 CE-06 — RESULT (completion-sweep prep remainder)

**Packet:** CE-06 — performance, cost and accessibility under real
workload. **Base:** tranche-2 delivery commit `09ca9147`.
**Status:** the prep remainder is **PREPARED**; the formal run remains
gate-time and feeds PERF-15 (it does not re-issue any PERF verdict).

## What this sweep added

- **F1's fix as a verified deliverable** — `WIRING.md` in this folder:
  the one-step wiring of `verify:presentation-bundles` into
  `src/scripts/verify-release.ts` after the production-build step,
  delivered as `verify-release-presentation-bundles.patch`
  (byte-identical to the state the sweep typechecked — zero errors —
  and unit-tested: the gate's own suite 13/13 PASS), with the exact
  placement and the budget-population procedure + table skeleton.
  Landing path: the owner's own upload (release wiring does not ride
  a feature branch). Until it lands, F1 stays OPEN in the CE-08
  ledger and the ≤150 KB budget stays UNMEASURED.

## What remains owed (unchanged from the prep run's §7, restated)

1. A completed production build on a build-capable host (CI) + the
   first bundle table recorded + budgets populated per WIRING.md.
2. HTTP-level lab runs on the **owner-chosen smallest supported
   host** (owner leg — NODED is the server bet; the exact smallest
   managed configuration is his call): ≥5 cold/warm runs per critical
   page, bounded concurrent workload, p50/p95 vs the ratified budgets
   (public warm p95 ≤200 ms, admin read ≤250 ms), restart/OOM behavior.
3. D20 through one real server process with the F2 fixture-isolation
   constraint applied (isolated fixture identities per leg).
4. Manual accessibility legs: keyboard, focus, screen-reader spot
   checks, reduced-motion — plus automated scans over CE-01's
   assembled fixture pages (fixtures now exist; the CE-02 capture
   apparatus is prepared).
5. Cost accounting from verified provider pricing for the chosen host.
6. Field CWV — NOT YET MEASURABLE until real traffic exists; lab
   evidence must never be presented as field conformance.

The prep run's measurements (island sizes, leakage attribution,
a11y contracts 267/267, D20 provisional service-layer runs) stand as
recorded in `site04-ce06-prep-evidence-2026-12-11.md` (goal files);
they are not repeated here.
