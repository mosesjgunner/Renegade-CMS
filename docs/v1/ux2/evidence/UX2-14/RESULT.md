# UX2-14 — Continuity, error recovery and perceived performance: RESULT

**Lane:** V1-UX-02 / UX2-14. **Pinned candidate (base):**
`195c715300c355e3acf16aae0c544cc0e84cdb25` — GitHub main fetched fresh
2026-12-13 (~01:27 CT), merge of PR #314. **Branch:**
`v1-ux2-14-continuity-drills`. One local commit, parked — no push, no PR.
**No product code changed.** The only files added are this evidence
directory and the timing record in it. `CreatorWorkspace.tsx` was never
edited (hard exclusion honoured; see §3).

**Overall verdict: PASS for the drilled continuity contract at the
server/API level on this candidate; PARTIAL overall** — the browser
back-button leg, mobile-throttling leg and the CreatorWorkspace-surface
multi-tab/expired-auth legs are NOT RUN / HELD as recorded in §5, and the
PERF budget verdict remains PERF-15's on a production build (§4). UX-15's
owner-reported "done" is **not** converted into exact-candidate acceptance
by this lane (§1); what this lane settles is the drill-shaped half of its
deciding evidence.

---

## 1. UX-15 evidence verification (verify-first)

Filed record under test: `docs/v1/UX-DEPENDENCY-CORRECTION.md` (Dec 9) —
"UX-15: Done per owner; exact-candidate receipt not verified here", with
deciding evidence = time-to-useful-action alongside PERF on an identified
candidate; mobile throttling, offline/reconnect, reload, multiple tabs
and resource pressure; verify saved work and authoritative status
survive. UX2-00 RESULT §4 carries the same state.

| #   | Claim (as filed)                                                                                       | In-tree check on this candidate                                                                                                                                                                                     | Verdict                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | UX-15 implementation is done (owner report, Dec 9)                                                     | No `docs/v1/ux/evidence/UX-15/` directory exists (evidence dirs run UX-00…14 + UX-FIX-01, no UX-15/16/17). The claim rests on the owner report alone; no lane RESULT states it                                      | **UNVERIFIED as evidence** — owner report stands, receipt absent                                                                                         |
| U2  | Exact-candidate evidence exists                                                                        | None for any pinned candidate before this lane. This lane produces the first pinned-candidate UX-15 drill evidence (candidate `195c7153…`)                                                                          | **WAS ABSENT — now partially produced here** (§2, §4)                                                                                                    |
| U3  | Time-to-useful-action measured alongside PERF                                                          | PERF program evidence exists (PERF-00…14) but no PERF RESULT measures a UX journey's time-to-first-useful-action, and PERF budgets were only ratified Dec 10 (`perf-budgets-ratification-2026-12-10.md`)            | **CONTRADICTED as filed** — PERF receipts are route/envelope measures, not UX-15 journey measures. This lane's §4 is the first attempt, dev-vehicle only |
| U4  | Saved work and authoritative status survive reload                                                     | Settled by drill D1 on this candidate: setup-draft checkpoint resume + podcast session save/reload deep-equality, both PASS                                                                                         | **SETTLED HERE — PASS** (server/API level)                                                                                                               |
| U5  | Offline / reconnect exercised                                                                          | Settled by drill D2: community offline authoring sync (conflict + clean paths) PASS                                                                                                                                 | **SETTLED HERE — PASS**                                                                                                                                  |
| U6  | Multiple tabs exercised                                                                                | Settled for the setup-draft surface (D3 PASS). For the CreatorWorkspace editor the multi-tab leg is inseparable from the UX2F-004 P0 surface repair owned by UX2-03                                                 | **PARTIAL** — one surface settled, editor surface **HELD to UX2-03**                                                                                     |
| U7  | Mobile throttling exercised                                                                            | No throttling run exists in-tree; this lane's vehicle (§4) has no throttling mode and the standalone browser vehicle needs a production build (NOT RUN, §5)                                                         | **NOT RUN** — carried to UX2-15/16 with the browser legs                                                                                                 |
| U8  | Resource pressure exercised                                                                            | PERF-14's queue soak (120 healthy + 12 poison jobs, invariants held, 3 runs) exists — on its own base `6474bf89…`, not this candidate; not re-run here                                                              | **PRIOR-CANDIDATE RECEIPT ONLY** — not exact-candidate evidence                                                                                          |
| U9  | UX-15's four V1-05 consumers' scoped proofs (V1-07 builder, V1-10 admin, V1-20 community, V1-22 email) | V1-20's reconnect/durable-history leg is settled by D2. V1-10's recovery leg is partially covered by D1/D5. V1-07 (builder reload/reconnect) and V1-22 (email draft reload/reconnect) were not drilled in this lane | **PARTIAL** — V1-20 settled; V1-10 partial; V1-07/V1-22 **NOT RUN here** (filed state only)                                                              |
| U10 | The UX ledger agrees UX-15 is done                                                                     | `docs/v1/ux/UX-LEDGER.md` area 88 ("Performance optimization", lane UX-15) reads **IN PROGRESS / STATIC-ONLY** — the ledger was never updated to done                                                               | **CONTRADICTED** — ledger and owner report disagree; the ledger is the stale half, recorded not rewritten                                                |

Net: UX-15 remains **owner-reported implemented, exact-candidate
acceptance PARTIAL after this lane** — drills D1/D2/D3 (one surface),
D5/D6 settle the continuity claims that automation can settle; throttling
(U7), editor-surface tabs (U6 remainder) and any human leg belong to
UX2-15 / UX2-03 and are not manufactured here.

## 2. The deciding drills — fresh on this candidate

Vehicle per drill: integration suites through real route handlers against
dedicated fresh-migrated PostgreSQL databases (196/196 migrations each;
an unmigrated DB is a setup error, not a product result). All suites ran
solo (rig checked clear of sibling vitest/playwright/next processes
before each heavy run). Full contract record per drill:
`failure-state-contract-matrix.md` in this directory.

| Drill                                 | Suite (dedicated DB)                                                                                                                                            | Count                  | Verdict      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------ |
| Reload/back mid-task (D1)             | `setup-draft` (`ux214_setup_release_acceptance`) + `podcast-studio-session` (`ux214_studio_session_release_acceptance`)                                         | 6/6 + 5/5              | PASS\*       |
| Disconnect/reconnect (D2)             | `rc415-composite-community-offline` (`ux214_offline_release_acceptance`)                                                                                        | 5/5                    | PASS         |
| Multi-tab conflict (D3)               | `setup-draft` stale-second-tab leg (same run as D1)                                                                                                             | (in 6/6)               | PASS / HELD† |
| Expired auth mid-edit (D4)            | `podcast-studio-session` 401 leg + `setup-draft` foreign-claim leg + `uxi13-wrong-site` unauthenticated leg                                                     | (in counts)            | PASS / HELD† |
| Wrong active site (D5)                | `uxi13-wrong-site` (`ux214_wrongsite_release_acceptance`)                                                                                                       | 7/7                    | PASS         |
| Stale plan/revision (D6)              | `setup-draft` checkpoint conflict + community-offline conflict journey + podcast OPML conflict guard                                                            | (in counts)            | PASS         |
| Provider timeout / lost response (D7) | `social-bounded-reconcile` (`ux214_social_release_acceptance`)                                                                                                  | 3/3                    | PASS         |
| Worker interruption (D8)              | `rc415-jobs-webhooks-faults` (`ux214_jobs_release_acceptance`) + `rc409-commerce-integrity` (`ux214_commerce_release_acceptance`)                               | 7/7 + 11/11            | PASS         |
| Cancellation (D9)                     | `hard07-job-actions` (`ux214_cancel_release_acceptance`)                                                                                                        | 5/5                    | PASS         |
| Partial results (D10)                 | `rc415-composite-creator` (`ux214_creator_release_acceptance`) + rc409 refund legs + `rc415-composite-migration-hosting` (`ux214_migration_release_acceptance`) | 5/5 + (in 11/11) + 2/2 | PASS         |

\* Browser back-button leg NOT RUN (§5); the PASS is the durable-state
half: after reload, saved work is read back exactly.
† HELD half: the same drill against `CreatorWorkspace.tsx`'s editor
surface — covered-by-UX2-03/held per the lane exclusion, not improvised
here.

Total drill evidence: **9 suites, 56 tests, all PASS, all fresh on
`195c7153…`.**

### V1-37 receipt reuse vs rerun (candidate-match check, explicit)

PRs #304/#305/#306 are ancestors of this candidate (verified
`merge-base --is-ancestor`). Diffing the V1-37 merge tip `eb8de797…`
against this candidate for the touched paths:

- **#304 (operations worker kill):** `src/modules/operations/**` and the
  rc415 jobs suite are **unchanged** since the merge — the receipt would
  have been reusable. It was re-run anyway (7/7 PASS), so the leg is
  fresh, not reused.
- **#306 (checkout worker interruption):** commerce `service.ts` /
  `tasks.ts` **changed** after the merge (PRs #311/#313/#314) — the old
  receipt is **not** candidate-equivalent. Re-run was required and done
  (11/11 PASS).
- **#305 (migration rollback resume):** `legacy-migration/store.ts`
  unchanged, but portability `workflow.ts`/`contracts.ts` changed
  (PR #312) — treated as not equivalent; re-run done (2/2 PASS, rollback
  resume leg inside the composite journey).

**No drill leg in this RESULT rests on a reused receipt.** The only
reused-receipt item in the whole lane is UX-15 U8 (PERF-14 soak,
prior candidate), labelled as such wherever cited.

## 3. Hard exclusion compliance

`src/modules/creator-studio/CreatorWorkspace.tsx` was not edited, and no
drill in this lane exercises its editor surface. Its multi-tab and
expired-auth legs (and the UX2F-004 P0 save-safety repair) remain with
UX2-03/UX2-05 exactly as UX2-00 §0/§8 assigned them. Nothing in this
RESULT should be read as evidence about that surface's unsaved-work
behaviour — the P0 stands open until its owning lane closes it.

## 4. Perceived performance (PERF harness, ratified budgets)

**Ratified budgets** (owner, Dec 10 2026,
`perf-budgets-ratification-2026-12-10.md`): public warm p95 ≤ 200 ms;
ordinary authenticated reads warm p95 ≤ 250 ms; initial compressed public
JS ≤ 150 KB/route; standalone artifact ≤ 300 MB; zero-tolerance rows
(leakage/OOM/type/lint/cycles/privileged/regressions = 0). Exact numeric
values lock at the frozen candidate; **PERF-15 renders the budget
verdict** — this lane measures and reports, claiming no budget PASS.

**Vehicle:** `next dev --webpack` on the PERF-00 bench world (fresh
196/196 + `db:seed` on `ux214_perf_release_acceptance`, lean profile),
route set identical to `tests/rc4-14/bench.mjs` routes mode, 1 cold +
10 warm hits. Dev-profile latencies are **not production evidence**
(PERF-00/RC4-14 doctrine); they are reported against PERF-00's own
dev-profile lean numbers as the comparable baseline. The bench's
pg_stat_statements window was **NOT RUN**: the extension is not in
`shared_preload_libraries` on this rig's PostgreSQL and enabling it
needs a server restart that would disrupt sibling lanes — SQL
call/row counts are therefore not re-measured here (PERF-00's counts
stand as the last measured baseline, on their candidate). Turbopack
dev was attempted first and failed on Google-font module resolution
(`@vercel/turbopack-next/internal/font/google/font`) — a vehicle fault,
not a product result; the webpack dev vehicle is the CE-04-style
fallback PERF-00's method also supports. Raw record:
`perf-timing-lean.json` in this directory.

| Route                     | Cold ms (UX2-14) | Warm p95 ms (UX2-14) | Warm p95 ms (PERF-00 lean, dev) | Status both runs         | Reading vs ratified budget                                                                                                         |
| ------------------------- | ---------------- | -------------------- | ------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| public-home               | 12,989           | 318                  | 391                             | 200                      | Dev p95 exceeds the 200 ms production budget, as PERF-00's dev figure also did — budget verdict is PERF-15's on a production build |
| public-articles           | 3,733            | 566                  | 671                             | 200                      | Same                                                                                                                               |
| public-article            | 5,456            | 3,192                | 2,712                           | 200                      | Same; slowest public route in both runs                                                                                            |
| public-events             | 1,152            | 246                  | 605                             | 404 (module off in lean) | Route correctly absent in lean in both runs — feedback is an immediate 404, not a hang                                             |
| public-store              | 1,060            | 228                  | 261                             | 404 (module off in lean) | Same                                                                                                                               |
| admin-shell               | 47,384           | 1,936                | 858                             | 200                      | Dev-compile dominated; no production reading available                                                                             |
| admin-api-schedule-health | 1,103            | 83                   | 82                              | 200                      | Authenticated read: dev p95 inside the 250 ms budget shape and identical to PERF-00's dev figure                                   |
| rest-content-read         | 1,097            | 275                  | 194                             | 200                      | Dev figure near/above the 250 ms line in both runs; production verdict owed                                                        |
| rest-social-queue-list    | 1,097            | 37                   | 73                              | 404 (module off in lean) | Same                                                                                                                               |

Time-to-first-useful-action, in the only form this vehicle supports:
the first warm response on every enabled route arrives with its full
payload (no loading-shell-then-fetch pattern is exercised by these
server-rendered/API routes), and response feedback during long jobs is
the durable job-row state drilled in D8/D9 — the UI's status source is
the same record the suites assert. **Mobile throttling: NOT RUN** (the
bench harness has no throttling mode; the throttled browser vehicle
needs the production build, §5). **Resource pressure on this candidate:
NOT RUN** (PERF-14 soak is a prior-candidate receipt, U8).

## 5. NOT RUN (with reasons)

- **Production build** — NOT RUN (standing rig limit: build OOM on this
  VM; CI arbitrates). This also gates: the standalone browser vehicle,
  the browser back-button leg of D1, mobile throttling (U7), the
  initial-JS ≤ 150 KB and artifact ≤ 300 MB budget legs, and any
  production latency verdict. All are PERF-15 / CI / UX2-16 events on
  the frozen candidate, not silently skipped.
- **pg_stat_statements bench window** — NOT RUN (extension not
  preloaded; restart would disrupt sibling lanes; §4).
- **CreatorWorkspace multi-tab / expired-auth drills** — HELD to
  UX2-03 (hard exclusion; §3).
- **V1-07 / V1-22 scoped UX-15 legs** — NOT RUN in this lane (U9);
  their filed state is unchanged by this RESULT.
- **PERF-14 soak re-run on this candidate** — NOT RUN; prior-candidate
  receipt cited as such (U8), never as this candidate's evidence.
- **Lint** — not part of this lane's assigned verification set;
  format:check + typecheck + unit + drill suites were run (below).

## 6. V1-05 independent create/publish proof — filed state only

Per the Dec 9 correction and UX2-00 §4: **BLOCKED / NOT RUN**, unchanged
by this lane. It is a human gate (independent human operator creates and
publishes a page on a pinned staging candidate and finds its public
URL); automation cannot satisfy it and none was attempted. Its home is
UX2-15. V1-39 remains HOLD on the required proof set, exactly as filed.
Nothing in §2's drill PASSes touches this gate: the drills prove the
machinery recovers; they do not prove a novice can drive it.

## 7. Verification (final tree, all serial, rig checked clear first)

- `npm ci` — PASS (877 packages).
- Drill/integration suites — **9 suites, 56 tests, all PASS**, each on a
  dedicated fresh-migrated DB (196/196 migrations per DB; DB list in §2).
- `npm run format:check` (repo-wide, exactly as CI) — PASS.
- `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck` — PASS
  (0 errors).
- `npx vitest run tests/unit` (canonical scope) — **PASS: 524 files /
  4,676 tests, 0 failed.**
- Production build — NOT RUN (§5).

## 8. Findings

- **UX2F-014-1 (P2, evidence hygiene):** UX-LEDGER area 88 still reads
  IN PROGRESS/STATIC-ONLY for UX-15 while the Dec 9 correction records
  the owner report of done (U10). One of the two records should be
  amended by its owner; this lane records the contradiction, per
  verify-first, without rewriting either.
- No new product defect was found by the drills: every continuity
  invariant in the pack's acceptance (no silent unsaved state, no false
  failure on ambiguity, no double mutation, durable status) held on the
  surfaces drilled. The known P0 (UX2F-004, CreatorWorkspace) is
  untouched and still open with its owning lanes.
