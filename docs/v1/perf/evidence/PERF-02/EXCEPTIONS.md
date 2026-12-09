# PERF-02 — Exceptions register

Every ratcheted or watch-listed boundary exception at candidate
`76a47a3cddc552a3a77c746e7fc3cb036fea8954`. Review trigger for ALL
entries: **PERF-15 acceptance or any baseline edit, whichever comes
first.**

## 1. Import-cycle clusters (9) — ratcheted

Enforcement: `docs/rc4/import-cycle-baseline.json` +
`npm run check:import-cycles`. Owner = owning domain(s). All clusters
have zero demonstrated initialization impact (no module-scope calls of
cyclic bindings — ANALYSIS-CYCLES.md); all dispositions are
retain-with-rationale. Rationales below are summaries; the baseline
JSON carries the full justification text.

| #   | Cluster                                                                                                        | Owner                             | Risk       | Rationale (summary)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | Community service cluster, 9 files (`community/service.ts` + 8 feature modules)                                | community                         | MEDIUM     | `service.ts` orchestrates the feature modules; they call back for shared community state. Two closing edges are dynamic `import()` at call sites. Runtime-only cross-calls. Largest SCC; `service.ts` fan-in 67.                                                                                                                                                                                                                                                                                                                                                         |
| R2  | Media / collaboration / editorial cluster, 7 files                                                             | media + collaboration + editorial | MEDIUM     | Only 3-domain SCC. Media workflow checks team permissions in collaboration; realtime saves drafts through editorial persistence; persistence drives media workflow; storage/audio/variants call each other. Runtime-only.                                                                                                                                                                                                                                                                                                                                                |
| R3  | Theme / site-scope triangle, 3 files (`core/site-settings`, `presentation/request-theme`, `public/site-scope`) | core + presentation + public      | MEDIUM-LOW | Per-request site/theme resolution reads each binding only inside functions. Small, but on the hot path (fan-in 76 / 32).                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R4  | Editorial/public hierarchy & discovery, 4 files                                                                | editorial + public                | MEDIUM-LOW | **RESOLVED in this lane** — `assertRecordSemanticPath` + `assertSemanticPathAvailable` were extracted verbatim from `public/semantic-url-service.ts` into the leaf `public/semantic-path-assertion.ts` (depends only on `./semantic-url`); `editorial/hierarchy.ts` now imports the leaf and `semantic-url-service.ts` re-exports both functions, so no caller changed behavior. The SCC is gone and the cycle baseline was shrunk in the same change (9 → 8 clusters, 36 → 32 files). Retained here as the record of the disposition; it is no longer a baseline entry. |
| R5  | Podcast-studio production cluster, 4 files                                                                     | podcast-studio                    | LOW-MEDIUM | One feature's pipeline wiring (production → promotion → intelligence → render → production); one closing edge is a dynamic `import()`. Runtime-only.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R6  | Live-events cluster, 3 files                                                                                   | community + live-media            | LOW        | Closing edges in `live-events.ts` are dynamic imports at call sites; evaluation order is not involved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R7  | Presentation/public rendering pair, 2 files                                                                    | presentation + public             | LOW        | Mutual renderer entrypoints (`renderPresentation`), called at request time only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R8  | Social dispatch pair, 2 files                                                                                  | social                            | LOW        | `provider-runtime` reads the worker's adapter registry only inside `socialProviderFor()`; the worker does not call it at module scope.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R9  | Conversation composer pair, 2 files                                                                            | community                         | LOW        | Mutual runtime function calls; the back-edge is an error class (`ConversationError`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 2. Cross-domain internal edges (130) — ratcheted as a class

Enforcement: `docs/v1/perf/boundary-baseline.json` +
`npm run check:boundaries`. Owner = the target's owning domain (the
domain whose internal is reached). Rationale: these are pre-existing
route/UI → deep-service reaches, concentrated in the podcast-studio and
portability surfaces (ANALYSIS-GRAPH.md §3), accepted as a shrink-only
class rather than 130 individual findings; any NEW edge fails, and any
removal must shrink the baseline in the same change. Risk class:
**LOW–MEDIUM as a class** (no initialization impact — these are ordinary
value imports of service modules; the risk is coupling/ownership blur,
not runtime failure).

Worst internal targets (in-edges from other domains):

| Target                                                | Owner                 | In-edges |
| ----------------------------------------------------- | --------------------- | -------- |
| `src/migrations/index.ts`                             | migrations (registry) | 10       |
| `src/modules/podcast-studio/guests/service.ts`        | podcast-studio        | 9        |
| `src/modules/portability/legacy-migration/index.ts`   | portability           | 8        |
| `src/modules/portability/legacy-migration/access.ts`  | portability           | 7        |
| `src/modules/podcast-studio/intelligence/service.ts`  | podcast-studio        | 6        |
| `src/modules/editorial/localization/service.ts`       | editorial             | 4        |
| `src/modules/podcast-studio/edit/projects-service.ts` | podcast-studio        | 4        |

Note on the count: Worker A's analysis reported 134 internal edges of
2,126 cross-domain edges; this lane's ratchet, built on the repo's own
`buildImportGraph`, measures 130 of 2,127. All of Worker A's named
worst targets and their counts reproduce exactly. The residual delta is
a scanner-method difference (Worker A's scanner was analysis-only and
not committed; its summary JSON is internally inconsistent —
uniquePairs 3,786 vs 3,818 in the text). The ratchet's canonical set is
the one generated by `scripts/check-boundaries.mjs --write-baseline`.

## 3. Transitive client-leak candidates (3) — WATCH items, not proven leaks

Owner: PERF-07 (bundle boundaries). Risk class: **UNVERIFIED**. Static
BFS (depth ≤ 6, Worker A method) found exactly 3 `'use client'` files
that transitively reach `node:crypto`; whether the production bundler
actually includes or shakes out the hash helpers was NOT verified (no
build on this rig). Verification method: production build's bundle
analysis under PERF-07. The safe break in each case is the same shape:
move the hash helper (or the pure functions the client uses) into a
crypto-free leaf module.

1. `src/app/(frontend)/members/settings/orders/page.tsx` →
   `src/modules/commerce/catalog.ts` (`node:crypto`, `createHash` in a
   function at line 590).
2. `src/app/(frontend)/social-studio/page.tsx` →
   `src/modules/social/contracts.ts` (`node:crypto`, used line 337).
3. `src/modules/commerce/DonationForm.tsx` →
   `src/modules/commerce/donations.ts` →
   `src/modules/commerce/contracts.ts` (`node:crypto`, used line 264).

Direct client → server-only imports are separately gated at zero by
the boundary ratchet (no exceptions; the 10 admin components importing
`@payloadcms/ui` are a client-safe false-positive class, not leaks).

## 4. Filed finding — payload-types staleness (not a ratchet exception)

7 registered collections (`market-sellers`, `renegade-deliveries`,
`extension-records`, `market-catalog-submissions`, `market-fees`,
`market-listings`, `renegade-id-trusted-issuers`) + 2 tasks
(`analytics-rollup-aggregation`, `renegade-delivery`) are absent from
`src/payload-types.ts`, a checked-in generated artifact
(`autoGenerate: false`) last regenerated in RC4-13. Typing-only impact;
runtime registration is correct in both profiles. NOT regenerated in
this lane (local regeneration is known to drift ~750 lines). Owner:
the next types-regeneration pass; review trigger as above.
