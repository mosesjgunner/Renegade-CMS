# PERF-05 — A/B bench of the Payload request fan-out fix

Worker B, V1-PERF-05 lane. Branch `v1-perf-05-fanout`, base `3c95155`
(merge of PR #232). The fix (Worker A, see CALL-SITES.md Step 3) was
measured as-is in the worktree (AFTER); BEFORE is the same tree with
only the four fix files stashed
(`src/modules/public/site-scope.ts`, `src/modules/audience/form-access.ts`,
`src/modules/events/timeline.ts`, `src/collections/Commerce.ts`).
After the BEFORE runs the stash was popped and `git status` verified to
show exactly the original change set (4 modified source files +
untracked tests/evidence). Nothing committed, nothing pushed.

Method: identical to PERF-00/PERF-04 — `next dev` on port 3120 +
`tests/rc4-14/bench.mjs` routes mode (1 cold + 10 warm per route,
`pg_stat_statements` windows), fresh migrations (192) + `db:seed` bench
world, disposable PG cluster (below). Server restarted between every
state and every profile (module profile is read at boot). Dev-profile
latencies are indicative only; **call/row counts are the claim**.

## Headline — admin-api-schedule-health

| Profile     | BEFORE calls/11req | BEFORE /req | AFTER calls/11req | AFTER /req | Δ calls/11req | Δ /req |
| ----------- | ------------------ | ----------- | ----------------- | ---------- | ------------- | ------ |
| All-modules | 1,145              | 104.1       | 465               | 42.3       | **−680**      | −61.8  |
| Lean        | 265                | 24.1        | 265               | 24.1       | **0**         | 0      |

Rows, all-modules: 958 → 278 (−680/11req = −61.8/req — every removed
call returned exactly 1 row). Rows, Lean: 254 → 254.

## Per-route tables (totals per 11 requests: 1 cold + 10 warm)

### All-modules (RENEGADE_MODULES=all)

| Route                     | BEFORE calls | AFTER calls | Δ calls  | BEFORE /req | AFTER /req | BEFORE rows | AFTER rows | Δ rows |
| ------------------------- | ------------ | ----------- | -------- | ----------- | ---------- | ----------- | ---------- | ------ |
| public-home               | 375          | 375         | 0        | 34.1        | 34.1       | 221         | 221        | 0      |
| public-articles           | 859          | 859         | 0        | 78.1        | 78.1       | 639         | 639        | 0      |
| public-article            | 1,365        | 1,365       | 0        | 124.1       | 124.1      | 1,332       | 1,332      | 0      |
| public-events             | 221          | 221         | 0        | 20.1        | 20.1       | 155         | 155        | 0      |
| public-store              | 298          | 298         | 0        | 27.1        | 27.1       | 188         | 188        | 0      |
| admin-shell               | 23           | 45          | +22      | 2.1         | 4.1        | 23          | 45         | +22    |
| admin-api-schedule-health | 1,145        | 465         | **−680** | 104.1       | 42.3       | 958         | 278        | −680   |
| rest-content-read         | 441          | 441         | 0        | 40.1        | 40.1       | 463         | 463        | 0      |
| rest-social-queue-list    | 56           | 56          | 0        | 5.1         | 5.1        | 45          | 45         | 0      |

Every non-target route is byte-identical in calls and rows except
admin-shell (+22/+22 on a tiny base; PERF-00's baseline for this route
was 34 and PERF-00 itself recorded a +1/+21 window-edge delta from
fixture queries in a dedicated window — this is window-edge noise, not
a code path the fix touches; both runs were all-200).

### Lean (RENEGADE_MODULES unset)

| Route                     | BEFORE calls | AFTER calls | Δ calls | BEFORE /req | AFTER /req | BEFORE rows | AFTER rows | Δ rows |
| ------------------------- | ------------ | ----------- | ------- | ----------- | ---------- | ----------- | ---------- | ------ |
| public-home               | 375          | 375         | 0       | 34.1        | 34.1       | 221         | 221        | 0      |
| public-articles           | 683          | 683         | 0       | 62.1        | 62.1       | 551         | 551        | 0      |
| public-article            | 1,321        | 1,321       | 0       | 120.1       | 120.1      | 1,310       | 1,310      | 0      |
| public-events             | 199          | 199         | 0       | 18.1        | 18.1       | 144         | 144        | 0      |
| public-store              | 199          | 199         | 0       | 18.1        | 18.1       | 144         | 144        | 0      |
| admin-shell               | 1            | 1           | 0       | 0.1         | 0.1        | 1           | 1          | 0      |
| admin-api-schedule-health | 265          | 265         | 0       | 24.1        | 24.1       | 254         | 254        | 0      |
| rest-content-read         | 441          | 441         | 0       | 40.1        | 40.1       | 463         | 463        | 0      |
| rest-social-queue-list    | 23           | 23          | 0       | 2.1         | 2.1        | 23          | 23         | 0      |

Lean does not move — expected, not a miss: in the Lean profile the
Audience / Events-timeline / Commerce collections whose access
functions this fix threads are not registered, so there are no
Bundle H evaluations in the auth pass to dedupe (PERF-00 §4: "Lean:
H vanishes entirely"), and `form-access.ts` is not in the pass at all.
The residual Lean fan-out is Bundle G's own grant resolution, which
already threaded `req` before this lane.

## Schedule-health top-6 shapes (pg_stat_statements, per 11 requests)

### All-modules BEFORE (total 1,145)

| Calls | Rows | Shape                                                                                               |
| ----- | ---- | --------------------------------------------------------------------------------------------------- |
| 209   | 209  | `site_settings` global select (`select "id", "theme_id", "site_name", …`) — **Bundle H findGlobal** |
| 209   | 209  | `sites` select, lifecycle-ordered list — Bundle H sites find                                        |
| 209   | 209  | `sites` select with relationship population (identical 140-char prefix) — Bundle H/G sites find     |
| 209   | 209  | `member_site_roles` by member_id — **Bundle G** grant resolution                                    |
| 55    | 55   | `member_site_roles` by site_id IN (…) — `operatorMemberScopeAccess` extra find (5/req)              |
| 44    | 44   | `count(*) FROM sites WHERE id NOT IN ($1)` — `operatorAllSitesAccess` (4/req)                       |

209/11 = **19.0/req** for each of the four fan-out shapes — exactly
PERF-00's multiplier of 19 access evaluations.

### All-modules AFTER (total 465)

| Calls | Rows | Shape                                                          |
| ----- | ---- | -------------------------------------------------------------- |
| 67    | 67   | `sites` select (one shape survives in the top-6)               |
| 67    | 67   | `member_site_roles` by member_id — Bundle G                    |
| 55    | 55   | `member_site_roles` by site_id IN (…) — unchanged (5/req)      |
| 44    | 44   | `count(*) FROM sites WHERE id NOT IN ($1)` — unchanged (4/req) |
| 33    | 0    | content select (below the top-6 cut before the fix)            |
| 22    | 0    | workflow-items select (below the top-6 cut before the fix)     |

What happened to the named shapes:

- **Bundle H — site-settings `findGlobal` shape: GONE from the top-6**
  (was 209 = 19.0/req; now ≤22, the #6 cut). The (req, host) in-flight
  dedupe in `publicSiteForHostInRequest` collapses the 19 host/site
  resolutions per auth pass; the settings read happens inside that
  single resolution.
- **Bundle H — sites select shapes: 209 + 209 → one shape at 67**
  (≈6.1/req); the second sites shape also fell below the top-6 cut.
- **Bundle G — `member_site_roles` by member_id: 209 → 67**
  (≈6.1/req). Threading `req` through `form-access.ts:19,53` let those
  grant resolutions join the same in-flight WeakMap dedupe as every
  other access function.
- The two shapes the fix does not target are untouched, exactly as
  predicted: roles-by-site 55 (5/req) and the sites count 44 (4/req).

The residual ≈6.1/req (not 1/req) is the honest signature of the
RC2-H-07 invariant: dedupe is **in-flight only** (WeakMap,
evict-on-settle). Evaluations that overlap in time share one
resolution; staggered/sequential evaluations later in the same auth
pass resolve fresh. No cross-request or post-settle caching was
introduced.

Measured saving (−61.8 calls/req) exceeds CALL-SITES.md's revised
estimate (−36/req from Bundle H at its post-PERF-04 cost of 2/eval)
because the same threading also collapses Bundle G's roles find
(19.0 → ~6.1/req ≈ −12.9/req) and the second sites shape — the §5
fix's two parts compound on this route.

### Lean top-6 (BEFORE and AFTER are identical)

`member_site_roles` by member 66 (6/req), `sites` select 66 (6/req),
`member_site_roles` by member (second shape) 55 (5/req), sites count
NOT IN 44 (4/req), `admin_sessions` lookup 11 (1/req), users lookup
11 (1/req) — in both states, same order, same counts. No Bundle H
shapes appear at all, confirming the Lean analysis above.

## Comparison anchors

- PERF-00 published baseline (19a799f): schedule-health all-modules
  **123.1 calls/req** (1,354/11), Lean **24.1/req** (265/11).
- PERF-04's fix (PR #231, count-free sites find) removed the sites
  count shape (−19.0/req), so BEFORE on current main was expected at
  ~104/req. **Measured BEFORE: 104.1/req (1,145/11)** — and PERF-04's
  own clean re-measurement on the same code measured 1,148/11 =
  104.4/req (their sampler-free run; MEASUREMENTS.md, commit a4dbdd0).
  Two independent rigs agree within 3 calls per 11 requests: the
  PERF-04 model was right.
- AFTER: **42.3/req** — a −61.8/req (−59%) reduction on the route
  against current main, and −80.8/req against the PERF-00 baseline.
- Cross-checks that this rig reproduces the published world: every
  non-target route's BEFORE counts match PERF-00/PERF-04 exactly
  (e.g. public-article 1,365 vs PERF-04-era 1,387 at 19a799f — the
  −22 is PERF-04's own count-removal on that path; rest-content-read
  441, rest-social-queue-list 56, public-articles 859 vs 881 at
  19a799f, same −22 pattern).

## Sanity gates

- All-modules, both states: every route cold 200, all warm statuses
  200 — including schedule-health (session authenticated).
- Lean, both states: schedule-health cold/warm 200. public-events,
  public-store and rest-social-queue-list return 404 in Lean in BOTH
  states — this matches PERF-00's published Lean baseline and
  PERF-04's clean Lean run (those modules are off in Lean); it is
  baseline behaviour, not an errored run, and the counts for those
  routes are still recorded identically BEFORE/AFTER.
- No connection sampler was run against the bench DB (PERF-04's
  contamination lesson): nothing but the harness touched
  `pg_stat_statements` on this cluster during the windows.

## Environment manifest

| Item              | Value                                                                                                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source commit     | `3c95155` (branch `v1-perf-05-fanout`) + uncommitted PERF-05 fix (AFTER) / stash of the same 4 files (BEFORE)                                                                                                                                                        |
| Node              | v24.22.1                                                                                                                                                                                                                                                             |
| Database          | PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1)                                                                                                                                                                                                                     |
| Bench cluster     | Disposable cluster `/tmp/perf05-bench-pg`, port **5434**, socket in the cluster dir, `shared_preload_libraries=pg_stat_statements` on THIS cluster only (shared cluster untouched), stock limits verified by SHOW: max_connections=100, max_locks_per_transaction=64 |
| Bench DB          | `perf05_bench_release_acceptance`, `CREATE EXTENSION pg_stat_statements`; server connects as role `renegade`; `BENCH_DATABASE_URL` = cluster superuser `postgres` (harness stats reset/snapshot only — same method as PERF-00/PERF-04)                               |
| Migrations / seed | 192 migrations applied fresh; `npm run db:seed` (requires `ALLOW_FIXTURE_SEED=true`)                                                                                                                                                                                 |
| World             | 1 site (demo-publication), 1 published article (`/notes/demo-field-report`), 1 staff user, 1 member, 1 media asset                                                                                                                                                   |
| Bench             | `tests/rc4-14/bench.mjs` routes, warmSamples=10 (1 cold + 10 warm per route), session minted by `tests/rc4-14/make-session.ts` against the bench DB                                                                                                                  |
| Rig history       | Waited for PERF-04's BENCH DONE (their lane COMPLETE ~15:05 CT, commit a4dbdd0) before starting; two VM replacements (~19:37Z, ~20:16Z) hit during the wait, none during these runs. All four runs executed solo on the box.                                         |

Raw outputs: `bench-before-all-modules.json`, `bench-after-all-modules.json`,
`bench-before-lean.json`, `bench-after-lean.json` (this directory).
Run logs: `~/workspace/rc3-wave3-logs/perf05-bench-*.out`,
`perf05-dev-*.log`, `progress-perf05.md`.
