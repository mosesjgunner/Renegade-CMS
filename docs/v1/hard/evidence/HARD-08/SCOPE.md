# HARD-08 — Scope and dispositions

Program: V1-HARD-01, lane HARD-08 — "Stock PostgreSQL, migration and
lock resilience" (adopted plan, 2026-12-05).
Tree: `v1-hard-08-stock-postgres-lock-resilience` at base `45c499e`
(GitHub main, merge PR #246). Payload framework version in tree:
**3.90.2**. Local database: PostgreSQL **16.16** at stock defaults
(SHOW-verified, BASELINE §1). Production image:
**postgres:17.6-alpine** (compose.production.yaml), no settings
overrides — production runs stock defaults too.

## Scope as adopted

- Reproduce RC4-03's lock-table failure in a disposable stock
  PostgreSQL environment when safe, then verify the corrected
  rehearsal. Confirm effective settings with SHOW and record
  relation/type counts. Test all supported upgrade origins, not
  merely fresh schema.
- Inspect migrations for large transaction/lock footprints, long
  scans, destructive statements, duplicate constraints, ordering,
  runtime compatibility and failure recovery. Prefer bounded
  migrations where safe; never split atomic operations without
  correctness analysis. Use appropriate lock/statement timeouts and
  documented preflight.
- Exercise lock contention with a concurrent transaction, connection
  exhaustion, deadlock/serialization failure, DB restart and
  interrupted migration. Use bounded waits, safe retry and diagnostic
  output; avoid retrying a non-idempotent action blindly.
- Validate web/worker readiness excludes unapplied/incompatible
  schema. Do not auto-run destructive schema synchronization in
  production. Verify stock defaults on the actual production image.
- Track schema growth, index overhead and lock requirements with
  PERF-04; record any setting requirement and supported minimum
  version explicitly.

**Acceptance:** Fresh/upgrade/commercial migration checks and
clean-clone gate pass on stock supported DB; failures leave
recoverable state and readable diagnostics. No production schema
dropped as part of a test. Required overrides must be justified and
approved, not hidden.

## Exclusions (filed, not absorbed)

- **HARD-06 (PR #247) is not merged into this lane's base.** Main at
  `45c499e` carries 193 migrations; the HARD-06 repair adds one more
  (194) when the owner merges it. Nothing in HARD-08's scope depends
  on HARD-06 content; the migration inventory and all rehearsals run
  against the 193 on main. When #247 lands, the counts in BASELINE
  shift by exactly that one migration (a named unique index plus one
  column — both small, neither changes any HARD-08 conclusion).
- **F7-8's queue-path admission enforcement** (HARD-07, filed
  forward on the Payload `runHooks` framework interaction) is NOT
  assigned to HARD-08 by the plan and is not absorbed here.
- Owner decision-register items: no intersection with this lane's
  findings except the standing rule this lane re-confirms — the
  PostgreSQL `max_locks_per_transaction` stays at the stock default;
  raising it was proposed and rejected as the fix in RC4-03 and is
  not re-proposed. No decision item is enacted by this lane.
- Backup/restore and disaster recovery are HARD-09's; install and
  upgrade _procedure_ ergonomics are HARD-10's. This lane covers the
  database and migration layer those lanes stand on.
- The legacy RC1 harness scripts under `tests/rc1-*/` still contain
  the one-shot `DROP SCHEMA` pattern (noted in RC4-03). They are
  historical evidence harnesses outside the canonical gate and are
  not changed here; the operator-facing hazard is closed by
  documenting the batched pattern (RESULT, F8-3).

## Method

1. Static audit of all 193 migrations (per-direction statement
   classification) + registration/ordering verification.
2. Canonical gates at stock defaults: fresh, upgrade (rc3 +
   rc4-01 origins), commerce.
3. Scripted fault exercises against one dedicated disposable
   database (`hard08_fault_acceptance`), shipped as
   `src/scripts/hard08-lock-exercises.ts`: schema census + RC4-03
   53200 reproduction + chunked-reset proof; lock contention against
   the real migration runner; deadlock; connection exhaustion;
   SIGKILL mid-migration; PostgreSQL restart mid-migration.
4. Code/config verification for the production claims (compose,
   payload config, readiness routes).
5. Fixes only where the evidence shows a defect this lane owns;
   historical migrations are never edited.
