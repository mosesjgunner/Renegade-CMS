# PERF-02 — Analysis: static import graph, domains, barrels, server/client leaks

Status: DRAFT analysis (Worker A, analysis only — no production code changed).
Candidate: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`, branch `v1-perf-02-boundaries`.
Method: repo's own graph approach (`scripts/check-import-cycles.mjs`,
`buildImportGraph`) for the value graph, extended by an analysis-only scanner
(`/tmp/perf02/scan.mjs`, not committed) that additionally classifies type-only
edges, domains, barrels and client boundaries. Machine-readable output:
`graph-summary.json` in this directory.

## 1. Graph statistics (all of `src/`)

| Measure                                               | Count                                    |
| ----------------------------------------------------- | ---------------------------------------- |
| Source files (.ts/.tsx, excl. .d.ts)                  | 1,539                                    |
| Value import statements (static + dynamic `import()`) | 3,439                                    |
| Type-only import statements                           | 429                                      |
| Deduplicated value edges (file→file)                  | 3,394                                    |
| Deduplicated type-only edges                          | 424                                      |
| Unique file pairs (either kind)                       | 3,818 (value ∪ type, deduped by scanner) |

Type-only edges are ~11% of statements and are erased at compile time; they
cannot execute a cycle (see ANALYSIS-CYCLES.md for the type-assisted SCCs they
nevertheless create on paper).

Highest fan-in (value graph) — the de-facto shared kernel:

| File                                        | Fan-in |
| ------------------------------------------- | ------ |
| `src/modules/core/config.ts`                | 135    |
| `src/modules/operations/operator-grants.ts` | 113    |
| `src/modules/identity/member-identity.ts`   | 91     |
| `src/modules/public/site-scope.ts`          | 76     |
| `src/modules/community/service.ts`          | 67     |
| `src/modules/media/workflow.ts`             | 67     |
| `src/modules/operations/execution-lock.ts`  | 51     |
| `src/modules/public/contracts.ts`           | 37     |
| `src/modules/media/storage.ts`              | 37     |
| `src/modules/core/site-settings.ts`         | 32     |

## 2. Domain map (explicit)

Domains are: each `src/modules/<dir>` (41 module domains, plus
`modules/(root)` for `module-registry.ts` / `payload-domains.ts`), and the
top-level areas `app`, `collections`, `globals`, `hooks`, `migrations`,
`scripts`, plus the singletons `payload.config.ts`, `payload-types.ts`,
`proxy.ts`. 49 domains total.

Directed cross-domain value edges: **2,126** across **299** domain pairs.

- `src/app` is the dominant importer: **1,422** cross-domain edges over 38
  pairs (routes/UI importing domain services directly). Top app targets:
  community 172, public 156, operations 148, commerce 135, core 115,
  identity 95, podcast-studio 93, media 77, creator-studio 73.
- Module→module: **513** edges over 199 pairs. Top pairs:
  creator-studio→media 42, podcast-studio→media 26, podcast-studio→core 11,
  presentation→public 10, creator-studio→podcast-studio 9,
  creator-studio→public 9, creator-studio→core 8, media→podcast-studio 8,
  editorial→operations 7, events→public 7, graphics→media 7,
  public→presentation 7.
- `collections`→modules: 77 edges (operations 21, public 20, editorial 6,
  commerce 5, core 5, audience 4, others ≤3). Direction matches the layering
  rule documented in `src/modules/module-registry.ts` (collections may import
  leaf helpers; the only modules→collections path is domain registrars).
  No collections file appears in any value SCC (see ANALYSIS-CYCLES.md).

## 3. Cross-domain internals vs public surface

Public-surface definition used (stated per the lane brief): a target is
"public surface" if it is a file directly at a domain root
(`src/modules/<domain>/<file>`, `src/collections/<file>`, `src/<file>`) or an
`index.*` barrel; anything deeper (`src/modules/<domain>/<subdir>/...`) is an
"internal". This is an approximation — the tree has almost no domain-root
`index.ts` barrels (see §4), so in practice "public surface" = domain-root
files, which is how the codebase actually exposes itself.

Result: of 2,126 cross-domain value edges, **1,992 hit a domain-root/public
file and 134 reach into a domain's internals** (deeper subtrees).

Worst internal-reach offenders (by target):

| Internal target                                              | In-edges from other domains                                                               |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `src/migrations/index.ts`                                    | 10 (from app 5, scripts 4, admin 1, operations 1 — counted across pairs; total fan-in 10) |
| `src/modules/podcast-studio/guests/service.ts`               | 9                                                                                         |
| `src/modules/portability/legacy-migration/index.ts` (barrel) | 8                                                                                         |
| `src/modules/portability/legacy-migration/access.ts`         | 7                                                                                         |
| `src/modules/podcast-studio/intelligence/service.ts`         | 6                                                                                         |
| `src/modules/editorial/localization/service.ts`              | 4                                                                                         |
| `src/modules/podcast-studio/edit/projects-service.ts`        | 4                                                                                         |

Worst sources of internal reaches: the podcast-studio UI/API surface in
`src/app` — `src/app/(frontend)/studio/[showId]/EditProjectPanel.tsx` (6),
`ControlSurfacePanel.tsx` (5), `StudioWorkspace.tsx` (5),
`src/app/(frontend)/api/podcast-studio/edit-projects/[id]/render/route.ts` (4);
plus `src/modules/media/tasks.ts` (5, into podcast-studio internals).
File-level examples: app studio panels import
`src/modules/podcast-studio/guests/service.ts`,
`.../intelligence/service.ts`, `.../edit/projects-service.ts`,
`.../control/action-map.ts`, `.../control/keyboard-map.ts` directly; the
legacy-migration API routes under `src/app/(frontend)/api/migration/legacy/*`
import `src/modules/portability/legacy-migration/access.ts` and siblings
directly. These are route→deep-service reaches, i.e. the plan's "routes/UI
delegate business rules to owning domains" concern is concentrated in the
podcast-studio and portability surfaces, not spread evenly.

## 4. Broad barrels (`index.*` under `src/modules`)

16 `index.ts`/`index.tsx` files exist under `src/modules` (18 under `src/`
including `src/migrations/index.ts`, a migration registry, and admin
component indexes that are not re-export barrels). True re-export barrels:

| Barrel                                              | Re-export statements  | Fan-in |
| --------------------------------------------------- | --------------------- | ------ |
| `src/modules/podcast-studio/recording/index.ts`     | 9                     | 0      |
| `src/modules/editorial/localization/index.ts`       | 8                     | 0      |
| `src/modules/telecom/index.ts`                      | 8                     | 0      |
| `src/modules/portability/legacy-migration/index.ts` | 7                     | 8      |
| `src/modules/podcast-studio/capture/index.ts`       | 7                     | 0      |
| `src/modules/podcast-studio/guests/index.ts`        | 7                     | 0      |
| `src/modules/podcast-studio/live/index.ts`          | 7                     | 0      |
| `src/modules/podcast-studio/intelligence/index.ts`  | 5                     | 0      |
| `src/modules/podcast-studio/players/index.ts`       | 5                     | 0      |
| `src/modules/media/image-editor/index.ts`           | 4                     | 3      |
| `src/modules/hosting/index.ts`                      | 4 (+23 named exports) | 0      |
| `src/modules/podcast-studio/contracts/index.ts`     | 4                     | 0      |
| `src/modules/podcast-studio/mixer/index.ts`         | 4                     | 0      |
| `src/modules/podcast-studio/render/index.ts`        | 4                     | 0      |
| `src/modules/podcast-studio/control/index.ts`       | 3                     | 0      |

Finding: **no broad-barrel fan-in problem exists.** The widest barrel
(legacy-migration, 7 re-exports) has fan-in 8; every podcast-studio barrel
has fan-in 0 in the static graph — importers address the underlying files
directly, so the barrels are currently a declared-but-unused public surface
(hypothesis: they exist for external/future consumers; not verified beyond
the static graph). There are no domain-root barrels for the 41 module
domains at all.

## 5. Server/client leaks

142 files carry `'use client'` as their first statement. No file under `src/`
imports the `server-only` package (it is a dependency in package.json but is
never used as a marker — verified by grep; the words "server-only" appear
only in comments in `src/modules/podcast-studio/capture/`).

Direct leaks: **none genuine.** The only direct server-flavoured imports
from client files are 10 admin field components importing `@payloadcms/ui`
(`src/modules/admin/AiProposalActionField.tsx`, `ContentTypeEntry.tsx`,
`DiscoveryPanel.tsx`, `DraftAutosave.tsx`, `HeadlineField.tsx`,
`LayoutEditorLink.tsx`, `MediaEditActionField.tsx`, `OpenStudioField.tsx`,
`PublishAction.tsx`, `SemanticURLPreview.tsx`). `@payloadcms/ui` is
Payload's client admin UI package — a false positive class, not a leak.
No client file directly imports a node builtin, `payload`,
`@payloadcms/db-postgres`, `src/payload.config.ts`, or a migrations file.

One-hop / transitive leak candidates (client → shared module → `node:crypto`):
exactly **3 client files**, all reaching `createHash` helpers in shared
"contracts/catalog" modules:

1. `src/app/(frontend)/members/settings/orders/page.tsx` ('use client')
   → `src/modules/commerce/catalog.ts` (`node:crypto` line 1; `createHash`
   used in a function at line 590).
2. `src/app/(frontend)/social-studio/page.tsx` ('use client')
   → `src/modules/social/contracts.ts` (`node:crypto` line 1; used line 337).
3. `src/modules/commerce/DonationForm.tsx` ('use client')
   → `src/modules/commerce/donations.ts` → `src/modules/commerce/contracts.ts`
   (`node:crypto` line 1; used line 264).

Scope note: transitive search was a BFS to depth 6 over the value graph from
every client file, checking node builtins / payload server packages /
payload.config / migrations at every hop; these 3 are the complete result
under that method, not a sample. Whether the bundler actually fails or
shakes these out was **not** verified — no build was run in this lane
(rules). They are recorded as static leak candidates for Worker B / CI to
confirm; the safe break in each case is the same shape: move the hash
helper (or the pure functions the client actually uses — e.g.
`formatMinorMoney` in the orders page) into a crypto-free leaf module.

## 6. Plan-vs-tree discrepancies (graph scope)

- The plan names dependency-cruiser "or equivalent"; the tree has no
  dependency-cruiser/madge/knip (confirmed in package.json) — the repo's own
  static graph was used as the equivalent, as PERF-00 already recorded.
- The plan's premise of "broad barrels" as a risk does not match the tree:
  barrels are narrow and mostly unimported (§4).
