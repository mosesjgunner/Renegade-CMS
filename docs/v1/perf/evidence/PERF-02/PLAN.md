# PERF-02 — Architectural boundaries and circular dependencies — PLAN

Lane: V1-PERF-02 / PERF-02. Base candidate:
`76a47a3cddc552a3a77c746e7fc3cb036fea8954`, branch
`v1-perf-02-boundaries`. Worker A (analysis) → Worker B (implementation,
this lane) → coordinator gauntlet + single commit.

## Scope (from the adopted V1-PERF-01 plan, §PERF-02)

1. Build the dependency graph (repo's own static value-import graph as
   the dependency-cruiser equivalent — none is installed); identify
   strongly connected components, cross-domain internals, broad barrels
   and server/client leaks. (Worker A: ANALYSIS-GRAPH.md,
   ANALYSIS-CYCLES.md.)
2. Classify cycles by runtime risk and initialization impact;
   distinguish type-only and generated relationships. Ratchet existing
   unavoidable exceptions with owner, rationale and review trigger.
3. Define permitted dependency rules aligned with the plan's §4 target
   architecture and enforce them with a shrink-only ratchet following
   the RC4-14 pattern (pure functions in the script, CLI entrypoint,
   baseline JSON, unit-test gate).
4. Review static domain registration and optional feature gating;
   measure import/initialization cost before any lazy/separated
   registration experiment. (Worker A: ANALYSIS-REGISTRATION.md — gating
   is a post-import filter, so no experiment is justified in this lane.)
5. Pin declarative registration ordering with golden snapshots:
   Lean vs all-modules parity gate in the existing registration test
   home, comparing against a checked-in golden JSON, no database.
6. Conditional, optional: one narrowly-scoped cycle break (R4) only if
   it is a pure move with the cycle ratchet, the deliberately updated
   baseline, and the unit suite all green — otherwise revert and retain
   with rationale. R1/R2/R3 breaks are out of scope.

## Non-goals

No architectural rewrite, no lazy-registration experiment (unmeasured
benefit, measured zero import saving today), no payload-types
regeneration (known ~750-line local drift — filed finding instead), no
new dependencies, no behavior change beyond the conditional pure move.

## Method notes

- All graph work reuses the repo's own `buildImportGraph`
  (`scripts/check-import-cycles.mjs`) so the boundary ratchet and the
  cycle ratchet read the identical value graph.
- Characterization before change: the registration parity gate and the
  boundary ratchet were both verified GREEN on the unmodified tree
  before the conditional R4 attempt.
- No database, no build, no full suite in this lane (PostgreSQL
  unavailable on the rig; the coordinator runs the full gauntlet solo).
