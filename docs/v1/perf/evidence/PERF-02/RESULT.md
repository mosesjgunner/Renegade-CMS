# PERF-02 — Result

Lane: V1-PERF-02. Base candidate: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`.
Status: **PASS** — implementation complete (Workers A + B) and the full
coordinator gauntlet green on the final tree (table below). One local
commit on `v1-perf-02-boundaries`, not pushed; merges are the owner's.

Context: PERF-01 (the plan's listed dependency alongside PERF-00) was
skipped by owner decision — the lane is parked after two runtime-guard
stops. Nothing in PERF-02's scope required PERF-01's removals; this lane
ran on PERF-00's baseline. Budgets remain PROVISIONAL (budget line A3 —
new prohibited module cycles = 0 — is satisfied: zero new cycles, and
one baseline cycle resolved).

## What was built

1. **Boundary rules** — `BOUNDARY-RULES.md` in this directory: the
   49-domain map, the public-surface definition (domain-root files /
   root barrels; `src/migrations/` is internal registry, not a surface),
   the permitted-direction rules (routes/UI delegate to owning domains;
   domains expose root/barrel surface; no NEW cross-domain internal
   edges; `'use client'` files must not directly import server-only
   modules), and the enforcement map. Cycle enforcement is referenced
   (RC4-14 ratchet), not duplicated.
2. **Boundary ratchet** — `scripts/check-boundaries.mjs` +
   `docs/v1/perf/boundary-baseline.json` + `npm run check:boundaries` +
   `tests/unit/perf02-boundary-ratchet.test.ts`, following the RC4-14
   pattern (pure functions exported from the script, CLI entrypoint,
   shrink-only baseline, unit-test gate; no new dependencies).
   - Baseline signature scheme: the canonical sorted list of
     `{source, target}` cross-domain internal-edge pairs (mirrors the
     cycle ratchet's canonical-signature approach). New edge = fail;
     disappeared edge = fail until the baseline is shrunk deliberately
     in the same change.
   - Client rule: zero tolerance for direct imports from `'use client'`
     files of node builtins, `server-only`, `payload`,
     `@payloadcms/db-postgres`, `@payloadcms/next`,
     `src/payload.config.ts`, or `src/migrations/**`.
     `@payloadcms/ui` is explicitly client-safe.
   - Verdict on the current tree (after the R4 move below): **PASS** —
     130 accepted internal edges, 0 direct client→server-only imports.
     Worker A reported 134/2,126; this scanner (repo's own
     `buildImportGraph`) measures 130/2,127 with every named worst
     target reproducing exactly — see BASELINE.md §3 for the delta note.
   - Baseline placement: `docs/v1/perf/` (not `docs/rc4/`) because it is
     a V1-program artifact; mechanism identical to the RC4 precedent.
3. **Exceptions register** — `EXCEPTIONS.md` in this directory: the 9
   cycle clusters with owners, risk classes and summarized rationales;
   the internal-edge baseline as a class with the worst targets named;
   the 3 transitive client-leak candidates as UNVERIFIED watch items
   (verification = production-build bundle analysis, owned by PERF-07);
   the payload-types staleness as a filed finding. Review trigger for
   all: PERF-15 acceptance or any baseline edit, whichever comes first.
4. **Registration golden snapshot + parity gate** — extended the
   existing home, `tests/unit/module-registry.test.ts`, with a
   `registration parity gate (V1-PERF-02)` block comparing the live
   composition against `tests/fixtures/perf02-registration-golden.json`.
   It asserts: Lean counts 77/1/25; all-modules 246/2/47; all-modules
   equals the full composition exactly; exact ordered equality with the
   golden for both profiles; Lean's ordered lists are exact
   subsequences of the full order; and the Lean↔all difference equals
   exactly the optional set **derived from `OPTIONAL_MODULES`** (the
   registry's own declarations, not a hard-coded list). Runs without a
   database. Result: PASS (13 tests in the file, 3 new).
5. **R4 cycle — RESOLVED (conditional attempt succeeded).**
   Characterization first: `tests/unit/perf02-semantic-path-assertion.test.ts`
   (7 tests, fake-Payload, no DB) written and green against the original
   location. Pure move: `assertSemanticPathAvailable` +
   `assertRecordSemanticPath` extracted verbatim from
   `src/modules/public/semantic-url-service.ts` into the new leaf
   `src/modules/public/semantic-path-assertion.ts` (imports only
   `payload` types + `./semantic-url`); `semantic-url-service.ts`
   re-exports both, so all existing callers (4 collections,
   creator-studio, media) are untouched; only
   `src/modules/editorial/hierarchy.ts` changed its import to the leaf.
   Proof: `npm run check:import-cycles` first reported exactly the one
   stale R4 cluster; the baseline was regenerated deliberately in the
   same change and the diff is exactly the R4 removal (9 → 8 clusters,
   36 → 32 files, nothing added); the ratchet then PASSes.
   `npm run check:boundaries` remains PASS at 130 (the leaf is a
   domain-root public surface). Focused tests: 56 passed across 8 files
   (characterization, boundary ratchet, cycle ratchet, module-registry,
   payload-domains, import-cycles, content-hierarchy,
   article-route-hierarchy). The full unit suite is the coordinator's
   gauntlet leg (below).

## Focused verification (Worker B)

| Check                                              | Result                                         |
| -------------------------------------------------- | ---------------------------------------------- |
| `npm run check:boundaries`                         | PASS (130 edges, 0 leaks)                      |
| `npm run check:import-cycles`                      | PASS (8 clusters / 32 files, post-R4 baseline) |
| `npx vitest run` (8 focused files)                 | 56 passed                                      |
| `npx prettier --check` (all created/touched files) | PASS (after `--write`)                         |

## Cross-ratchet interaction found by the gauntlet (and fixed)

The first full unit run failed exactly one test:
`tests/unit/rc414-privileged-calls.test.ts` — the new leaf module
`src/modules/public/semantic-path-assertion.ts` carries 4
`overrideAccess` calls with no entry in
`docs/rc4/privileged-call-baseline.json`. The calls are the verbatim
relocation out of `semantic-url-service.ts` (baseline count 13 → 9;
9 + 4 = 13 — the privileged surface is unchanged, only the file moved).
The baseline was regenerated through the repo's own tooling
(`npm run check:privileged-calls -- --write-baseline`); the diff is
exactly the relocation (one new entry, one count change), and the new
entry's justification was written file-specifically, recording the move.
All three ratchets then PASS (import cycles 8/32, boundaries 130/0,
privileged calls). This baseline edit is part of this lane's commit.

One coordinator fix is also in the commit: a one-line type widening
(`reason: string | null`) in `tests/unit/perf02-boundary-ratchet.test.ts`
— the only typecheck error on the lane's files.

## Findings filed

- **F-1 (P3, owning lane: next payload-types regeneration / PERF-03)**
  — payload-types staleness: 7 registered collections + 2 tasks absent
  from `src/payload-types.ts` (checked-in artifact, `autoGenerate:
false`, last regenerated in RC4-13). Typing-only; runtime registration
  is correct in both profiles. NOT regenerated here (local regeneration
  is known to drift ~750 lines). Full list in EXCEPTIONS.md.
- **F-2 (P3, owning lane: PERF-07)** — 3 transitive client→`node:crypto`
  import candidates (ANALYSIS-GRAPH.md). Bundler behavior unverified on
  this rig (no production build); watch items, not proven leaks. Direct
  leaks: zero, now ratchet-enforced.
- **F-3 (info, owning lane: PERF-05)** — module gating is a post-import
  filter over statically imported registrars: disabling modules saves
  zero import cost today (measured, ANALYSIS-REGISTRATION.md). Any
  lazy-registration experiment belongs to PERF-05 with this as its
  baseline fact; no change made here.
- Scanner-count delta (info): Worker A's analysis scanner counted
  134 internal edges / 2,126 cross-domain edges; the shipped ratchet
  (repo's own `buildImportGraph`) counts 130 / 2,127, with every named
  worst target reproducing exactly. The ratchet's generated set is
  canonical; the delta is documented in BASELINE.md §3.

## Gauntlet (coordinator, solo and serial, final tree)

| Leg                                                                   | Result                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Fresh migrations (empty DB, full chain)                               | PASS — tip `20261206_100000_rc413_operations_backup`                                 |
| Seed (`ALLOW_FIXTURE_SEED=true`)                                      | PASS                                                                                 |
| Upgrade migrations                                                    | PASS — rc4-01 state → current, zero data loss                                        |
| format:check (repo-wide, pinned Prettier)                             | PASS                                                                                 |
| Lint (`eslint . --max-warnings=0`)                                    | PASS — exit 0                                                                        |
| Typecheck                                                             | PASS — exit 0 (after the one-line test type fix above)                               |
| Unit suite                                                            | PASS — 427 files / 3,576 tests (baseline 425 / 3,563; +13 are this lane's)           |
| Integration (lane surfaces: discovery ×3 + sitemap parity)            | PASS — 4 files / 24 tests                                                            |
| `check:import-cycles` / `check:boundaries` / `check:privileged-calls` | PASS / PASS / PASS                                                                   |
| Production build / smoke / browser                                    | **NOT RUN** locally (VM ~6 GB build ceiling) — CI arbitrates after the owner's merge |

Environment: the VM had been replaced; PostgreSQL was absent on this
boot and the boot replay's `apt-get update` wedged ~80 minutes on the
dead cogentco mirror (documented failure mode). The coordinator killed
the wedged process group (the replay then advanced and completed its
next step), re-ran update with the documented timeout options, installed
PostgreSQL 16.16, and re-created the role/DBs from `18b-mig.env` on
stock defaults (`max_locks_per_transaction=64` verified, never raised).
HARD-02 ran in parallel throughout; no heavy legs were run concurrently
(its progress log was checked before each heavy leg).
