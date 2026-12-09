# PERF-01 — Implementation result (Worker B)

Lane: V1-PERF-01 / PERF-01 — dead code and dependency elimination,
implementation phase. Analysis of record: `REMOVAL-LEDGER.md` in this
directory (Worker A). This file is Part 2 (implementation + gauntlet);
the dots' `RESULT.md` (PR #225) is untouched.

- Base: `70f451f207359d9becb089e872152431efd1323e` (GitHub main,
  fetched fresh by the coordinator; identical to the branch base — no
  reset). Branch `v1-perf-01-dead-code`, worktree
  `~/workspace/v1-perf-01-tree`.
- Environment: PostgreSQL 16.16, `max_locks_per_transaction = 64`
  (stock, verified via SHOW, never raised). DB/suite commands run via
  `python3 ~/workspace/with-env.py ~/workspace/18b-mig.env`.
- Owner go-ahead for working in this tree is on record with the
  coordinator; the runtime guard did not trip during this run.

## What was removed

Exactly the ledger's single REMOVE-CONFIRMED item:

1. **`server-only` 0.0.1** — removed from `package.json` (was line 86)
   via `npm uninstall server-only` (npm-only lockfile update; the
   lockfile was never hand-edited). Spot-check before removal
   reproduced the analysis exactly: tree-wide references were only the
   `package.json`/`package-lock.json` entries, two prose comments
   (`podcast-studio/capture/index.ts`, `upload-bridge.ts`), one
   test-name string (`tests/rc1-16c/journey.ts`), and the two Vitest
   factory mocks below.
2. **Dead mock tidy** — `tests/unit/network-foundation.test.ts:3` and
   `tests/unit/modules-and-federation-15e.test.ts:3` each contained
   exactly `vi.mock('server-only', () => ({}))` (verified before
   editing); both lines removed. In both files the `vi` import
   specifier was used _only_ by that mock line, so it was dropped from
   the vitest import in the same tidy — leaving it would have shipped
   an unused import. Nothing else in either file was touched.
3. **`.prettierignore`** — two entries added for the raw Knip reports
   (`knip-analysis-configured.json`, `knip-analysis-production.json`),
   following the repo's existing immutable-evidence exclusions (e.g.
   `docs/v1/ux/evidence/`). These files are byte-pinned by SHA-256 in
   the ledger (configured `b8558ac9…`, production `0bc9b52f…` —
   byte-identical to the dots' PR #225 production run); reformatting
   them would have falsified the ledger. Their hashes were re-verified
   unchanged after the format leg. `REMOVAL-LEDGER.md` itself was
   Prettier-formatted (no hash pins its bytes).

Nothing else was removed: all 19 overrides, both patches, and every
other direct dependency stand as KEEP per the ledger. Budget A6
(confirmed unused runtime dependencies) goes from **1 to 0** on this
change. Budgets remain PROVISIONAL — ratification is the owner's act.

## Dependency / lockfile delta

| Measure                             | PERF-00 baseline (at base) | After removal  |
| ----------------------------------- | -------------------------- | -------------- |
| Direct runtime dependencies         | 30                         | **29**         |
| Direct dev dependencies             | 16                         | 16             |
| Lockfile entries (incl. root)       | 1,016                      | **1,015**      |
| Lockfile entries (non-root)         | 1,015                      | 1,014          |
| Unique package names                | 957                        | **956**        |
| Multi-version names (ledger method) | 40                         | 40 (unchanged) |
| `npm ci` installed packages         | 883                        | 882            |

Lockfile diff in full: the root `server-only` dependency line and the
`node_modules/server-only` entry removed, plus one npm-generated
metadata correction — `fsevents` gained `"dev": true` (npm recomputed
its dev classification once the tree changed; version/resolved/
integrity unchanged). `server-only` is a leaf with no transitive
dependencies, so no dedupe or multi-version change follows, exactly as
the ledger predicted.

## Clean-install proof

`rm -rf node_modules && npm ci` from scratch on the final lockfile:
**exit 0**, 882 packages installed, `node_modules/server-only` absent.
(The same clean install was also run on the pre-removal baseline
lockfile during the generate-parity A/B below: exit 0, 883 packages.)

## Payload generate parity

`npm run generate:types` (Payload `generate:types`,
`RENEGADE_MODULES=all`) was run on both trees:

- Post-removal tree: `src/payload-types.ts` sha256
  `d0d740b21aeb30ade260659b55d7191e9516afe0816d16a1f901af2832b6a5f2`.
- Baseline tree (changes stashed, `server-only` restored via
  `npm ci`): generated file **byte-identical** (same sha256,
  `cmp` clean).

Parity is therefore proven: the removal changes generated types by
zero bytes. The regenerated file _does_ differ from the committed
`src/payload-types.ts` at base (999 insertions / 521 deletions —
collections and tasks present in config but missing from the committed
file, e.g. `extension-records`, `market-*`,
`renegade-id-trusted-issuers`); that is pre-existing staleness of the
committed file at `70f451f`, identical with and without the removal,
and is PERF-03's F-1 territory. Per the lane brief the regenerated
file was reverted — this deliverable carries no generated churn.

## Gauntlet (solo, serial, in order)

Sibling lanes (HARD-04, PERF-03, PERF-04) share this VM; their
progress logs and the process table were checked before every heavy
leg, and legs were held while a sibling's heavy leg ran (PERF-03's
`tsc`, PERF-04's gauntlet). All legs below ran on the final tree
unless noted.

| #   | Leg                | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Fresh migrations   | **PASS** — `test:migrations:fresh`, 192 migrations, "Fresh migration acceptance passed."                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | Seed               | **PASS** — `db:seed` with `ALLOW_FIXTURE_SEED=true`, exit 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 3   | Upgrade migrations | **PASS** — `test:migrations:upgrade` against the dedicated `rc118b_fix_upgrade_acceptance` DB (URL derived from the lane env; first attempt without the var failed fast on the script's own guard, before any DB work): "Upgrade rehearsal state passed: rc4-01 (20261126_120000_rc3_ce_monetization) -> current, zero data loss."                                                                                                                                                                                                                     |
| 4   | format:check       | **PASS** — repo-wide `prettier --check .` clean after formatting `REMOVAL-LEDGER.md` and adding the two raw-report `.prettierignore` entries above; all shipped files covered by the repo script.                                                                                                                                                                                                                                                                                                                                                      |
| 5   | Lint               | **PASS** — `eslint . --max-warnings=0`, exit 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 6   | Typecheck          | **PASS** — `node scripts/typecheck.mjs`, exit 0. The script's own `next-env.d.ts` output-path churn (`.next-typecheck` vs `.next/dev`) was reverted, per standing lane practice; it is tooling churn, not a code change.                                                                                                                                                                                                                                                                                                                               |
| 7   | Unit (full)        | **PASS** — 426 test files / **3,576 tests**, 0 failures. Includes both tidied files (`network-foundation`, `modules-and-federation-15e`).                                                                                                                                                                                                                                                                                                                                                                                                              |
| 8   | Integration smoke  | **PASS** — 4 files / 17 tests via `scripts/run-integration.mjs` under the env wrapper: `federation-inbox-retry`, `federation-inbox-site-binding`, `extensions-lifecycle`, `payload-postgres`. Set rationale: the tidied unit files cover network foundation and module/federation registration in-process; this set exercises the same surfaces against the real DB (federation inbox + module/extension lifecycle) plus a Payload/Postgres write-read smoke, since the removed package was Payload-adjacent (mocked in Payload-config-loading tests). |

Integration note (state, not code): the first bundled run of the set
failed `federation-inbox-site-binding` 11/12 with 401-vs-202 signature
rejections, and a solo re-run failed identically — while PERF-04's
gauntlet was concurrently using the same shared acceptance DB. After
resetting the DB to canonical migrate+seed state, the suite passed
12/12 solo; the bundled set then initially still failed when run
back-to-back on the solo run's leftover state. Decisive control: the
exact sequence canonical-reset → bundled set passed **17/17 at
baseline** (changes stashed, `server-only` present) and **17/17 on
the final tree**. The failures track shared-DB fixture state, not
this change — the same phenomenon PERF-04's coordinator recorded and
remedied the same way. No code defect is indicated.

## NOT RUN

- **Production build / production smoke: NOT RUN locally, by design.**
  CI arbitrates after the owner's merge.
- Full integration suite: not run (lane brief specifies an affected-
  surface smoke set); the known pre-existing rc322/rc415 cross-suite
  origin collision in full runs is unchanged by this work.

## Verdict

**PASS.** One confirmed-unused runtime dependency removed
(`server-only`), lockfile regenerated by npm only, clean install
proven from scratch, Payload type generation byte-identical to
baseline, full serial gauntlet green on the final tree. Budget A6
confirmed-unused runtime dependency count: **0** (PROVISIONAL budget;
ratification is the owner's act).
