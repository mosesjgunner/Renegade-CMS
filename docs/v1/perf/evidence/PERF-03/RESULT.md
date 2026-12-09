# PERF-03 — Result (implementation)

Branch `v1-perf-03-type-refinement`, rebased onto fresh main `ac31fa0` (merges of
PRs #227–#231) before work began. Analysis inputs: INVENTORY.md, F1-VERIFICATION.md,
STRICTER-CHECKS.md (Worker A). Implementation: Worker B (F-1 regeneration),
Worker C (refinements), coordinator (consumer fix, gauntlet, this result).
One local commit; NOT pushed.

## F-1 — payload-types regeneration: SHIP WHOLE

`src/payload-types.ts` was regenerated with the repo's own generator
(`RENEGADE_MODULES=all RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT=true npm run payload -- generate:types`;
the three CI env vars APP_URL / DATABASE_URL / PAYLOAD_SECRET supplied as dummy local
values exactly as CI does — `generate:types` needs no DB connection).

- Size: 19,521 → 19,999 lines (net +478). Interfaces 544 → 560; none removed.
- Diff: 999 insertions / 521 deletions = **1,520 changed lines, 100% classified**
  (per-interface block comparison + whole-file line-multiset comparison + git hunk
  attribution, three methods reconciled; full detail in F1-REGENERATION-DRAFT.md):

| Bucket                                          | Lines |
| ----------------------------------------------- | ----- |
| (a) Expected additive — the 9 registrations     | 445   |
| (b1) Formatting / ordering churn                | 1,010 |
| (b2) Substantive, existing types (all additive) | 65    |
| (c) Unexplained                                 | 0     |

- (a) 16 new interfaces (7 collections × main+Select, 2 task interfaces) + 20
  Config/PayloadJob map and union entries. All 9 slugs confirmed present in the
  final file (collections ×2 occurrences each, tasks ×3).
- (b1) is provably content-preserving: 15 existing `*Select` interfaces relocated
  into the generator's Select section, **byte-identical** before/after (multiset
  proof: only 8 non-blank before-only lines exist in the whole file, all accounted
  for), plus `Product.kind` union re-wrap (same members) and two doc-comment updates.
- (b2) every item named and verified against current source; **no field removed,
  nothing narrowed** — all are fields that exist in current collection/task config
  but were stale in the old generated file: `MediaUploadSession.chunkManifest` /
  `creatorDetails` retyped to the Payload JSON union (source fields are
  `type: 'json'`), `RenegadePeerLink.peerPublicKeys` added, `SyndicatedItem` +`lastSequence`/`deliveryIds`/`provenanceOrigin`, `PodJob` +4 tracking fields,
  `AiConnectionsSelect.requestsPerMinute` added, `TaskOperationsBackup.output`
  nullability widened to `| null` (+3/−3).
- **Verdict: ship the regenerated file whole.** Hand-applying only the 9
  registrations would leave the file divergent from generator output and leave six
  other types knowingly stale; with (c) = 0 there is nothing the hand-apply path
  protects against.
- One consumer broke against the corrected types and was fixed in this delivery:
  `src/modules/creator-studio/submissions.ts` treated `chunkManifest` as
  `Record<string, unknown>` (the stale type). It now narrows through a local
  `chunkManifest()` helper in the same idiom as the file's existing `details()` /
  `chunks()` helpers — a cast of the module's own written shape, zero runtime
  behavior change (3 call sites). The flagged `TaskOperationsBackup` widening
  produced no consumer failure.

## Targeted refinements — unsafe assertions driven to zero

Same Python-regex method as INVENTORY.md, before (at base) / after (final tree),
recounted by the coordinator on the final tree:

| File                                          | Category         | Before | After |
| --------------------------------------------- | ---------------- | ------ | ----- |
| `src/modules/commerce/fulfillment-mapping.ts` | `: any`          | 36     | 0     |
|                                               | `as any`         | 1      | 0     |
| `src/modules/podcast-studio/production.ts`    | `: any`          | 15     | 0     |
|                                               | `<any>` generics | 16     | 0     |
|                                               | `as any`         | 3      | 0     |
| `src/modules/calendar/timezone.ts`            | non-null `!.`    | 18     | 0     |

- A) fulfillment-mapping: typed DTO surface (`FulfillmentStore`,
  `FulfillmentDocument`, `PaymentIntentDocument`, `MediaAssetDocument`,
  `PodConnectionDocument`, product/variant/line/order shapes, …) reusing existing
  domain types where they exist (`PlacementBounds`, `PrintAreaType`,
  `PodProviderCapabilityMatrix`, `PodPreflightResult`, `PodRecipientAddress`,
  `SoldPrintRenditionSnapshot`). Store helpers throw `TypeError` on a missing
  method, matching the original crash-on-missing-method behavior.
- B) production: `ProductionStore` typed via `ProductionStoreArgs` /
  `ProductionRecordInput`; new `ProductionDocument` for the parsed-episode shape.
- C) timezone: all 18 `parts.find(...)!.value` sites now go through a local
  `requiredPartValue()` helper that throws an explicit `Error` naming the missing
  Intl part (previously an opaque TypeError); identical on well-formed Intl output,
  no silent defaults.
- No `as unknown as`, eslint-disable, or ts-suppression was introduced anywhere;
  the file-level `no-explicit-any` disable comments in A and B were **removed**
  (no `any` remains). Documented boundary residue (not in the counted categories):
  `as never` at the Payload-call boundaries in A (`validatePodMapping`,
  `mediaStorageKey`) — the repo's existing idiom where canonical types cannot
  honestly accept runtime JSON-snapshot shapes without a normalizer that does not
  exist; two `as ProductionDocument` casts on `publishEpisode` early returns in B.
  Behavior-equivalence micro-decisions are listed in Worker C's report and were
  spot-checked by the coordinator (same throw outcomes, same filter results).

## Stricter checks — filed forward, neither enabled

From STRICTER-CHECKS.md (measured at base, control typecheck = 0 errors):

- `exactOptionalPropertyTypes`: **924 errors** (818 in `src/`). NOT adopted: a
  global flip leaves the tree red, which this lane forbids; a scoped enablement is
  not mechanically clean because tsc checks the whole program graph — a three-file
  tsconfig still surfaces the same error mass through the refined files'
  dependencies. Filed forward as the first candidate (~3× cheaper): the fix mass
  concentrates in one idiom (explicit `undefined` passed to optional properties;
  TS2379+TS2375 = ~80%), so the adoption path is adding `| undefined` to shared
  DTO/contract optionals module by module.
- `noUncheckedIndexedAccess`: **2,977 errors** (1,017 in `src/`). Filed forward
  second: mass is mechanical (TS18048+TS2532 = 73%) and concentrated in hotspot
  files; per-module burn-down, not a flag flip.
- Neither flag destabilizes the generated types (0 errors inside
  `src/payload-types.ts` under either flag, before or after regeneration).
  `tsconfig.json` is unchanged by this delivery.

## Registration-expectation rule

The regeneration changes generated types only — no registration is added or
removed at runtime (the 9 were already registered in source; that was the bug).
No test/fixture counting the registered set required an update: the full unit
suite (434 files, below) passes unmodified, including the registration and
import-cycle ratchet tests.

## Gauntlet (coordinator-run, final tree, CI order per verify-release)

| Stage                                         | Result                                                               |
| --------------------------------------------- | -------------------------------------------------------------------- |
| Fresh migration acceptance (acceptance DB)    | PASS (exit 0; DB reset + all migrations applied — see note)          |
| Fixture seed (acceptance DB)                  | PASS (exit 0)                                                        |
| format:check (repo-wide, prettier 3.6.2)      | PASS — see note                                                      |
| lint (`eslint . --max-warnings=0`)            | PASS (exit 0)                                                        |
| typecheck (`scripts/typecheck.mjs`)           | PASS (exit 0, 0 errors)                                              |
| unit (`vitest run tests/unit`, NODE_ENV=test) | PASS — 434/434 files, 3,646/3,646 tests (solo re-run; see note)      |
| targeted integration (5 files)                | PASS — 5/5 files, 55 passed / 1 skipped (see note)                   |
| production build                              | NOT RUN — local attempt died silently at "Creating an optimized      |
|                                               | production build ..." with no error output (suspected memory kill on |
|                                               | this shared ~6 GB VM; documented pre-existing local phenomenon).     |
|                                               | CI arbitrates.                                                       |
| upgrade migrations / smoke / browser          | NOT RUN locally (no migration or UI surface in this delivery; CI     |
|                                               | arbitrates)                                                          |

Notes:

- format:check first failed on exactly the 4 PERF-03 evidence markdown files
  (Worker A/B docs); fixed with `prettier --write` on those files only, then the
  repo-wide check was re-run on the final tree including this RESULT.md: PASS.
- Unit run 1 is INVALID and is not counted: it overlapped another lane's full
  unit run and died of ENOSPC (the /home/hatch account quota, invisible to `df`)
  in 42 suite setups — all 3,383 tests that executed passed. ~10 GB was freed via
  the documented pressure valves (npm cache, ~/.cache, node_modules of eight
  stood-down merged UX worktrees) and the suite was re-run solo to the PASS above.
- Integration run 1 is INVALID and is not counted: the shared
  `*_release_acceptance` DB had lost its schema in the VM replacements
  (PostgreSQL 42P01, tables missing; all 56 tests skipped at setup). The DB was
  reset to canonical state (fresh migration acceptance + fixture seed, both PASS
  above) and the same 5 files re-run to the PASS above. Targeted files:
  cre02-submissions, med-01-upload-sessions (submissions.ts / upload sessions),
  podcast-studio-journeys, podcast-studio-l1 (production.ts),
  shared-contract-commerce-shop (fulfillment).
- Worker-level verification (folded in, not counted as coordinator proof):
  Worker C's targeted unit runs — 7 files / 71 tests PASS (podcast-studio
  production + promotion, fulfillment eligibility + lifecycle + provider
  boundaries, scheduling-calendar, scheduler-worker).

## Files in this delivery

- `src/payload-types.ts` — regenerated whole (F-1).
- `src/modules/creator-studio/submissions.ts` — chunkManifest narrowing helper
  (F-1 consumer fix, no behavior change).
- `src/modules/commerce/fulfillment-mapping.ts`,
  `src/modules/podcast-studio/production.ts`,
  `src/modules/calendar/timezone.ts` — refinements A/B/C.
- `docs/v1/perf/evidence/PERF-03/` — INVENTORY.md, F1-VERIFICATION.md,
  STRICTER-CHECKS.md (Worker A analysis), F1-REGENERATION-DRAFT.md (Worker B),
  RESULT.md (this file).
