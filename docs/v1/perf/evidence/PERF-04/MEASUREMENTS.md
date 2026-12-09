# PERF-04 — Measurements (the three workstreams RESULT.md left NOT RUN)

Lane: V1-PERF-04 measurement workstreams only. Candidate: current GitHub
main `ac31fa019553ea6afdc93390071a3d4807c3e862` (merge of PR #231 — the
PERF-04 count-free fix itself). Owner go-ahead for the bench / DB
measurement steps given explicitly 2026-12-09. This document closes the
three workstreams the PERF-04 lane's RESULT.md recorded as NOT RUN
(bench re-measurement, revision-select EXPLAIN, pool inventory) plus the
pg_stat_statements availability record. **No code change and no index
migration result from these measurements** — the only commit is this
evidence. Budgets remain PROVISIONAL.

## Environment and method notes (read before the numbers)

- **Bench vehicle:** PERF-00's own harness (`tests/rc4-14/bench.mjs`,
  routes mode: 1 cold + 10 warm per route, 9 routes, both profiles),
  same bench world as PERF-00 (fresh migrations + `db:seed`: 1 site,
  1 published article, 1 staff user, 1 member, 1 media asset, 0 orders).
  Dev-profile server — latencies are not production evidence; SQL call
  and row counts are the durable output, as in PERF-00.
- **pg_stat_statements lives on a disposable bench cluster only.** The
  harness counts through `pg_stat_statements`, which is **not loaded
  on the shared cluster** (see WS3). Per the adopted plan §PERF-04
  ("enable `pg_stat_statements` in disposable benchmark environments
  where available"), the bench ran against a throwaway PostgreSQL 16
  cluster (port 5433, own data directory, destroyed with the VM) with
  the extension preloaded there and nowhere else. The shared cluster
  was never reconfigured and never restarted for this lane. Stock
  defaults verified on both clusters: `max_connections=100`,
  `max_locks_per_transaction=64` (never raised).
- **Harness stats access:** `pg_stat_statements_reset` is
  superuser-only; the harness's `BENCH_DATABASE_URL` therefore pointed
  at the bench cluster's `postgres` superuser on the bench database
  (stats reset/snapshot only). The measured server always connected as
  the app role `renegade`. Same arrangement as PERF-00's rig.
- **Two VM replacements interrupted this lane** (the rig lived in
  `/tmp`). The first completed all-modules run was additionally
  **contaminated**: the connection sampler queried `pg_stat_activity`
  through the bench database itself, so its own statements were counted
  in the harness windows (its query shape is visible in that run's
  `topQueries` at 46 calls in the schedule-health window). That run is
  preserved as `bench-routes-all-modules-contaminated-run.json` and is
  used only as a cross-check (WS1). The reported runs re-sampled
  connections through the cluster's `postgres` database
  (`pg_stat_activity` is cluster-wide; `pg_stat_statements` is
  per-database), which cannot contaminate the bench windows.
- Reported bench numbers are from **one clean bench pass per profile**
  (each route pre-warmed once before its window so dev-compile time
  stays out of the counts), corroborated by the independent
  contaminated-run cross-check in WS1. All-modules run: every hit 200,
  0 errors. Lean run: 200s except `public-events`, `public-store`,
  `rest-social-queue-list` at 404 — identical to PERF-00's Lean
  baseline (those routes belong to modules Lean disables); not errors.

## WS1 — Bench re-measurement on current main

### All-modules profile — SQL calls / rows per 11 requests (1 cold + 10 warm)

| Route                     | PERF-00 calls | Measured calls | Δ    | PERF-00 rows | Measured rows | Δ    | Calls/req 123.1-base → measured |
| ------------------------- | ------------- | -------------- | ---- | ------------ | ------------- | ---- | ------------------------------- |
| public-home               | 397           | 378            | −19  | 243          | 224           | −19  | 36.1 → 34.4                     |
| public-articles           | 881           | 864            | −17  | 661          | 644           | −17  | 80.1 → 78.5                     |
| public-article            | 1,387         | 1,381          | −6   | 1,354        | 1,348         | −6   | 126.1 → 125.5                   |
| public-events             | 243           | 224            | −19  | 177          | 158           | −19  | 22.1 → 20.4                     |
| public-store              | 320           | 300            | −20  | 210          | 190           | −20  | 29.1 → 27.3                     |
| admin-shell               | 34            | 37             | +3   | 34           | 37            | +3   | 3.1 → 3.4                       |
| admin-api-schedule-health | 1,354         | 1,148          | −206 | 1,167        | 961           | −206 | **123.1 → 104.4**               |
| rest-content-read         | 441           | 443            | +2   | 463          | 465           | +2   | 40.1 → 40.3                     |
| rest-social-queue-list    | 56            | 56             | 0    | 45           | 45            | 0    | 5.1 → 5.1                       |

### Lean profile — SQL calls / rows per 11 requests

| Route                     | PERF-00 calls | Measured calls | Δ   | PERF-00 rows | Measured rows | Δ   | Calls/req → measured |
| ------------------------- | ------------- | -------------- | --- | ------------ | ------------- | --- | -------------------- |
| public-home               | 397           | 378            | −19 | 243          | 224           | −19 | 36.1 → 34.4          |
| public-articles           | 705           | 688            | −17 | 573          | 556           | −17 | 64.1 → 62.5          |
| public-article            | 1,343         | 1,337          | −6  | 1,332        | 1,326         | −6  | 122.1 → 121.5        |
| public-events             | 221           | 201            | −20 | 166          | 146           | −20 | 20.1 → 18.3          |
| public-store              | 221           | 201            | −20 | 166          | 146           | −20 | 20.1 → 18.3          |
| admin-shell               | 1             | 6              | +5  | 1            | 6             | +5  | 0.1 → 0.5            |
| admin-api-schedule-health | 265           | 268            | +3  | 254          | 257           | +3  | 24.1 → 24.4          |
| rest-content-read         | 441           | 443            | +2  | 463          | 465           | +2  | 40.1 → 40.3          |
| rest-social-queue-list    | 23            | 23             | 0   | 23           | 23            | 0   | 2.1 → 2.1            |

### Headline verdict — the PERF-04 prediction is CONFIRMED by measurement

- Schedule-health, all-modules: **123.1 → 104.4 calls/req** (1,354 →
  1,148 calls per 11 requests; rows 1,167 → 961). The PERF-04 lane's
  model predicted ~104 calls/req from removing the `sites` count shape
  (−19.0/req). Measured removal: **−18.7 calls/req**. The model-derived
  figure in RESULT.md is now a measured figure.
- The signature is exactly the fix and nothing else: on every route
  that reaches `publicSiteForHost`, the row delta **equals** the call
  delta (a `count(*)` returns exactly one row), and routes that never
  reach those finds moved by 0 to +3 calls (tree drift between
  `19a799f` and `ac31fa0`, noise scale). Public routes dropped
  −17…−20 per 11 requests in **both** profiles (the count removal is
  profile-independent); schedule-health's larger drop is the same
  removal at that route's fan-out multiplicity.
- Lean schedule-health shows no measurable change (24.1 → 24.4): at
  Lean's multiplicity the removed count term is inside the ±3-call
  noise band. Reported as measured, not rounded into a win.
- Small positive deltas on routes the fix doesn't touch
  (admin-shell +3 all-modules / +5 Lean on tiny bases, rest-content-read
  +2) are attributed to code merged between the PERF-00 candidate and
  current main, not to PERF-04; none is investigated here (counts of
  1–6 statements per 11 requests).
- **Cross-check (independent run):** the contaminated all-modules run
  measured schedule-health at 1,191 calls with the sampler's own shape
  visible at exactly 46 calls in that window; 1,191 − 46 = 1,145 →
  104.1 calls/req, and 1,354 (PERF-00) − 209 (the removed count shape
  at 19/req) + 46 (sampler) = 1,191 exactly. Two independent runs, two
  counting conditions, same answer within 0.3 calls/req.
- Raw files: `bench-routes-all-modules.json`, `bench-routes-lean.json`
  (clean runs; include per-route warm timing medians — contention-era
  dev-profile latencies, not evidence), and
  `bench-routes-all-modules-contaminated-run.json` (cross-check only).

## WS2 — Revision-document select: EXPLAIN and index verdict

PERF-00 flagged this column-list shape at mean **2.233 ms** (25 calls,
55.8 ms total in a 45-request mixed window) against RC4-14's 0.49 ms
ceiling, and recorded it as a corrected data point, not a proven
regression. Raw evidence: `explain-revision-select.txt`,
`pg-stat-bench-window.txt`.

**What the shape actually is on current main:** in a dedicated
11-request article window, `pg_stat_statements` shows two
revision-records shapes — relationship-population fetches **by primary
key** (`WHERE id IN ($1)` and `WHERE id = $1 … LIMIT $2`, both
`ORDER BY created_at DESC`): 44 + 33 = 77 calls (7 per article
request), mean **0.068 / 0.061 ms**, total 5.0 ms. The
`loadBundleByArticleId` bundle find (`persistence.ts:353-363`,
`WHERE article_id = $1 ORDER BY sequence LIMIT 100`) did not fire in
the article-render window; it is EXPLAINed anyway (Shape C).

**EXPLAIN (ANALYZE, BUFFERS), seeded world (1 revision row):**

| Shape | Plan (decisive node)                                 | Exec time |
| ----- | ---------------------------------------------------- | --------- |
| A     | by-id IN — hash join over the 1-row table            | 0.212 ms  |
| B     | by-id = — Index Scan on `revision_records_pkey`      | 0.063 ms  |
| C     | bundle — Bitmap Index Scan on `article_sequence_idx` | 0.060 ms  |

**Controlled volume** (one transaction, rolled back: +2,000 synthetic
revisions for the seeded article, ~0.5 KB documents — same order as the
seed's 591 B; table verified back at 1 row after ROLLBACK):

| Shape  | Plan at 2,001 rows                                            | Exec time |
| ------ | ------------------------------------------------------------- | --------- |
| A      | Hash Semi Join + seq scan (100-id IN set, reconstructed form) | 0.950 ms  |
| C      | Index Scan on `article_sequence_idx`, LIMIT 100               | 0.077 ms  |
| C tail | OFFSET 1900 probe (not an app pattern): seq scan + sort       | 4.164 ms  |

**Verdict: NO index migration — not justified by any measurement.**
The indexes this table needs already exist (`revision_records_pkey`,
`revision_records_article_idx`, and the UNIQUE `article_sequence_idx`
on `(article_id, sequence)`), and every shape the app actually issues
is index-served and sub-millisecond at seed scale and at 2,000
revisions per article. Shape A's at-volume plan uses a seq scan only
because the reconstructed IN-subquery form invites it; the app's real
form binds a literal id list (PK lookups), and even the reconstructed
form costs 0.95 ms for 100 rows. The OFFSET tail probe (4.2 ms) is a
pattern the app does not use — the bundle find reads the first 100 by
sequence with no offset. Finally, the 2.233 ms mean itself is **not
reproduced**: the same shape family measures 0.061–0.068 ms mean on
current main, consistent with PERF-00's own caveat that its window ran
under sibling-lane load that inflates server-side execution times. The
flag is closed as a measurement-conditions artifact, not a plan defect
and not a regression. **No migration is proposed; none was written.**

## WS3 — pg_stat_statements availability (shared cluster)

**Per-statement capture is NOT AVAILABLE on the shared cluster.**
`shared_preload_libraries` is empty there (verified as superuser), and
`SELECT * FROM pg_stat_statements LIMIT 1` against
`rc118b_fix_release_acceptance` returns
`ERROR: relation "pg_stat_statements" does not exist`. Enabling it
requires a server restart and is **the owner's decision** — this lane
did not enable it, did not restart the shared server, and changed no
server setting anywhere. What is available without it was captured to
`pg-stat-fallback.txt` (all captures labelled by cluster):
`pg_stat_database` for the shared cluster, and
`pg_stat_user_tables` / `pg_stat_user_indexes` for the shared
acceptance database (a freshly recreated cluster — counters near
zero, an availability record, not workload evidence) and for the
bench database (where this lane's workload actually ran). Per-statement
evidence for WS1/WS2 comes from the disposable bench cluster only,
where the extension was preloaded for exactly that purpose.

## WS4 — Connection pool inventory and verdict

**Inventory (code, verified on current main):** exactly one production
pool — `src/payload.config.ts:97`, `pool: { connectionString }`, with
**no `max`, no timeouts, and no env override anywhere in `src/`**, so
node-postgres defaults apply (`max = 10`, verified in the installed
`pg/lib/defaults.js`). Every `payload.db.pool` / drizzle consumer
borrows that same pool; `getPayload` is a per-process singleton.
Separate processes carry their own copy: the jobs worker
(`src/scripts/run-jobs-worker.ts`, another max-10), plus
single-connection `pg.Client`s in the live-destination worker
(`src/scripts/live-destination-worker.ts:41`) and the backup job
(`src/modules/operations/backup-job.ts:183`, transient), plus
transient Payload CLI/verify processes (max-10 each while alive).
Worst-case steady-state budget: **web 10 + jobs worker 10 + live
worker 1 = 21 of `max_connections = 100`** (≈33 with a CLI process and
a backup overlapping).

**Observed (bench runs, sampled every 2 s through the cluster's
`postgres` database):**

| Run                                           | Samples | Peak total conns to bench DB    | Peak active |
| --------------------------------------------- | ------- | ------------------------------- | ----------- |
| All-modules (clean)                           | 49      | 10                              | 1           |
| Lean (clean)                                  | 38      | 9                               | 1           |
| All-modules (contaminated run, corroboration) | 446     | 11 (incl. 1 sampler connection) | 2           |

Raw series: `connections-all.csv`, `connections-lean.csv`,
`connections-all-contaminated-run.csv`. The bench is sequential
(one request in flight), so peak active of 1–2 is expected; the
meaningful observation is that **total connections plateau exactly at
the web pool's implicit max of 10** and never approach the server
limit.

**Verdict: pool sizing is ADEQUATE; no change is required or
proposed.** Worst-case multi-process demand (~21–33) sits far under
the stock `max_connections = 100`, and observed demand saturates the
pool's own implicit cap rather than the server's. One observation for
the record, not a change: the web pool's max is an implicit library
default, so a future dependency upgrade could silently move it;
making it explicit is a one-line hardening a later lane may choose —
this lane changes no code.

## Files in this workstream

- `MEASUREMENTS.md` — this document.
- `bench-routes-all-modules.json` / `bench-routes-lean.json` — clean
  bench runs (harness output, unmodified).
- `bench-routes-all-modules-contaminated-run.json` — the interrupted
  era's completed all-modules run, sampler-contaminated; cross-check
  only, never a headline source.
- `explain-revision-select.txt` — raw EXPLAIN (ANALYZE, BUFFERS)
  output, seed world + in-transaction volume runs (the file also
  preserves two failed volume attempts — a SQL aggregate error and an
  enum-value error, both rolled back — before the corrected run).
- `pg-stat-bench-window.txt` — the revision shapes' pg_stat_statements
  capture from the article window.
- `pg-stat-fallback.txt` — WS3 availability captures, cluster-labelled.
- `connections-all.csv` / `connections-lean.csv` /
  `connections-all-contaminated-run.csv` — connection sampler series.

## Process record (for the next lane)

This workstream took three rig builds: two VM replacements destroyed
the `/tmp` bench rig mid-run (the first also killed a dev server under
sibling-lane load at load average 22.8), and the platform's
package-intent replay held the apt locks for ~25 minutes during the
third rebuild (PostgreSQL was reinstalled from the local `.deb` cache
lineage once the replay finished). Stage outputs were persisted to
`~/workspace` after each step, which is why the contaminated run's
JSON, both workers' notes, and the fallback captures survived.
Worker notes: `~/workspace/rc3-wave3-logs/perf04-measure-worker-a.md`,
`perf04-measure-worker-b.md`; progress log:
`~/workspace/rc3-wave3-logs/progress-perf04-measure.md`.
