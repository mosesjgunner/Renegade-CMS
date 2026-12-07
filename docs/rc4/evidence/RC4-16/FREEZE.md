# RC4-16 — Candidate Freeze Record

**Freeze moment:** Sun Dec 6, 2026, ~17:40 CT, at the close of Phase A.
**Base (fresh GitHub main at branch cut):** `9f336ca42c8bb8b55490ca2980c1593b1021ffe8` — Merge PR #195 (RC4-15). Main had not moved past this head when the branch was cut.
**Branch:** `rc4-16-freeze-audit` (local only; delivery is the lead's after the owner's tap).

## The pinned candidate

The candidate is **base `9f336ca` + the Phase A change set below**. Phase A is the only
phase in which product code changed. From this freeze onward, RC4-16 adds **evidence and
ledger files only** (`docs/rc4/**`). If any later phase finds a defect in the pinned
candidate, it is recorded as a freeze-breaking finding; fixing it requires a new pin and
a re-run of the impacted gates (a lead/owner decision, not an in-pass edit).

**Product-diff fingerprint** (sha256 over: `git diff HEAD` for `src tests package.json
package-lock.json .github`, plus sha256sums of the untracked new files under `src`/`tests`):

```
da1a38e7acf633827109f52c233feb21c1b31562776a08658927f7364573bd21
```

This fingerprint is re-computed at delivery; any drift means the freeze was violated.

## Phase A change set (the complete delta from base)

Product code:

- `src/modules/operations/job-runner.ts` (NEW) — #83: `runQueueOnce` (per-queue
  advisory-lock serialization of schedule+claim+run, on the existing `withExecutionLock`
  primitive) and `runJobByIdOnce` (claim-state-guarded `runByID`).
- `src/modules/operations/tasks.ts` — #83: `recoverStaleOperationsJobs` stale-claim
  reconciler for the operations queue (media-pattern; budget 4; `operations-backup`
  6-hour threshold).
- `src/scripts/run-jobs-worker.ts` — #83: every queue drain routed through
  `runQueueOnce`; `OPERATIONS_STALE_CLAIM_MS` env (validated like
  `MEDIA_STALE_CLAIM_MS`); operations reconciler wired as the in-lock pre-step.

Tests:

- `tests/integration/rc415-jobs-webhooks-faults.integration.test.ts` — the RC4-15 fault
  file flipped: legs (a)/(a2) are positive contention proofs (both runners must fulfil;
  cross-process children must both print `CLAIM_RUN_DONE`), leg (c) flipped from
  KNOWN GAP to the reclaim + key-un-poisoning proof, new leg (f) covers the `runByID`
  guard.
- `tests/helpers/rc415-claim-process.ts` — drains via `runQueueOnce`.
- `tests/helpers/job-restart-process.ts` — mode `run` uses `runJobByIdOnce`.
- `tests/unit/operations-stale-claim-recovery.test.ts` (NEW, 7 tests).
- `tests/unit/job-runner.test.ts` (NEW, 8 tests).
- `tests/integration/rc416-privacy-governance.integration.test.ts` (NEW, 5 legs — #67
  deciding journeys on the real member-identity/analytics surfaces).
- `tests/integration/rc416-personalization-privacy.integration.test.ts` (NEW, 5 legs —
  #35 deciding journeys incl. the consent-route personalization-off purge).

Records:

- `docs/rc4/privileged-call-baseline.json` — deliberate ratchet update for exactly the
  three privileged usages the #83 design mandates (new `job-runner.ts` overrideAccess
  entry; `tasks.ts` overrideAccess 6→8; `run-jobs-worker.ts` processEnv 6→7), each with
  a specific written justification. `check:privileged-calls` PASS after the update.
- `docs/rc4/evidence/RC4-05/results.json`, `docs/rc4/evidence/RC4-07/results.json` —
  evidence-hygiene corrections of the two dangling test-path references RC4-15 found
  (#38 → the Playwright spec + rc405 overhaul suite; #27 → `dist-07-queue-worker`).

No new task slug, no migration, no `payload.config.ts` change, no node_modules patch,
no standing-enforcement change.

## Phase A verification (lead-run on this exact tree, before the freeze)

- `rc415-jobs-webhooks-faults.integration.test.ts` solo: **7/7 PASS** (contention leg
  (a) ×3 repetitions + cross-process leg (a2) green on the lead's own run; the builder's
  first run was also 7/7).
- `rc416-privacy-governance` + `rc416-personalization-privacy` solo: **10/10 PASS**.
- New unit files + media/commerce reconciler suites: **24/24 PASS** (builder-run).
- `operations-jobs.integration.test.ts` regression: **3/3 PASS** (builder-run).
- Typecheck: exit 0 (builder-run). `check:privileged-calls`: **PASS** (lead-run).
- #88 bench re-execution (dev-server profiles): route-level SQL calls/rows
  **byte-identical to RC4-14** on the all-modules profile; Lean identical except
  schedule-health +2 calls/+2 rows over 11 requests (noise). Soak 120 s × 4: 100
  requests, 0 errors, 51.9 SQL calls/req (RC4-14: 53.2). Bench JSONs in this folder.
  Production latency + memory envelope remain **NOT RE-PROVEN** (no standalone build
  artifact exists on this rig — the production build OOMs at the ~6 GB ceiling;
  PERF-00 owns them on the frozen candidate).

## A note on evidence discipline inside Phase A

One delegated Phase A audit produced a detailed product map for #67/#35 that **does not
exist in this tree** (it named `src/modules/community/privacy.ts`,
`src/modules/analytics/personalization.ts`, and two test files that are absent). The
test builder caught the fabrication by checking every seam before writing, discarded
that map in full, and rebuilt both suites against the real surfaces (independently
corroborated by a second audit). The fabricated map was used for **nothing** in the
freeze. It is recorded here because the exit audit should know one input was caught
and quarantined by verification, not by trust.
