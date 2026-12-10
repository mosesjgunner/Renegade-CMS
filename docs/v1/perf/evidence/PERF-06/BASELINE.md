# PERF-06 — Baseline numbers and A/B protocol

The numbers this lane is judged against. All values are extracted
from the bench JSONs / BENCH.md files already in
`docs/v1/perf/evidence/` (PERF-00, PERF-04, PERF-05) — nothing was
re-run for this document. Budgets remain PROVISIONAL (PERF-05
RESULT.md); the lane is judged on the A/B delta, not on a ratified
budget.

## 1. Bench method (identical across PERF-00 / PERF-04 / PERF-05)

- Vehicle: `next dev` on port **3120**, routes mode of
  `tests/rc4-14/bench.mjs` (route table at `bench.mjs:100-104`:
  `public-home` `/`, `public-articles` `/articles`,
  `public-article` = the seeded article's path, `public-events`
  `/events`, `public-store` `/store`).
- World: fresh migrations + `db:seed` bench world — **1 site /
  1 article / 1 staff / 1 member / 1 media asset** (PERF-05
  RESULT.md). Corpus-size caveat: `public-articles` is O(corpus)
  per request (SCOPE F2), so its per-request count understates
  production archives; the other routes are corpus-independent at
  this fixture size.
- Sampling: **1 cold + 10 warm** requests per route (11 total);
  SQL counted in `pg_stat_statements` windows on a disposable
  cluster; totals below are per-11-requests and per-request.
- **Call/row counts are the claim.** Dev-profile latencies are
  indicative only (PERF-05 BENCH.md) — they swing wildly between
  runs on this rig (e.g. PERF-05 Lean after-state warm p50s are
  _worse_ than before-state with identical call counts). Warm
  p50/p95 are recorded for the record, never as the gate.
- Profiles: all-modules (`RENEGADE_MODULES=all`) and Lean (unset).
  Note: in Lean, `public-events` and `public-store` returned 404 in
  PERF-05's runs (modules unregistered) yet still consumed their
  counted calls — the counts are comparable, the statuses are a
  profile artifact.

## 2. Per-route SQL calls / rows per request

### All-modules

| Route           | PERF-00 @ `19a799f`      | PERF-04         | PERF-05 before = after (current main lineage)  |
| --------------- | ------------------------ | --------------- | ---------------------------------------------- |
| public-home     | 36.1 calls / 22.1 rows\* | 34.4 / 20.4\*   | **34.1 / 20.1** (375 calls, 221 rows / 11 req) |
| public-articles | 80.1 / 60.1\*            | 78.5 / 58.5\*   | **78.1 / 58.1** (859, 639)                     |
| public-article  | 126.1 / 123.1\*          | 125.5 / 122.5\* | **124.1 / 121.1** (1,365, 1,332)               |
| public-events   | 22.1 / 16.1\*            | 20.4 / 14.4\*   | **20.1 / 14.1** (221, 155)                     |
| public-store    | 29.1 / 19.1\*            | 27.3 / 17.3\*   | **27.1 / 17.1** (298, 188)                     |

### Lean

| Route           | PERF-00 | PERF-04 | PERF-05 before = after   |
| --------------- | ------- | ------- | ------------------------ |
| public-home     | 36.1    | 34.4    | **34.1** (375, 221)      |
| public-articles | 64.1    | 62.5    | **62.1** (683, 551)      |
| public-article  | 122.1   | 121.5   | **120.1** (1,321, 1,310) |
| public-events   | 20.1    | 18.3    | **18.1** (199, 144)      |
| public-store    | 20.1    | 18.3    | **18.1** (199, 144)      |

\* PERF-00/PERF-04 rows-per-request derived from their JSONs'
`sql.rows / 11`; their published per-request call figures are the
JSONs' `sql.perRequest`. Sources:
`../PERF-00/bench-routes-{all-modules,lean}.json`,
`../PERF-04/bench-routes-{all-modules,lean}.json`,
`../PERF-05/bench-{before,after}-{all-modules,lean}.json` +
`../PERF-05/BENCH.md` tables (which agree with the JSONs).

Trend read: PERF-04 (count-query removal) bought ~2 calls/req on
every public route; PERF-05 bought **0** on public routes (by
design — its target was schedule-health, 104.1 → 42.3). The public
render repetition is untouched since PERF-00 measured it: that is
this lane's headroom.

### Warm latency (record only, dev profile, ms)

| Route / profile      | PERF-00 p50 / p95 | PERF-05 after p50 / p95 |
| -------------------- | ----------------- | ----------------------- |
| public-article, all  | 1,978.5 / 2,189.1 | 2,942.2 / 3,596.1       |
| public-articles, all | 626.1 / 688.0     | 801.9 / 907.8           |
| public-home, all     | 385.3 / 659.1     | 499.7 / 678.5           |
| public-article, Lean | 2,172.3 / 2,712.2 | 7,054.7 / 8,407.6       |

The Lean after-state latency regression at identical call counts is
rig noise (shared box, concurrent lanes) — the standing proof that
latency is not the gate on this vehicle. Response bytes are stable
across lanes (public-article ≈ 45.8–47.4 KB, public-home ≈ 35.2–36.8
KB) and serve as the HTML-parity check in the A/B.

### Shape-level baseline (where the calls are)

PERF-05 after-state, all-modules, top shapes per 11 requests —
the duplication fingerprint the fix must collapse (full analysis in
INVENTORY §3.2): public-article — `sites` 88 (8.0/req), users 88
(8.0/req), `publications` 77 (7.0/req), taxonomy shapes 77 + 77,
member profiles 66 (6.0/req); public-articles — `public-redirects`
55 (5.0/req), `sites` 55; public-home — settings global 33
(3.0/req), redirect shapes 33 + 33. A successful Phase 1 shows up
here first: repeated shapes should fall toward their
once-per-phase floor (≤ ~3/req, the proxy + metadata + render
scopes) even before the route total is read.

## 3. A/B protocol for this lane (mirrors PERF-05's, verbatim shape)

1. **Same tree, two states.** AFTER = lane tree with the fix
   applied. BEFORE = same tree with only the fix files stashed
   (`git stash` of the named source files; tests/evidence stay).
   Verify `git status` after popping shows exactly the fix change
   set. Base commit recorded (`c6a90d3` lineage + lane diff).
2. **Same world.** Fresh migrations + `db:seed` bench world on a
   disposable PG cluster, identical for both states; do not reseed
   between states unless the protocol says so (PERF-05 did not).
3. **Server restarted between every state and every profile**
   (module profile is read at boot): 4 runs = {before, after} ×
   {all-modules, Lean}, `next dev` port 3120,
   `tests/rc4-14/bench.mjs` routes mode, 1 cold + 10 warm per route,
   `pg_stat_statements` windows per route.
4. **Report per route:** calls/11, calls/req, rows/11, rows/req,
   Δ; top-shape table for the three public HTML routes; statuses
   (all 200 in all-modules) and warm response bytes per route —
   **bytes and statuses must match between states** (HTML parity),
   with any byte delta explained (whitespace/ordering) before a
   PASS is claimed.
5. **Characterization tests run in both states** (written against
   the unchanged code first, PERF-05 pattern): loader-execution
   counting test (settles SCOPE C6), metadata/page discovery
   parity, freshness set (SCOPE §5 items 1–4) — freshness tests
   must pass in AFTER; parity tests must pass in both.
6. **Heavy-work discipline:** one bench at a time on this box, no
   concurrent production build (standing rig rule); production
   build leg is coordinator/CI-arbitrated as in PERF-05.
7. Raw JSONs land in this directory as
   `bench-{before,after}-{all-modules,lean}.json`, with a BENCH.md
   in PERF-05's format.
