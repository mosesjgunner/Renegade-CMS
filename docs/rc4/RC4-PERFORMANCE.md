# RC4 Performance Baseline — measured at RC4-14

Measured Dec 6, 2026 on the RC4-14 tree (base: GitHub main `148b930`,
PR #192 merge). This document RECORDS measurements. It does not ratify
any budget: the V1-PERF-01 budgets stay PROVISIONAL until PERF-00
ratifies them against the frozen RC4 candidate, and PERF-00 consumes
this baseline as its input. Nothing in this pass was optimized —
measure first (the RC2-H-06 doctrine); optimization lanes belong to
the PERF program working against these numbers.

## Hardware / profile of record

- Rig: this VM — ~1.5 shared CPUs, 6 GB cell memory limit, PostgreSQL
  16 at stock defaults (max_locks_per_transaction=64,
  max_connections=100).
- Server under measurement: `next dev` (Turbopack) — the production
  build is rig-blocked locally (see RESULT.md §4). **Latency figures
  are therefore dev-profile figures**: they include dev-runtime
  overhead and are NOT production response times. The SQL call counts
  and rows returned are data-path facts and are mode-independent —
  per RC2-H-06, the counts and rankings are the durable output.
- World: the fresh fixture seed on a dedicated database
  (`rc414_bench_release_acceptance`, fresh migrations + `db:seed`
  only, no test-suite traffic): **1 site (demo-publication), 1
  published article, 1 member, 1 staff user, 1 media asset, 0 orders,
  0 queue items.** Absolute numbers are floors at this volume.
- Method: `tests/rc4-14/bench.mjs` over HTTP; every timing window is
  paired with the same window's `pg_stat_statements` delta — SQL calls
  AND rows returned, per the owner's scorecard rule. Session fixture:
  `tests/rc4-14/make-session.ts`. Raw JSON: `docs/rc4/evidence/RC4-14/`.

## Route matrix — all modules (RENEGADE_MODULES=all)

11 requests per route (1 cold + 10 warm). SQL totals are for all 11.

| Route                                  | Status | Warm p50 (dev) | SQL calls | Rows  | Calls/req |
| -------------------------------------- | ------ | -------------- | --------- | ----- | --------- |
| GET /                                  | 200    | 367 ms         | 397       | 243   | ~36       |
| GET /articles                          | 200    | 615 ms         | 881       | 661   | ~80       |
| GET /notes/demo-field-report (article) | 200    | 1,750 ms       | 1,387     | 1,354 | ~126      |
| GET /events                            | 200    | 231 ms         | 243       | 177   | ~22       |
| GET /store                             | 200    | 258 ms         | 320       | 210   | ~29       |
| GET /admin                             | 200    | 1,261 ms       | 34        | 34    | ~3        |
| GET /api/admin/schedule-health         | 200    | 250 ms         | 1,354     | 1,167 | ~123      |
| GET /api/content/:id?depth=2           | 200    | 103 ms         | 441       | 463   | ~40       |
| GET /api/social-queue-items?limit=5    | 200    | 35 ms          | 56        | 45    | ~5        |

## Route matrix — Lean floor (default module set)

| Route                          | Status | SQL calls | Rows  | Note                                                                                                           |
| ------------------------------ | ------ | --------- | ----- | -------------------------------------------------------------------------------------------------------------- |
| GET /                          | 200    | 397       | 243   | identical to all-modules (core floor work)                                                                     |
| GET /articles                  | 200    | 705       | 573   |                                                                                                                |
| GET article                    | 200    | 1,343     | 1,332 |                                                                                                                |
| GET /events                    | 404    | 221       | 166   | module not in the floor — correct gating; the calls are the not-found path (site resolution + redirect checks) |
| GET /store                     | 404    | 221       | 166   | same                                                                                                           |
| GET /admin                     | 200    | 1         | 1     |                                                                                                                |
| GET /api/admin/schedule-health | 200    | 265       | 254   | ~24 calls/req (fan-out scales with enabled modules)                                                            |
| GET /api/content/:id?depth=2   | 200    | 441       | 463   | identical to all-modules                                                                                       |
| GET /api/social-queue-items    | 404    | 23        | 23    | module gated, as in RC2-H-06                                                                                   |

## Findings (ranked)

1. **The RC2-H-06 bottleneck #1 is an order of magnitude smaller.**
   Schedule-health cost ~**1,235 SQL statements/request** at H-06;
   the post-H-07 anchor was 85 statements/request (H-07-era tree
   and module set); it costs ~**123/request** (all modules) and
   ~**24/request** (Lean) on this tree at this world size — the
   step up from the H-07 anchor tracks module growth since H-07. A residual per-item fan-out
   remains — the top queries are repeated `sites` selects (~19/req)
   and `member_site_roles` selects (~19/req) — and is the first
   optimization candidate for the PERF lanes, recorded here, not
   fixed in this pass.
2. **The public article page is the heaviest public surface**:
   ~126 SQL calls and ~123 rows per request, dominated by repeated
   member (author), site, category, and publication selects
   (~7–8 of each per request). Same shape as H-06's bottleneck #2,
   now quantified with rows.
3. **No slow individual queries.** The slow-query baseline
   (`evidence/RC4-14/slow-query-baseline.txt`: 5 rounds of the route
   mix, ranked by total time) shows the highest mean execution time
   at **0.49 ms**; totals are dominated by call _volume_ of small
   selects (site settings, sites, publications), not by any
   expensive plan. At this world size the cost profile is
   fan-out-driven, not plan-driven.
4. **Mixed-workload soak (all modules)**: 120 s, 4 concurrent
   workers cycling all 9 routes — 137 requests, **0 errors (no
   5xx)**, 7,288 SQL calls / 6,226 rows total. Dev-server RSS
   1,240–1,428 MB across the soak — a dev-mode figure (compile
   caches included), **not** the production envelope and not
   comparable to RC2-H-06's standalone numbers.

## Not measured here (blockers named)

- **Production-profile latency** (cold first-hit and warm p50/p95
  against the standalone build): NOT RUN — the production build is
  OOM-killed on this rig (two solo attempts recorded in RESULT.md);
  CI builds the artifact but runs no bench. Input to RC4-16 /
  PERF-00, which run on the frozen candidate.
- **Memory envelope re-proof** (Lean under a hard 1 GB cap, Standard
  at 2 GB, systemd-scope method of RC2-H-06): NOT RUN for the same
  reason — it needs the standalone server. The RC2-H-06 numbers
  (Lean fits under 1 GB as a stress fixture; Standard peaked 929 MB
  at 2 GB; practical floor is the 2 GB class) remain the latest
  measured envelope and are **not re-asserted as current** — they
  are carried as NOT RE-PROVEN into RC4-16.
- **Bundle sizes**: NOT RUN locally (no build output); the CI build
  emits them but this rig cannot read CI artifacts.

## Regression baselines (for PERF-00 to ratify or replace)

Recorded, not ratified: per-route SQL calls/rows above (fresh-seed
world, both profiles); soak error count 0 at 4-worker mixed load;
slow-query ceiling 0.49 ms mean at this volume. A future change that
raises a route's calls/request or rows/request materially against
these numbers is a regression by this baseline's definition, pending
PERF-00's ratified budgets.
