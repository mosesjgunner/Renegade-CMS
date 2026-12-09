# PERF-02 — Baseline (measured state at 76a47a3)

Candidate: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`, branch
`v1-perf-02-boundaries`. All figures are Worker A's executed/static
measurements (ANALYSIS-GRAPH.md, ANALYSIS-CYCLES.md,
ANALYSIS-REGISTRATION.md; machine-readable: `graph-summary.json`,
`registration-snapshot.json` in this directory), re-verified by Worker B
where a deliverable builds on them.

## 1. Import graph (all of `src/`)

| Measure                                    | Count |
| ------------------------------------------ | ----- |
| Source files (.ts/.tsx, excl. .d.ts)       | 1,539 |
| Value import statements (static + dynamic) | 3,439 |
| Type-only import statements                | 429   |
| Deduplicated value edges (file→file)       | 3,394 |
| Deduplicated type-only edges               | 424   |

Highest fan-in: `src/modules/core/config.ts` 135,
`src/modules/operations/operator-grants.ts` 113,
`src/modules/identity/member-identity.ts` 91,
`src/modules/public/site-scope.ts` 76.

## 2. Cycles

`npm run check:import-cycles` at this HEAD: **PASS** — 9 accepted cycle
clusters, 36 member files, all justified. Worker A's independent scanner
reproduces exactly the RC4 baseline SCCs (`docs/rc4/import-cycle-baseline.json`):
9 clusters / 36 files, identical member sets, nothing grown or shrunk
since PERF-00 (candidate 19a799f). No SCC crosses `src/collections`.
Module-scope cyclic calls: **zero** in all 36 files — no demonstrated
initialization impact in any cluster. Risk ranking and dispositions
(all retain-with-rationale): R1 community 9-file MEDIUM; R2
media/collaboration/editorial 7-file MEDIUM (only 3-domain SCC); R3
theme triangle MEDIUM-LOW; R4 editorial/public hierarchy 4-file
MEDIUM-LOW; R5 podcast-studio LOW-MEDIUM; R6–R9 LOW. Full register:
EXCEPTIONS.md §1. Type-only edges create 5 further on-paper SCCs (14
total on the union graph) with zero runtime meaning.

## 3. Cross-domain edges and barrels

- 49 domains (41 `src/modules/<dir>` + `modules/(root)`, `app`,
  `collections`, `globals`, `hooks`, `migrations`, `scripts`, 3
  singletons). Worker A: 2,126 cross-domain value edges over 299 domain
  pairs; 1,992 hit the public surface, 134 reach into internals.
- Worker B's ratchet scanner (repo's own `buildImportGraph`; domain map
  and public-surface definition in BOUNDARY-RULES.md) measures 2,127
  cross-domain edges and **130 internal edges** — the canonical set
  pinned in `docs/v1/perf/boundary-baseline.json`. All of Worker A's
  named worst internal targets reproduce with identical counts
  (`src/migrations/index.ts` 10, `podcast-studio/guests/service.ts` 9,
  `portability/legacy-migration/index.ts` 8, `.../access.ts` 7,
  `podcast-studio/intelligence/service.ts` 6). The residual delta is a
  scanner-method difference in Worker A's uncommitted analysis scanner
  (its summary JSON is internally inconsistent: uniquePairs 3,786 vs
  3,818 in its own text).
- `src/app` is the dominant importer (1,422 cross-domain edges).
  Internal reaches concentrate in the podcast-studio UI/API surface and
  the portability legacy-migration routes.
- Barrels: 16 `index.*` files under `src/modules`; max 9 re-exports
  (`podcast-studio/recording/index.ts`), max fan-in 8
  (`portability/legacy-migration/index.ts`). No broad-barrel problem;
  most barrels have fan-in 0 (importers address the underlying files
  directly).

## 4. Server/client boundary

142 `'use client'` files. Direct server-only leaks: **zero genuine**
(the only direct server-flavoured imports are 10 admin components
importing `@payloadcms/ui` — client-safe false-positive class; nothing
imports the `server-only` package). Transitive candidates reaching
`node:crypto`: exactly 3 client files (EXCEPTIONS.md §3) — static
candidates only; bundler behavior NOT verified (no build on this rig).

## 5. Registration (executed composition, no DB)

Method: standalone tsx execution of `registeredPayloadDomains` +
`gatePayloadRegistrations` under `RENEGADE_MODULES` profiles;
composition is pure config-object construction — no DB connection made
or needed.

| Profile                     | Collections | Globals | Tasks               |
| --------------------------- | ----------- | ------- | ------------------- |
| Full composition (pre-gate) | 246         | 2       | 47                  |
| Lean (floor)                | 77          | 1       | 25                  |
| All-modules                 | 246         | 2       | 47 (= full exactly) |

Recount: 77 floor + 169 optional collections, 1 optional global
(`network-settings`), 22 optional tasks. Lean's ordered lists are exact
subsequences of the full order; the Lean↔all parity difference is
exactly the optional set. Order deterministic across 8 executions.
There is no distinct "Standard" registration profile in the registry —
parity is Lean vs all-modules.

**Import/initialization cost (measured fact):** gating is a
post-import, post-composition filter — every domain registrar is
imported unconditionally at module load, so **disabled modules save
zero import cost today**. Import of the domain module graph dominated
(5.4–13.2 s under tsx transpile-on-the-fly; absolute numbers are a tsx
artifact, not production startup), composition ~1–2 ms, gating ~2–7 ms;
Lean and all-modules ranges overlap completely.

## 6. Generated-types staleness (filed finding)

7 registered collections (`market-sellers`, `renegade-deliveries`,
`extension-records`, `market-catalog-submissions`, `market-fees`,
`market-listings`, `renegade-id-trusted-issuers`) + 2 tasks
(`analytics-rollup-aggregation`, `renegade-delivery`) are absent from
`src/payload-types.ts` — a checked-in artifact (`autoGenerate: false`)
last regenerated in RC4-13 (commit `e3a7104`). Typing-only impact;
runtime registration is correct in both profiles. Not regenerated in
this lane (local regeneration drifts ~750 lines).
