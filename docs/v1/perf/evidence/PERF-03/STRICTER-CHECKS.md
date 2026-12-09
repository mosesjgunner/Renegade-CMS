# PERF-03 — Stricter-checks experiment (scoped, NO tsconfig edits)

Base: `70f451f`, clean tree. No files in the tree were modified for these runs; flags were passed on the
tsc CLI only. Raw outputs: `/tmp/perf03-tsc-control.txt`, `/tmp/perf03-tsc-nuia.txt`, `/tmp/perf03-tsc-eopt.txt`
(ephemeral VM paths, captured 2026-12-09).

## How the repo runs typecheck (mirroring note)

`package.json` `"typecheck": "node scripts/typecheck.mjs"`. That script runs two steps with
`RENEGADE_NEXT_DIST_DIR=.next-typecheck`: (1) `next typegen`, then (2) `tsc --noEmit` against the project
tsconfig. The experiment runs below invoke `tsc` directly (`npx tsc --noEmit -p tsconfig.json [--flag true]`),
which mirrors step (2) — the step whose behavior the flags change — but skips the `next typegen` step.
Neither `.next/` nor `.next-typecheck/` existed in this worktree, so the tsconfig's `.next*/types/**`
include globs matched nothing in **all three** runs equally; the comparison is internally consistent, and
the control run (below) proves the direct-tsc invocation is a faithful stand-in at this base (0 errors,
matching the repo typecheck's expected result). Contention rule honored: sibling progress logs
(HARD-04 / PERF-01 / PERF-04) were checked before each run; no sibling was mid-heavy-leg; the three runs
were executed strictly one at a time (~2–3 min each).

## Control — unmodified typecheck

Command: `npx tsc --noEmit -p tsconfig.json`
Result: **exit 0, 0 errors** (2m57s). No discrepancy — the base typechecks clean, as expected.

## Flag 1 — `noUncheckedIndexedAccess`

Command: `npx tsc --noEmit -p tsconfig.json --noUncheckedIndexedAccess true`
Result: **exit 2, 2,977 errors** (2m48s). Split: 1,017 in `src/`, 1,960 in `tests/` + `scripts/`-adjacent
project files (the tsconfig includes `tests/**`).

By error code:

| Code                                       |   Count | Meaning                                          |
| ------------------------------------------ | ------: | ------------------------------------------------ |
| TS18048                                    |   1,132 | 'x' is possibly 'undefined'                      |
| TS2532                                     |   1,027 | Object is possibly 'undefined'                   |
| TS2345                                     |     398 | Argument not assignable (undefined not accepted) |
| TS2322                                     |     352 | Type not assignable (undefined not accepted)     |
| TS2769                                     |      27 | No overload matches                              |
| TS2538                                     |      21 | undefined cannot be used as index type           |
| TS2339                                     |      11 | Property does not exist                          |
| TS7031 / TS7006 / TS2786 / TS2604 / TS2488 | 9 total | binding/implicit-any / JSX / iterator tail       |

Top affected files: src/scripts/operational-backup.ts 113; tests/rc04/acceptance.spec.ts 109;
src/modules/starters/service.ts 74; src/modules/creator-studio/media-edit-render.ts 42;
src/modules/public/page-builder.tsx 36; tests/unit/task-readiness.test.ts 37;
tests/integration/shared-contract-commerce-shop.integration.test.ts 36;
tests/browser/comm-02-three-members.spec.ts 35; src/modules/podcast-studio/render/render.ts 30;
src/modules/editorial/text-segments.ts 26.

Errors inside the generated `src/payload-types.ts` itself: **0** — the flag does not destabilize the
generated types file; the errors are all at authored call sites (indexing into arrays/records and passing
the possibly-undefined result onward).

**Verdict: incremental-plan-needed.** 2,977 errors is far beyond a trivial adoption, but the error mass is
mechanical and concentrated (two codes = 73% of the total; the top ~10 files hold a large share), and none
of it implicates generated types. A sane path is per-directory/per-module adoption behind a scoped tsconfig
or a burn-down by hotspot file — not a flag flip. Note the majority of errors are in tests, so a src-only
first phase would face ~1,017 errors.

## Flag 2 — `exactOptionalPropertyTypes`

Command: `npx tsc --noEmit -p tsconfig.json --exactOptionalPropertyTypes true`
Result: **exit 2, 924 errors** (2m01s). Split: 818 in `src/`, 106 outside `src/`.

By error code:

| Code   | Count | Meaning                                                                                                    |
| ------ | ----: | ---------------------------------------------------------------------------------------------------------- |
| TS2379 |   493 | Argument assignable only with exactOptionalPropertyTypes (explicit `undefined` passed to an optional prop) |
| TS2375 |   242 | Type assignable only with exactOptionalPropertyTypes                                                       |
| TS2322 |    67 | Type not assignable                                                                                        |
| TS2769 |    49 | No overload matches                                                                                        |
| TS2339 |    30 | Property does not exist                                                                                    |
| TS2412 |    23 | Computed property / dynamic assignment                                                                     |
| TS2345 |    19 | Argument not assignable                                                                                    |
| TS1360 |     1 | —                                                                                                          |

Top affected files: src/modules/public/schema.ts 19; src/modules/editorial/persistence.ts 16;
src/modules/public/discovery.ts 16; src/modules/editorial/cmos-persistence.ts 12;
src/modules/community/service.ts 11; src/modules/network/service.ts 11; src/modules/releases/gates.ts 10;
then a long tail of files with ≤9 (app routes, commerce/adapters.ts, commerce/cart.ts, …).

Errors inside the generated `src/payload-types.ts` itself: **0** — again, generated types are not the
problem; the friction is the codebase's pervasive idiom of explicitly passing `prop: maybeUndefined` into
Payload/DTO shapes whose optional properties don't declare `| undefined`.

**Verdict: incremental-plan-needed** (closer to adoptable than Flag 1). 924 errors, ~80% from just two
codes with one root idiom. The realistic adoption path is mechanical: add `| undefined` to the optional
properties of the shared DTO/contract types (or stop passing explicit undefined at call sites), module by
module. It does **not** destabilize generated types (Payload's generated optionals are consumed, not
assigned-into, at most sites — evidenced by 0 errors in payload-types.ts itself), but a one-shot flip
would still be a ~900-error change and should not be attempted as a drive-by.

## Summary

| Run                                 |                            Errors | Verdict                                         |
| ----------------------------------- | --------------------------------: | ----------------------------------------------- |
| Control (unmodified)                |                                 0 | — (base is clean)                               |
| `--noUncheckedIndexedAccess true`   | 2,977 (1,017 src / 1,960 non-src) | incremental-plan-needed                         |
| `--exactOptionalPropertyTypes true` |       924 (818 src / 106 non-src) | incremental-plan-needed (nearer-term candidate) |

Neither flag is adopt-now-trivially-clean; neither destabilizes generated types. If only one is pursued,
`exactOptionalPropertyTypes` is roughly 3× cheaper and its fixes concentrate in shared type declarations.
