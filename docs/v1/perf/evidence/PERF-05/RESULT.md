# PERF-05 — Result

Lane: V1-PERF-05 (Payload lifecycle, access control and initialization —
the request fan-out fix). Base candidate:
`3c95155cdee09e5aa2e6b483c070c4a20d950ca0` (GitHub main at lane start:
ac31fa0 + the dots' PR #232; includes PERF-04's count-free sites fix via
PR #231). One local commit on `v1-perf-05-fanout`, not pushed; merges are
the owner's. Budgets remain PROVISIONAL — nothing in this lane ratifies
them.

Status: **PASS** — the fan-out fix is implemented exactly as PERF-00 §5
proposed, proven behavior-preserving by characterization tests written
before the fix, and its effect is **measured**, not estimated:
all-modules schedule-health drops from **104.1 to 42.3 SQL calls/request
(−61.8/req, −59%)** on the PERF-00 bench, with every other route's call
and row counts unchanged. The full coordinator gauntlet is green on the
final tree except the production build, which is **NOT RUN** (local OOM
kill, below — CI arbitrates).

## Headline measurement (PERF-00 bench method, A/B on this tree)

BEFORE = base tree (fix files stashed); AFTER = this lane's tree. Same
bench world (fresh migrations + seed: 1 site / 1 article / 1 staff /
1 member / 1 media asset), `next dev` vehicle, 1 cold + 10 warm requests
per route, `pg_stat_statements` windows on a disposable cluster. Full
tables, shape analysis and environment manifest: `BENCH.md` in this
directory; raw JSONs alongside it.

| Route / profile           | Before /req | After /req | Δ /req    |
| ------------------------- | ----------- | ---------- | --------- |
| schedule-health, all-mod. | 104.1       | 42.3       | **−61.8** |
| schedule-health, Lean     | 24.1        | 24.1       | 0         |
| All other routes (both)   | —           | —          | 0         |

- BEFORE (104.1) confirms PERF-04's modeled expectation (~104) and
  matches the PERF-04 measurements lane's independent re-measurement of
  the same code (104.4/req) within 3 calls per 11-request window.
  Against PERF-00's published baseline (123.1/req at `19a799f`), the
  combined PERF-04 + PERF-05 effect is **123.1 → 42.3 calls/req
  (−66%)**; rows fell by the same 680/11req (every removed call returned
  exactly 1 row).
- Shape story (all-modules, per 11 req): the four 209-call (19.0/req)
  shapes collapse — the site-settings `findGlobal` shape leaves the
  top-6 entirely (≤22), the two `sites` select shapes merge to one at
  67 (~6.1/req), and Bundle G's member-roles shape also falls 209 → 67
  because the form-access `req`-threading lets grant resolutions share
  in flight too. The measured saving (−61.8/req) therefore exceeds the
  revised Bundle-H-only estimate (−36) in CALL-SITES.md. The residual
  ~6.1/req is the honest signature of in-flight-only dedupe:
  evaluations staggered after earlier ones settle still resolve fresh,
  by design (RC2-H-07 invariant — no whole-request memo, no
  cross-request cache was introduced).
- Lean does not move, and that is expected, not a miss: the Audience,
  Events and Commerce collections this fix threads are not registered in
  the Lean profile, so there are no Bundle H evaluations in its auth
  pass (PERF-00 §4: "Lean: H vanishes entirely"); Lean's residual
  fan-out is Bundle G's own resolution, which already threaded `req`.
- One noise item: admin-shell all-modules 23 → 45 calls (+22 on a tiny
  base; PERF-00's own baseline for this route was 34 with a recorded
  +21 window-edge fixture delta). Both runs were all-200; the fix
  touches no admin-shell code path. Recorded, not hidden.

## What was built

PERF-00 §5's two-part fix, no deviations (re-verification of every
PERF-00 call site against current main: `CALL-SITES.md` — 0 sites gone,
19 access slots recounted exactly: 13 formAccess + 6 timelineAccess):

1. **`publicSiteForHost` in-flight dedupe** (`src/modules/public/
site-scope.ts`): the resolver body became
   `resolvePublicSiteForHostUncached`; `publicSiteForHost` remains the
   React `cache()` render-path export with identical behavior; new
   `publicSiteForHostInRequest(payload, host, req?)` shares one
   in-flight promise per (request object, host) in a WeakMap and
   **evicts on settle** — the exact shape of the RC2-H-07 grant dedupe
   in `operator-grants.ts`. Without a request object it delegates to
   the `cache()` export, unchanged.
2. **`req` threading**: `form-access.ts` (both `resolveOperatorGrant
Context` calls — `formAccess` :19 and the `guardFormWrite` hook :53 —
   plus both site resolutions), `timeline.ts` (`timelineAccess` and
   `guardTimelineWrite`), and `Commerce.ts` `publishedProductRead` now
   pass their Payload request object, making those evaluations eligible
   to share in-flight resolutions instead of being structurally
   uncacheable.

Two corrections to PERF-00's record, both from re-verification:
Bundle H costs **2 queries per evaluation** on current main, not 3
(PERF-04 removed the count query after PERF-00 was written); and the
second req-less grant call is in the `guardFormWrite` beforeChange
hook, not in `formAccess` itself. One more caller checked and correctly
left alone: `cart-access.ts:34` is route-handler code holding a
NextRequest, not part of the `payload.auth()` permissions pass.

## Characterization proof (behavior unchanged)

Written and run against the **unchanged** code first:

- `tests/unit/perf05-public-site-parity.test.ts` — 4/4 PASS pre-fix,
  4/4 PASS post-fix, file unchanged (returned-site parity across the
  resolution branches).
- `tests/unit/perf05-form-access-freshness.test.ts` — 2/2 PASS pre- and
  post-fix: a grant revoked between two sequential formAccess
  evaluations in one request is honored by the second (guards the
  `req`-threading half of the fix).
- `tests/unit/perf05-public-site-dedupe.test.ts` — 7/7 FAIL pre-fix as
  designed (the dedupe export did not exist), 7/7 PASS post-fix:
  concurrent same-(req, host) calls share one resolution; sequential
  calls resolve fresh; a mid-request mutation is honored; different
  req or different host never share.
- Post-fix targeted set, 6 files / 33 tests, all PASS — the three
  above plus `operator-grant-cache` (5/5), `related-site-access` (8/8,
  the H-07 mid-request-mutation pin) and
  `perf04-public-site-for-host` (7/7).
- The full unit suite (below) carries the authorization-matrix and
  adversarial-cross-site unit suites; the targeted integration set
  (below) carries the tenant-authorization matrix against a real
  database. All green — the plan's access-matrix acceptance (cross-site,
  role change, revocation, anonymous/private) is exercised by these
  existing suites plus the new freshness test.

## Gauntlet (coordinator, final tree, in order)

| Leg                                      | Result                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| format:check (repo-wide, Prettier 3.6.2) | PASS — after formatting this lane's 5 evidence files; re-run clean                                                                                                             |
| Lint (`eslint . --max-warnings=0`)       | PASS — exit 0                                                                                                                                                                  |
| Typecheck                                | PASS — exit 0                                                                                                                                                                  |
| Unit suite (`vitest run tests/unit`)     | PASS — **437 files / 3,659 tests**, all passed                                                                                                                                 |
| Targeted integration (5 files, real DB)  | PASS — **77 passed / 2 skipped**: perf04 statement-count proof, tenant-authorization-matrix, hard01-tenant-boundaries, rc401-tenant-isolation, community-cross-site-boundaries |
| Production build                         | **NOT RUN** — one solo attempt OOM-killed at "Creating an optimized production build …" (no code error; the documented rig ceiling). CI arbitrates                             |
| Browser suite / full integration suite   | NOT RUN — not part of this lane's gate; targeted integration above is the access-path proof                                                                                    |
| Migration legs (fresh / upgrade)         | NOT RUN — this lane changes no schema, migration or registration; nothing for those legs to prove                                                                              |

No privileged-call surface changed: the fix adds no `overrideAccess`,
`payload.db` or env access (the new code calls the existing resolver
and Payload access contexts only), so
`docs/rc4/privileged-call-baseline.json` is untouched.

## Residuals, stated plainly

- The remaining ~42.3 calls/req on schedule-health are the fixed floor
  (auth strategy/session/user lookups, the jobs find) plus the
  staggered-evaluation residue (~6.1/req per bundle) that in-flight-only
  dedupe deliberately leaves behind. Removing it would require a
  whole-request memo, which RC2-H-07's pinned semantics forbid, or a
  change inside Payload's evaluation order, which is not this
  codebase's layer. This lane does not propose either.
- The public-article route's render-phase repetition (126.1/req at
  PERF-00, unchanged by this lane: 124.1 measured here in both states)
  is a different mechanism — independent public loaders re-fetching the
  same rows across layout/metadata/page phases, no authorization
  involved. PERF-00 assigned it to the public-render lane (PERF-06
  territory), and this lane did not pull it forward.

## Files in this lane

- `src/modules/public/site-scope.ts`, `src/modules/audience/
form-access.ts`, `src/modules/events/timeline.ts`,
  `src/collections/Commerce.ts` — the fix (4 files, +72/−16).
- `tests/unit/perf05-public-site-parity.test.ts`,
  `tests/unit/perf05-public-site-dedupe.test.ts`,
  `tests/unit/perf05-form-access-freshness.test.ts` — new tests.
- `docs/v1/perf/evidence/PERF-05/` — CALL-SITES.md, BENCH.md,
  RESULT.md, and the four bench JSONs (before/after × all-modules/Lean).
