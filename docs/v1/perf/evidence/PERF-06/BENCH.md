# PERF-06 — A/B bench of the request-scoped dedupe fix

Worker B, V1-PERF-06 lane. Branch `v1-perf-06-rendering-caching`, base
`c6a90d3`. AFTER = lane tree with the Phase 1 fix applied (see
RESULT.md "What was built"). BEFORE = same tree with only the fix
files stashed (7 tracked source files; the new
`src/modules/public/publications.ts` moved aside; tests/evidence
untouched). After the BEFORE runs the stash was popped, the module
restored, and `git status` verified to show exactly the original
change set. Nothing committed, nothing pushed.

Method: identical to PERF-00/PERF-04/PERF-05 — `next dev` on port
3120 + `tests/rc4-14/bench.mjs` routes mode (1 cold + 10 warm per
route, `pg_stat_statements` windows), fresh migrations (192) +
`db:seed` bench world, disposable PG cluster (below). Server
restarted between every state and every profile. Dev-profile
latencies are indicative only; **call/row counts are the claim**.

## Headline

| Route / profile       | BEFORE /req | AFTER /req | Δ /req    |
| --------------------- | ----------- | ---------- | --------- |
| public-home, all-mod. | 34.1        | 29.1       | **−5.0**  |
| public-home, Lean     | 34.1        | 29.1       | **−5.0**  |
| public-articles, all  | 78.1        | 74.1       | **−4.0**  |
| public-articles, Lean | 62.1        | 58.1       | **−4.0**  |
| public-article, all   | 124.1       | 112.1      | **−12.0** |
| public-article, Lean  | 120.1       | 108.1      | **−12.0** |
| All other routes      | —           | —          | 0         |

Rows move with calls on the touched routes (home 221→188/11req,
article 1,332→1,244 all-modules; articles rows unchanged at 639 —
the removed archive calls were the duplicate `/articles` discovery
and redirect reads, which return few rows). BEFORE on this rig
reproduces PERF-05's published numbers **exactly** on every route
(home 375, articles 859, article 1,365, schedule-health 465,
rest-content 441 per 11 requests, all-modules; Lean 375/683/1,321) —
the rig and world are the same world PERF-05 measured.

One noise item: Lean schedule-health 265→269 calls (+4 on an
untouched route; all-modules is identical at 465). Recorded, not
hidden; the fix touches no schedule-health code path.

## Per-route tables (totals per 11 requests: 1 cold + 10 warm)

### All-modules (RENEGADE_MODULES=all)

| Route                     | BEFORE calls | AFTER calls | Δ calls | BEFORE /req | AFTER /req | BEFORE rows | AFTER rows | Δ rows |
| ------------------------- | ------------ | ----------- | ------- | ----------- | ---------- | ----------- | ---------- | ------ |
| public-home               | 375          | 320         | −55     | 34.1        | 29.1       | 221         | 188        | −33    |
| public-articles           | 859          | 815         | −44     | 78.1        | 74.1       | 639         | 639        | 0      |
| public-article            | 1,365        | 1,233       | −132    | 124.1       | 112.1      | 1,332       | 1,244      | −88    |
| public-events             | 221          | 221         | 0       | 20.1        | 20.1       | 155         | 155        | 0      |
| public-store              | 298          | 298         | 0       | 27.1        | 27.1       | 188         | 188        | 0      |
| admin-shell               | 45           | 45          | 0       | 4.1         | 4.1        | 45          | 45         | 0      |
| admin-api-schedule-health | 465          | 465         | 0       | 42.3        | 42.3       | 278         | 278        | 0      |
| rest-content-read         | 441          | 441         | 0       | 40.1        | 40.1       | 463         | 463        | 0      |
| rest-social-queue-list    | 56           | 56          | 0       | 5.1         | 5.1        | 45          | 45         | 0      |

### Lean (RENEGADE_MODULES unset)

| Route                     | BEFORE calls | AFTER calls | Δ calls | BEFORE /req | AFTER /req | BEFORE rows | AFTER rows | Δ rows |
| ------------------------- | ------------ | ----------- | ------- | ----------- | ---------- | ----------- | ---------- | ------ |
| public-home               | 375          | 320         | −55     | 34.1        | 29.1       | 221         | 188        | −33    |
| public-articles           | 683          | 639         | −44     | 62.1        | 58.1       | 551         | 551        | 0      |
| public-article            | 1,321        | 1,189       | −132    | 120.1       | 108.1      | 1,310       | 1,222      | −88    |
| public-events             | 199          | 199         | 0       | 18.1        | 18.1       | 144         | 144        | 0      |
| public-store              | 199          | 199         | 0       | 18.1        | 18.1       | 144         | 144        | 0      |
| admin-shell               | 1            | 1           | 0       | 0.1         | 0.1        | 1           | 1          | 0      |
| admin-api-schedule-health | 265          | 269         | +4      | 24.1        | 24.5       | 254         | 258        | +4     |
| rest-content-read         | 441          | 441         | 0       | 40.1        | 40.1       | 463         | 463        | 0      |
| rest-social-queue-list    | 23           | 23          | 0       | 2.1         | 2.1        | 23          | 23         | 0      |

The deltas are profile-identical (−55/−44/−132) because the deduped
loaders are profile-independent public-render code.

## The C6 answer — does `cache()` span generateMetadata ↔ page?

**Yes, within the render, for identical scalar keys — measured, not
assumed.** On public-home, the two `public-redirects` shapes fell
from 33 calls/11req (3.0/req) to 22 (2.0/req) in both profiles.
Before the fix, a home request executed redirect resolution three
times: proxy, generateMetadata's discovery, and the page's
discovery. After the fix only two executions remain — the proxy's
(its own scope; `cache()` never spanned proxy→render and still does
not) and ONE render-side execution shared by the metadata and page
phases. The settings global shape is unchanged at 33 (3.0/req):
proxy scope + the two load-bearing `includeTheme` keys, exactly the
floor INVENTORY §3.2 predicted.

Two qualifications, both by design:

- On public-article the page-phase discovery call carries the F7
  preloaded family/revision inputs, whose ids are part of its cache
  key — so it deliberately does NOT share the metadata phase's plain
  call. The article saving comes from the redirect dedupe (the page's
  standalone resolution now joins the metadata discovery's), the
  shared publications loader (layout + page), the hierarchy/settings
  dedupes in the long tail below the top-6 cut, and the two reads F7
  removes inside the page-phase discovery itself (family find +
  revision findByID). The article top shapes (`sites` 88, users 88,
  content 77+77 per 11req) do not move: they are driven by loaders
  outside this lane's dedupe set (host resolution across proxy +
  passes, the depth-2 presentation bundle, author/member resolution)
  — see RESULT.md residuals.
- The unit environment cannot reproduce any of this: React `cache()`
  is a passthrough in vitest (probe-verified — a cached function
  executes on every call without a Next request store). The unit
  tests therefore pin per-execution counts, cross-phase parity,
  keying safety and the no-store freshness contract; this bench is
  the execution-count proof, as it was for PERF-05's shapes.

Characterization counts (unit, fake payload, article path): ONE
discovery execution = 2 `public-redirects` finds + 1 content find +
1 article-family find + 1 revision findByID; the two-phase sequence
(metadata then page, no store) totals 3 redirect executions / 2
discovery executions in BOTH states — the fix changes nothing for
store-less callers. `perf06-characterization.test.ts`: 6/6 PASS in
the BEFORE tree and 6/6 PASS in the AFTER tree (file unchanged).

## Parity

- Statuses: identical before/after on all 9 routes in both profiles
  (all 200 in all-modules; Lean events/store/social-queue 404 in
  both states, the known profile artifact).
- HTML: raw response bytes differ slightly between states on the
  three touched routes — and also between two captures of the SAME
  state (articles 35,039 vs 35,067 bytes; article 45,290 vs 45,276),
  because the dev vehicle embeds a per-request `__next_r` id and
  Turbopack flight chunk numbering that shifts byte lengths. With
  all non-JSON-LD `<script>` blocks stripped, the remaining document
  — every markup byte, the head metadata, and the JSON-LD — is
  **byte-identical before/after** for public-home, public-articles
  and public-article (captures in the lane log directory,
  `cap-{before,after}-{home,articles,article}-*.html`). Untouched
  routes (events, store, REST, schedule-health) are byte-identical
  even raw. Redirect semantics are pinned by the unit suites
  (redirect-candidate-resolution 9/9; the loader-never-writes
  hit-count test) — the bench world seeds no redirect rules, so no
  live redirect target exists to diff; recorded as such.

## Sanity gates

- All-modules, both states: every route cold 200, all warm 200.
- Lean, both states: public-events/store and rest-social-queue-list
  404 in both states (modules unregistered in Lean — baseline
  behavior, counts still recorded).
- No connection sampler was run against the bench DB during the
  windows (PERF-04's contamination lesson).

## Environment manifest

| Item              | Value                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source commit     | `c6a90d3` (branch `v1-perf-06-rendering-caching`) + uncommitted PERF-06 fix (AFTER) / stash of the same 7 files + publications.ts moved aside (BEFORE)                                                                                    |
| Node              | v24.22.1                                                                                                                                                                                                                                  |
| Database          | PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1)                                                                                                                                                                                          |
| Bench cluster     | Disposable cluster `/tmp/perf06-bench-pg`, port **5435**, socket in the cluster dir, `shared_preload_libraries=pg_stat_statements` on THIS cluster only, stock limits verified by SHOW: max_connections=100, max_locks_per_transaction=64 |
| Bench DB          | `perf06_bench_release_acceptance`, `CREATE EXTENSION pg_stat_statements`; server connects as role `renegade`; `BENCH_DATABASE_URL` = cluster superuser `postgres` (harness stats only — same method as PERF-00/04/05)                     |
| Migrations / seed | 192 migrations applied fresh; `npm run db:seed` with `ALLOW_FIXTURE_SEED=true`                                                                                                                                                            |
| World             | 1 site (demo-publication), 1 published article (`/notes/demo-field-report`), 1 staff user, 1 member, 1 media asset                                                                                                                        |
| Bench             | `tests/rc4-14/bench.mjs` routes, warmSamples=10 (1 cold + 10 warm per route), session minted by `tests/rc4-14/make-session.ts` against the bench DB                                                                                       |
| Rig history       | Heavy work waited for HARD-05's gauntlet DONE marker in its progress log; all four runs then executed solo on the box, in AFTER-all, AFTER-Lean, BEFORE-all, BEFORE-Lean order                                                            |

Raw outputs: `bench-before-all-modules.json`,
`bench-after-all-modules.json`, `bench-before-lean.json`,
`bench-after-lean.json`, `metrics.json` (this directory).
Run logs: `~/workspace/rc3-wave3-logs/perf06-bench-*.out`,
`perf06-dev-*.log`, `perf06-capture-*.log`, `progress-perf06.md`.
