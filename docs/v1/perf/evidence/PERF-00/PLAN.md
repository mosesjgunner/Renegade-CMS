# PERF-00 — Whole-system inventory and baseline — PLAN

Lane: V1-PERF-01 / PERF-00. Base candidate: `19a799f62ff4c6d1ae685bd042f4303c4c2dee55`
(main, merge PR #211). Branch: `v1-perf-00-baseline`. One local commit; not pushed.

## Scope (from the adopted V1-PERF-01 plan, §PERF-00)

1. Pin the baseline: environment manifest for the candidate at this commit
   (source commit, lockfile hash, DB version, migrations state, feature
   profile, tool versions) — see BASELINE.md.
2. Whole-system inventory: authored vs generated source, routes, modules,
   collections, globals, jobs, adapters, dependency sizes, cycle inventory.
3. Re-measure the RC4-14 harness paths (SQL calls + rows per request,
   all-modules and Lean profiles) on the current tree; confirm or correct
   the RC4-14 numbers. Quantify the residual `sites` / `member_site_roles`
   fan-out on schedule-health precisely; identify its call sites; analysis
   - fix proposal (fix lands in its owning PERF lane unless small,
     isolated and proven).
4. Budget ratification package: every §7 provisional budget with measured
   current value, proposed threshold, measurement method. Ratification is
   the owner's act; budgets remain PROVISIONAL until he ratifies.
5. #88 memory-envelope re-proof (RC4-16 carry-over): build the harness +
   exact run procedure for a build-capable environment; run every leg that
   does not require the production build; record the build-dependent leg
   NOT RUN with its unblock path. No fabricated envelope numbers.

## Non-goals

No architecture changes, no caching-layer additions, no PERF-01+ scope, no
speculative optimization. Anything not measured is labeled a hypothesis.

## Method notes

- Bench vehicle is `next dev` + `tests/rc4-14/bench.mjs`, identical to
  RC4-14's method, so call/row counts are comparable across passes.
  Latency figures are dev-profile and are never presented as production
  numbers (RC4-14 §2 doctrine, carried forward).
- Fresh fixture world per profile run: fresh migrations + `db:seed` on a
  dedicated bench database (`perf00_bench_release_acceptance`), matching
  RC4-14's world definition (1 site, 1 published article, 1 member,
  1 staff, 1 media asset, 0 orders).
- `pg_stat_statements` is a rig-side measurement setting on the disposable
  bench database only; the product never depends on it.
- PostgreSQL at stock defaults throughout (max_locks_per_transaction=64,
  max_connections=100 — verified by SHOW before measurement).
- All heavy legs run solo on this VM; a sibling lane (HARD-00) shares the
  box, so suites/builds are never run concurrently.
