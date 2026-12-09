# PERF-04 — Result

Lane: V1-PERF-04 (PostgreSQL queries and indexes). Base candidate:
`70f451f207359d9becb089e872152431efd1323e` (GitHub main, verified
unchanged at lane start; includes PR #225 and PR #226).

Status: **PARTIAL PASS** — the lane's assigned implementation (the
PERF-00 fan-out micro-item) is complete and proven, and the full
coordinator gauntlet is green on the final tree (table below). Three
measurement workstreams were **NOT RUN**: Worker A (bench re-measurement,
revision-select EXPLAIN, pool inventory) stopped on the runtime
execution-risk guard before executing any of them, and the coordinator
did not route around the stop. They remain open for a re-dispatch with
the owner's approval naming those steps. One local commit on
`v1-perf-04-pg-queries`, not pushed; merges are the owner's. Budgets
remain PROVISIONAL — nothing in this lane ratifies them.

## What was built

**Count-free conversion of the three `sites` finds in
`publicSiteForHost`** (`src/modules/public/site-scope.ts`, +13 lines —
flags plus explanatory comments; no other logic touched):

| Find                                     | Before                                  | After                          | Docs read by callers        |
| ---------------------------------------- | --------------------------------------- | ------------------------------ | --------------------------- |
| Fallback find (lifecycle=active)         | `limit: 2` + count query                | `limit: 2, pagination: false`  | `docs[0]`, `docs.length`    |
| E2E find (slug=analytics-e2e, LOCAL_E2E) | `limit: 1` + count query                | `limit: 1, pagination: false`  | `docs[0]`                   |
| Primary-site find (lifecycle=active)     | no limit (default cap 10) + count query | `limit: 10, pagination: false` | `docs.find(...)`, `docs[0]` |

Each of these finds previously emitted the totalDocs count shape
`select count(*) from "sites" where "sites"."lifecycle" = $1` —
measured by PERF-00 at **19.0 calls/req** in the all-modules
schedule-health window (fan-out shape #4) — whose result is never read:
a repo-wide grep confirms the three results are only ever consumed via
`docs` / `docs[0]` / `docs.length` / `docs.find(...)`; `totalDocs` is
never read. `catalogSiteForHost`
(`src/modules/commerce/site-scope.ts`) merely delegates to
`publicSiteForHost` and has no finds of its own — nothing else to
convert.

**Mechanism, verified in the installed Payload 3.90.2 source** (not
assumed): `payload/dist/collections/operations/find.js` forwards the
caller's `pagination` to `db.find`, with
`sanitizedLimit = limit ?? (usePagination ? 10 : 0)`;
`@payloadcms/drizzle/dist/find/findMany.js` applies
`.offset().limit(limit)` to the select regardless of pagination and
issues the count only `if (pagination !== false …)` (via
`adapter.countDistinct`, which with no joins emits exactly the measured
`count(*)` shape — `@payloadcms/drizzle/dist/postgres/countDistinct.js`);
with `pagination: false`, `totalDocs` is set to `rawDocs.length` (never
read at these call sites). The `sites` collection has no
drafts/versions, so the queryDrafts path never applies. Two traps were
checked and avoided: `limit: 0` forces an unlimited find in this
version (rejected), and `pagination: false` alone on the third find
would have lifted Payload's paginated default cap of 10 docs — pinning
`limit: 10` preserves the exact docs returned when more than 10 active
sites exist.

**Characterization tests first.** New
`tests/unit/perf04-public-site-for-host.test.ts` pins the current
observable behavior of `publicSiteForHost` across seven branches:
(a) single canonical-origin match returns that id with **no** sites
find issued; (b) multiple origin matches return `''`; (c) single active
site + localhost returns its id; (d) single active site + canonical
host returns its id; (e) multiple active sites + unknown non-local host
returns `''`; (f) primary-site fallback picks the active site lacking a
`canonicalOriginsBySite` entry; (g) `LOCAL_E2E_TEST_MODE` + localhost
returns the `analytics-e2e` site. **7/7 PASS against the unchanged
code**, and **7/7 PASS after the conversion** with the test file
unchanged. (React `cache()` was handled by constructing a fresh fake
payload per case — the cache keys on the payload argument identity.)

## Before / after proof (real database)

New `tests/integration/perf04-sites-count-free.integration.test.ts` —
the RC2-H-07 in-process statement-counting probe (wraps the pg Pool's
`connect`, counts SQL text during one fallback-reaching
`publicSiteForHost` execution). `pg_stat_statements` was verified NOT
available on this cluster (not in `shared_preload_libraries`), so it
was not used.

- **BEFORE** (pre-conversion code, `git stash` A/B by Worker B):
  totalStatements=5, **sites count statements=2** (fallback +
  primary-site finds), test fails `expected 2 to be +0` as designed;
  resolved site id recorded.
- **AFTER** (final tree): totalStatements=3, **sites count
  statements=0**, same resolved site id, test PASS.
- **Coordinator re-confirmation on the final tree** (canonical
  migrated + seeded acceptance DB): totalStatements=3, sites count
  statements=0, resolved = the probe's own fixture site — PASS.

Expected route-level effect, from PERF-00's model (not re-measured —
see NOT RUN below): the conversion removes exactly the shape-#4 count
term, **−19.0 calls/req** on the all-modules schedule-health route
(123.1 → ~104 calls/req), and one count per `publicSiteForHost`
execution on every other path that reaches these finds. The Bundle G/H
dedupe work that removes the remaining fan-out stays with PERF-05 and
was not pulled forward.

### Integration interference note (baseline-proven, not a regression)

In the coordinator's first bundled integration run (8 files sharing the
acceptance DB), the proof test failed its `resolved === probeSiteId`
assertion: it resolved `renegadeparty`, a fixture site created earlier
by another suite in the same DB (the shared DB also held `hard01-*` and
`rc2-a04-*` fixture sites). With several active sites lacking canonical
origin entries, the primary-site fallback deterministically picks the
earliest such site — fixture state, not conversion behavior. Proof:
with the conversion stashed (pre-conversion code) in the **identical**
DB state, resolution returned the same `renegadeparty` id. On the reset
canonical DB the test passes standalone (above), and the remaining 7
files pass on the same reset DB. This is the same shared-fixture
interference family as the known rc322/rc415 cross-suite phenomenon.

## NOT RUN — blocked workstreams (Worker A)

Worker A stopped at the runtime execution-risk guard on a read tool
result before executing anything; per the standing rule the coordinator
preserved state and did not re-dispatch or route around it. Blocked,
with no results claimed:

1. **Bench re-measurement on `70f451f`** (all-modules + Lean, via
   `tests/rc4-14/bench.mjs` routes mode) and the delta vs PERF-00's
   `19a799f` numbers — NOT RUN. The −19/req effect above is therefore
   model-derived from PERF-00's measurements, not re-measured.
2. **Revision-document select EXPLAIN** — the shape PERF-00 flagged
   (25 calls, mean 2.233 ms, total 55.8 ms in its 45-request window;
   select of `id, article_id, parent_revision_id,
restored_from_revision_id, sequence, document, document_hash,
integrity_hash, …` from the article revisions table) was NOT
   EXPLAINed on this base. **No index migration is proposed**: without
   a measured plan there is no justification, per the lane's
   acceptance rule (indexes only for measured patterns).
3. **pg_stat_statements top-query capture** — NOT RUN (and the
   extension is not loaded on this cluster; see above).
4. **Connection pool inventory / verdict** — NOT RUN. No pool change
   is proposed; nothing about pool behavior was measured in this lane.

Re-dispatch requires the owner's explicit plain-words approval naming
the bench / DB measurement steps.

## Findings filed

- **F-1 (→ PERF-05, already owned there):** unchanged — the Bundle G/H
  in-flight dedupe remains the large fan-out term (~2·E + 3·H in
  PERF-00's model). This lane removed only the count term.
- **F-2 (test isolation, → PERF-14 regression infrastructure):** the
  proof test's resolution assertion depends on the acceptance DB
  holding no earlier active fixture site without a canonical origin
  entry. It passes on a canonical DB and fails in a polluted shared DB
  for fixture reasons (baseline-proven above). A future hardening
  could scope the probe to a host matched by a dedicated settings
  fixture instead of relying on fallback ordering.

## Gauntlet (coordinator, solo, serial, final tree)

Environment: VM replaced before the lane; PostgreSQL 16.16 started by
the coordinator, `max_locks_per_transaction=64` verified via SHOW
(stock, never raised), env role/DBs from `18b-mig.env`. Sibling-lane
progress logs checked before every heavy leg; no concurrent suites.

| Leg                                                                                          | Result                                                                                                                            |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations (`test:migrations:fresh`)                                                   | PASS                                                                                                                              |
| Seed (`db:seed`, `ALLOW_FIXTURE_SEED=true`)                                                  | PASS                                                                                                                              |
| Upgrade migrations (`test:migrations:upgrade`, dedicated `rc118b_fix_upgrade_acceptance` DB) | PASS — rc4-01 state → current, zero data loss                                                                                     |
| format:check (repo-wide, pinned Prettier)                                                    | PASS                                                                                                                              |
| lint (`eslint . --max-warnings=0`)                                                           | PASS                                                                                                                              |
| typecheck                                                                                    | PASS                                                                                                                              |
| unit (`vitest run tests/unit`)                                                               | PASS — 427 files / 3,583 tests (includes the 7 new characterization tests)                                                        |
| integration (lane surfaces, 8 files)                                                         | PASS on canonical DB — 49 passed / 2 skipped (proof test standalone + 7 surface files; bundled-run interference documented above) |
| Production build / smoke / browser                                                           | NOT RUN locally (VM ~6 GB) — CI arbitrates after the owner's merge                                                                |

Worker B additionally ran targeted unit batches during implementation
(51 tests / 10 files and 73 tests / 7 files across site-settings,
host-theme, commerce access, schedule-health, discovery, tenant and
authorization suites) — all PASS; the coordinator's full unit run
above supersedes them.
