# PERF-00 — Baseline, budget ratification package, bottleneck inventory — RESULT

Lane: V1-PERF-01 / PERF-00. Candidate: `19a799f62ff4c6d1ae685bd042f4303c4c2dee55`
(GitHub main, merge of PR #211). Branch: `v1-perf-00-baseline` (one local
commit, not pushed).

## Verdict summary

| Deliverable                                        | State                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Baseline manifest + inventory                      | DONE — BASELINE.md §1–2                                                                                                              |
| Re-measurement vs RC4-14                           | DONE — every route, both profiles, CONFIRMED identical (BASELINE.md §3)                                                              |
| Slow-query baseline                                | DONE — one corrected data point, flagged not claimed (BASELINE.md §3)                                                                |
| Fan-out quantification + call sites + fix proposal | DONE — BASELINE.md §4 + FANOUT-ANALYSIS.md; fix is a PROPOSAL for PERF-05, not implemented                                           |
| Budget ratification package                        | DONE — RATIFICATION-PACKAGE.md; budgets remain PROVISIONAL until the owner ratifies                                                  |
| #88 envelope re-proof                              | Harness + runbook DONE and self-tested; production legs **NOT RUN** (rig cannot build) — unblock path in ENVELOPE-REPROOF-RUNBOOK.md |
| Production build / smoke                           | NOT RUN locally (rig OOM ceiling) — CI arbitrates, as in RC4/UX lanes                                                                |

## What was measured (all on the pinned candidate)

- **Route SQL profile (RC4-14 harness, fresh-seed world, stock-default
  PostgreSQL 16):** 9 routes × 2 profiles — calls and rows **identical
  to RC4-14 on every route**. Headline figures unchanged: schedule-health
  123.1 calls/req all-modules, 24.1 Lean; article 126.1 / 122.1.
- **Fan-out window:** 11 authenticated schedule-health requests =
  1,355 calls / 1,188 rows; five shapes at exactly 19/req (two bundles:
  grant resolution `operator-grants.ts:327/:357`; host/site resolution
  `site-scope.ts:15/:35` via 13 formAccess + 6 timelineAccess access
  slots). Scales with enabled modules, NOT with jobs (0 jobs in world).
- **Slow-query window (45 requests):** top shape is a revision-document
  select, mean 2.233 ms — above RC4-14's stated 0.49 ms ceiling; all
  other shapes ≤ 0.748 ms. Recorded as a corrected data point under
  different box conditions, flagged as a PERF-04/05 investigation input,
  not asserted as a regression.
- **Soak (dev profile):** 107 requests, **0 errors**, 5,446 calls /
  4,635 rows; dev RSS 1,109–1,515 MB (not envelope evidence).

## The #88 leg — exact state

- `tests/perf-00/envelope-reproof.sh`: builds nothing; stages the
  standalone artifact, runs it under a systemd scope (MemoryMax,
  MemorySwapMax=0), benches the RC4-14 route matrix, and reports peak +
  OOM accounting from cgroup v2 where visible, else process-tree RSS
  with `capEnforcementVerified: false`.
- Self-test PASSES on this rig (twice): scope lifecycle works; a 192 MB
  hog moved sampled RSS by 192.7 MB both runs; teardown verified.
- **Rig finding:** this VM sandbox's systemd does not expose cgroup
  accounting (`MemoryCurrent=[not set]` even with MemoryAccounting=yes;
  the visible cgroup tree is a leaf; a 320 MB allocation inside a 64 MB
  scope survived). Cap enforcement cannot be verified here even aside
  from the build block.
- **NOT RUN:** Lean @ 1 GB and Standard @ 2 GB legs against the current
  candidate's production artifact. Unblock: CI verify environment or the
  owner's lab box, running ENVELOPE-REPROOF-RUNBOOK.md unchanged.
  Recorded verdict file: `envelope-lean.json` (status NOT_RUN).

## Gauntlet

| Leg                                                 | Result                                                                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations (empty DB, full chain)             | PASS — chain ends `20261206_100000_rc413_operations_backup`, 192 payload_migrations rows                                           |
| format:check (shipped files, pinned Prettier 3.6.2) | PASS                                                                                                                               |
| Typecheck                                           | PASS — exit 0                                                                                                                      |
| Lint                                                | PASS — eslint . --max-warnings=0, exit 0                                                                                           |
| Unit suite                                          | PASS — 425 files / 3,563 tests, all passed (includes the import-cycle and privileged-call ratchet tests behind A3/A4)              |
| Integration legs for added harnesses                | Envelope harness self-test PASS ×2 (recorded in envelope-selftest.json); bench harness legs are the re-measurement runs themselves |

Notes: a VM replacement wiped the rig mid-gauntlet (PostgreSQL gone);
the environment was rebuilt (PG 16.16, stock defaults re-verified,
role/DBs recreated) and the migrations leg re-run on the rebuilt rig.
All measurement data had been saved to this evidence directory before
the replacement and is unaffected. HARD-00 ran on the same VM in
parallel; no suites or builds were run concurrently.

## Files in this lane

- `docs/v1/perf/evidence/PERF-00/` — PLAN.md, BASELINE.md,
  RATIFICATION-PACKAGE.md, FANOUT-ANALYSIS.md,
  ENVELOPE-REPROOF-RUNBOOK.md, RESULT.md, metrics.json, bench JSONs
  (both profiles + soak), slow-query and fan-out window dumps,
  envelope-selftest.json, envelope-lean.json (NOT_RUN verdict).
- `tests/perf-00/envelope-reproof.sh` — the #88 re-proof harness.
- No production code changed. No fix was implemented: the fan-out fix is
  a proposal owned by PERF-05 (PERF-04 micro-item), per the lane scope.
