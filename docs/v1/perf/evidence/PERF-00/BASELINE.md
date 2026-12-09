# PERF-00 — Baseline manifest and inventory

Candidate: `19a799f62ff4c6d1ae685bd042f4303c4c2dee55` (GitHub main,
merge of PR #211) + this lane's evidence/harness files. Tree was clean at
pin time; the lane adds only `docs/v1/perf/**` and `tests/perf-00/**`.

## 1. Environment manifest

| Item                | Value                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source commit       | 19a799f62ff4c6d1ae685bd042f4303c4c2dee55                                                                                                                                                                  |
| Lockfile            | package-lock.json (lockfileVersion 3), sha256 `f205bed852f3cef7d57b91ed92add015340c0fe7db51cc5ac6a70fee6540d059`                                                                                          |
| package.json sha256 | `401deb1d23db5fbc6a752e494153da32309b9b0fbfaf5c6600e664ba3af39462`                                                                                                                                        |
| Node / npm          | v24.22.1 / 10.9.4                                                                                                                                                                                         |
| Framework           | Next.js 16.4.5, Payload 3.90.2, React 19.2.8, TypeScript 5.9.2, Tailwind 4.3.3                                                                                                                            |
| Test tooling        | Vitest 3.2.7, Playwright ^1.62.1, ESLint 9.35.0, Prettier 3.6.2 (pinned)                                                                                                                                  |
| Database            | PostgreSQL 16 (rig install; stock defaults — max_locks_per_transaction=64, max_connections=100, verified by SHOW before measurement)                                                                      |
| Migrations state    | 193 migration modules + 11 JSON snapshots in src/migrations/; fresh-migration leg of the gauntlet applies the full chain to an empty database (see RESULT.md)                                             |
| Feature profiles    | Lean = default module floor (RENEGADE_MODULES unset); All = RENEGADE_MODULES=all (18 optional modules over the floor). Registry: src/modules/module-registry.ts                                           |
| Rig                 | This VM: ~1.5 shared CPUs effective, 6 GB cell memory limit; production build OOM-blocked here (see RESULT.md)                                                                                            |
| Bench world         | Fresh migrations + `db:seed` on `perf00_bench_release_acceptance`: 1 site (demo-publication), 1 published article, 1 member, 1 staff user, 1 media asset, 0 orders — identical world definition to RC4-14 |

## 2. Source inventory (static, commit 19a799f)

| Surface                                             | Count                                                                                                                                                                                                                  | How obtained                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Authored src/ TS/TSX (excl. migrations + generated) | 1,344 files / 312,239 lines                                                                                                                                                                                            | find + wc, generated = payload-types.ts + importMap.js                        |
| All src/ TS/TSX                                     | 1,538 files / 349,415 lines                                                                                                                                                                                            | find + wc                                                                     |
| — of which src/modules                              | 787 files / 236,724 lines                                                                                                                                                                                              | largest areas: podcast-studio 108 files, admin 78, commerce 74                |
| — src/app                                           | 489 files / 56,613 lines                                                                                                                                                                                               |                                                                               |
| — src/collections                                   | 27 files / 12,401 lines                                                                                                                                                                                                |                                                                               |
| Generated                                           | src/payload-types.ts (19,522 lines), src/app/(payload)/admin/importMap.js (124 lines)                                                                                                                                  | identified generated files                                                    |
| Migrations                                          | 193 .ts (incl. index) + 11 .json snapshots                                                                                                                                                                             | src/migrations/ listing                                                       |
| Next.js routes                                      | 93 pages, 349 route handlers (318 API, 3 Payload, 28 non-API)                                                                                                                                                          | src/app page.tsx / route.ts census                                            |
| Payload collections                                 | 239 authored (244 incl. 5 Payload-internal)                                                                                                                                                                            | generated Config type in payload-types.ts                                     |
| Payload globals                                     | 2 authored (site-settings, network-settings)                                                                                                                                                                           | same                                                                          |
| Job tasks                                           | 45 named tasks (+ runtime-composed optional export tasks)                                                                                                                                                              | task registrations                                                            |
| Custom Payload admin views                          | 13                                                                                                                                                                                                                     | registration census                                                           |
| Tests                                               | 1,242 files — unit 425, integration 179, browser 62, other 576                                                                                                                                                         | tests/ census by suite dir                                                    |
| Scripts                                             | 20 in scripts/, 48 in src/scripts/                                                                                                                                                                                     | listing                                                                       |
| Dependencies                                        | 30 direct + 16 devDependencies                                                                                                                                                                                         | package.json                                                                  |
| Lockfile packages                                   | 1,016 entries (1,015 non-root — matches RC4-14's SBOM component count), 957 unique names, 40 names at 2+ versions                                                                                                      | package-lock.json parse                                                       |
| Multi-version hotspots                              | @emnapi/runtime (3 versions), eslint-visitor-keys (3), picomatch (3), semver (2), tsx (2), @next/env (2)                                                                                                               | lockfile parse — PERF-01 input                                                |
| Import cycles                                       | 9 accepted clusters / 36 member files, all justified                                                                                                                                                                   | docs/rc4/import-cycle-baseline.json; ratchet: scripts/check-import-cycles.mjs |
| Privileged-call baseline                            | 582 files across 4 classes, every entry justified                                                                                                                                                                      | docs/rc4/privileged-call-baseline.json (RC4-14)                               |
| Largest authored files                              | src/modules/public/discovery.ts 3,677 lines; src/modules/community/service.ts 2,853; src/modules/admin/AudienceCommandCenter.tsx 2,539; src/collections/Publishing.ts 2,428; src/modules/admin/ReleaseCenter.tsx 2,408 | wc -l — PERF-03 input                                                         |

Caveat (recorded, PERF-02 input): three module-registry slugs
(`market-sellers`, `renegade-deliveries`, `extension-records`) were not
seen in the generated-types collection enumeration, so the floor/optional
collection split (registry claims 169 optional collections) needs a
programmatic recount before later lanes rely on it.

## 3. Re-measurement vs RC4-14

Method: RC4-14's own harness (`tests/rc4-14/bench.mjs`, routes mode:
1 cold + 10 warm requests per route, `pg_stat_statements` windows), same
bench world (fresh migrations + seed on stock-default PostgreSQL 16),
current tree at the pinned commit. Dev-profile vehicle — latencies are
not production evidence; **call/row counts are the durable output**.
Raw files: `bench-routes-all-modules.json`, `bench-routes-lean.json`,
`bench-soak.json`, `slow-query-baseline.txt`.

### All-modules profile — total SQL calls / rows per 11 requests

| Route                     | PERF-00 calls | RC4-14 calls | PERF-00 rows | RC4-14 rows | Verdict   |
| ------------------------- | ------------- | ------------ | ------------ | ----------- | --------- |
| public-home               | 397           | 397          | 243          | 243         | CONFIRMED |
| public-articles           | 881           | 881          | 661          | 661         | CONFIRMED |
| public-article            | 1,387         | 1,387        | 1,354        | 1,354       | CONFIRMED |
| public-events             | 243           | 243          | 177          | 177         | CONFIRMED |
| public-store              | 320           | 320          | 210          | 210         | CONFIRMED |
| admin-shell               | 34            | 34           | 34           | 34          | CONFIRMED |
| admin-api-schedule-health | 1,354         | 1,354        | 1,167        | 1,167       | CONFIRMED |
| rest-content-read         | 441           | 441          | 463          | 463         | CONFIRMED |
| rest-social-queue-list    | 56            | 56           | 45           | 45          | CONFIRMED |

**Every route, both counts, identical to RC4-14.** The UX program
(UX-00→UX-13) changed no route's SQL profile.

### Lean profile — total SQL calls / rows per 11 requests

| Route                     | PERF-00 calls | RC4-14 calls | PERF-00 rows | RC4-14 rows | Verdict   |
| ------------------------- | ------------- | ------------ | ------------ | ----------- | --------- |
| public-home               | 397           | 397          | 243          | 243         | CONFIRMED |
| public-articles           | 705           | 705          | 573          | 573         | CONFIRMED |
| public-article            | 1,343         | 1,343        | 1,332        | 1,332       | CONFIRMED |
| public-events             | 221           | 221          | 166          | 166         | CONFIRMED |
| public-store              | 221           | 221          | 166          | 166         | CONFIRMED |
| admin-shell               | 1             | 1            | 1            | 1           | CONFIRMED |
| admin-api-schedule-health | 265           | 265          | 254          | 254         | CONFIRMED |
| rest-content-read         | 441           | 441          | 463          | 463         | CONFIRMED |
| rest-social-queue-list    | 23            | 23           | 23           | 23          | CONFIRMED |

**Every Lean figure identical to RC4-14 as well.**

### Slow-query baseline — one correction

Five rounds of the full route mix (45 requests; raw dump:
`slow-query-baseline.txt`). Ranked by total time, the window is again
dominated by call volume, not slow plans — with one change vs RC4-14's
"highest mean 0.49 ms" ceiling:

- Top shape by total time AND by mean: a **revision-document select**
  (content revisions: `article_id`, `parent_revision_id`, `document`,
  `document_hash`, …) — 25 calls, mean **2.233 ms**, total 55.8 ms.
- Next-highest mean: 0.748 ms (a content select, 10 calls). Every other
  shape with ≥5 calls is ≤ 0.31 ms.
- Window totals: 2,323 calls / 2,009 rows.

Recorded as a **corrected data point, not a proven regression**: the
measurement conditions differed (sibling-lane load on a throttled shared
box inflates server-side exec times at millisecond scale), and the UX-07
publishing changes landed between the two measurements. The durable
comparison — call/row counts — is unchanged. Flagged as an investigation
input for the article-path lane (PERF-04/PERF-05): if the revision
document fetch is new per-request work on the article route, it belongs
to the same loader-multiplicity pattern as §4's article note.

### Soak (dev profile, 120 s, 4 workers, all-modules)

|                                 | PERF-00        | RC4-14         |
| ------------------------------- | -------------- | -------------- |
| Requests completed              | 107            | 137            |
| Errors                          | **0**          | **0**          |
| SQL calls / rows                | 5,446 / 4,635  | 7,288 / 6,226  |
| Calls per request (mix average) | 50.9           | 53.2           |
| Dev-server RSS                  | 1,109–1,515 MB | 1,240–1,428 MB |

Zero errors on both; throughput differs with box contention (sibling
lane active during PERF-00's soak). Dev RSS is reported for continuity
only — it is not the memory envelope (see the #88 leg in RESULT.md).

## 4. Fan-out quantification (schedule-health)

Full analysis: **`FANOUT-ANALYSIS.md`** in this directory (call-path
trace, per-shape attribution, scaling model, fix proposal,
characterization tests). This lane additionally re-measured the fan-out
live in a dedicated `pg_stat_statements` window (11 authenticated
schedule-health requests, all-modules; raw dump:
`fanout-schedule-health-window.txt`): **1,355 calls / 1,188 rows**,
matching the bench window (1,354 / 1,167; the +1/+21 delta is the
session-fixture's own queries at window edge).

Per-request shape budget (all-modules), two independent windows agree:

| Calls/req | Shape                                                                                        | Bundle                                                                     |
| --------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 19        | `member_site_roles` by member_id                                                             | G — grant resolution (`operator-grants.ts:327`)                            |
| 19        | `sites` find, lifecycle-ordered list                                                         | G or H (identical 140-char prefixes; one sites find per bundle repetition) |
| 19        | `sites` find with relationship population                                                    | G or H                                                                     |
| 19        | `site_settings` global select                                                                | H — host/site resolution (`site-scope.ts:15` → `site-settings.ts:84`)      |
| 19        | `count(*) FROM sites WHERE lifecycle = $1`                                                   | H — totalDocs count of the sites find (`site-scope.ts:35`)                 |
| 5         | `member_site_roles` by site_id IN (…)                                                        | `operatorMemberScopeAccess` extra find (`operator-grants.ts:70`)           |
| 4         | `count(*) FROM sites WHERE id NOT IN ($1)`                                                   | `operatorAllSitesAccess` (`operator-grants.ts:108-110`)                    |
| ~19       | ~14 further shapes at 1–3/req (users lookup, admin_sessions, jobs distinct, queue tables, …) | auth/session + the jobs find itself                                        |

**The multiplier is 19, and it is per-evaluation, not per-item.** The
handler (`api/admin/schedule-health/route.ts:20,29-37`) is thin — one
`payload.auth()` + one access-filtered find + in-memory mapping. The
fan-out lives in Payload's auth permissions pass, which evaluates access
for every registered collection/global, in two bundles:

- **Bundle G (grant resolution):** `resolveOperatorGrantContextUncached`
  (`src/modules/operations/operator-grants.ts:327` + `:357`) — 2 queries
  per resolution. RC2-H-07's dedupe is in-flight only (WeakMap,
  evict-on-settle, `:199-225`); staggered/sequential evaluations resolve
  fresh, and `src/modules/audience/form-access.ts:19,53` bypass it
  entirely by calling without `req`.
- **Bundle H (host/site resolution):** `publicSiteForHost`
  (`src/modules/public/site-scope.ts:15,35`) — settings `findGlobal` +
  a sites find (select + totalDocs count) = 3 queries per execution; its
  React `cache()` does not apply in the route-handler/auth context
  (`site-settings.ts:289`). Reached via `formAccess` (13 operation slots
  across Audience collections) + `timelineAccess` (6 slots) = **19 — an
  exact match for the multiplier** (strong code-derived hypothesis;
  confirming the per-family split needs the statement-log probe listed
  in FANOUT-ANALYSIS.md §5).

**Scaling:** calls/req ≈ C₀ + 2·E + 3·H + M, where E and H count
access evaluations and therefore scale with **enabled modules** (Lean:
H vanishes entirely, E drops to ~6, total 24.1/req). It does **not**
scale with scheduled-publish jobs — the seed world has **0 jobs** and
the route still costs 123.1/req; read access is a Where constraint, not
a per-item check. Rows scale with site count; calls do not.

**Fix proposal (NOT implemented in this lane — proposal only):**
(1) thread `req` through the two form-access grant calls
(`form-access.ts:19,53`); (2) give `publicSiteForHost` the same
in-flight, evict-on-settle WeakMap dedupe as H-07, keyed by
(request, host). Estimated −51 to −54 calls/req on this route. Both
parts respect the RC2-H-07 invariant (in-flight dedupe under the same
request/site/actor context is allowed; caching authorization decisions
across mutations or requests is not — pinned by
`tests/unit/related-site-access.test.ts`). **Owning lane: PERF-05**
(payload lifecycle/auth) primary; PERF-04 takes only the count-free
sites-lookup micro-item. Seven characterization tests precede the fix
(FANOUT-ANALYSIS.md §5) — first among them the bundle-split probe.

**Article route (brief):** 126.1 calls/req, no auth involved — the same
rows re-fetched by independent loaders across render phases (layout,
`generateMetadata` + page, `loadPublishedArticleByPath` /
`buildArticlePresentation` depth-2 bundle loads, repeated
`resolveDiscoveryDocument`, `loadPublicHierarchy`). Fix direction:
request-scoped loader memoization (the React `cache()` pattern already
used for site settings), keyed by (siteId, path); the H-07 constraint
is not engaged (public, non-authorization reads). Full call-site table
in FANOUT-ANALYSIS.md §6.
