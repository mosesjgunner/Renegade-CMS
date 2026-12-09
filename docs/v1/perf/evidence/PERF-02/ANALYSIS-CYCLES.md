# PERF-02 — Analysis: SCC inventory and cycle classification

Status: DRAFT analysis (Worker A, analysis only).
Candidate: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`.

## 1. Ratchet verdict (verbatim)

`npm run check:import-cycles` at this HEAD:

```
Import-cycle ratchet: PASS
  - 9 accepted cycle clusters, 36 member files, all justified
  - no new cycles, no stale baseline entries
```

**SCC verdict vs the RC4 baseline (`docs/rc4/import-cycle-baseline.json`):
IDENTICAL.** My independent scanner (value graph, Tarjan, same resolution
rules as `scripts/check-import-cycles.mjs`) reproduces exactly the same
9 SCCs with the same member sets: 9 clusters / 36 files. Nothing grown,
nothing shrunk, nothing new since PERF-00 recorded the baseline at
candidate 19a799f. No SCC crosses the `src/collections` boundary.

## 2. Classification method

For each SCC: domain span; whether cyclic bindings are invoked during
module evaluation (initialization impact) or only inside functions called
later (runtime risk). Evidence: (a) a top-level-call heuristic over every
SCC member — look for module-scope `const x = <cyclic binding>(...)`
initializers — which found **zero** top-level calls of cyclic bindings in
any of the 36 files (limitation: single-line named imports only; multiline
imports were spot-checked by hand for the document/page-builder and social
pairs); (b) several apparent SCC edges are in fact dynamic `import()` at
call sites, which cannot participate in evaluation order at all;
(c) the baseline justifications, re-checked against the code where noted.

Risk ranking weighs: initialization impact first, then cross-domain span,
then cluster size / fan-in of members.

## 3. The 9 value SCCs, ranked by risk

### R1 — MEDIUM — Community service cluster (9 files, intra-domain)

Members: `src/modules/community/{service, comment-composer,
external-notifications, features, moderation-reports, notification-delivery,
profile-projection, reactions, xp}.ts`.
Largest SCC; `service.ts` also has fan-in 67 (widest service hub in the
tree). Initialization impact: none found — no top-level calls; two of the
closing edges are dynamic (`comment-composer.ts` lines 486/678
`await import('./service')`; `notification-delivery.ts` line 250
`await import('./external-notifications')`), i.e. deliberately deferred.
Runtime risk: bindings are functions invoked per request/job after
evaluation. Disposition: **retain-with-rationale** (as baselined).
Candidate-for-resolution sketch (not recommended as a quick fix): the
shared helpers several members pull from `service.ts` (`queryDb`-style
access already partly lives in `db-query.ts`/`contracts.ts`) could be
completed into a leaf layer, shrinking the SCC to the orchestrator alone;
that is a refactor of the tree's busiest service, to be done only with
characterization tests.

### R2 — MEDIUM — Media / collaboration / editorial cluster (7 files, 3 domains)

Members: `src/modules/collaboration/{realtime,service}.ts`,
`src/modules/editorial/persistence.ts`,
`src/modules/media/{audio,storage,variants,workflow}.ts`.
The only SCC spanning three module domains; `media/workflow.ts` fan-in 67,
`media/storage.ts` fan-in 37. Initialization impact: none found (no
top-level calls of cyclic bindings). Runtime-only cross-calls
(permissions check, draft save, variant queueing). Disposition:
**retain-with-rationale**. Candidate break point, if ever pursued:
`media/workflow.ts` → `collaboration/service.ts` (`assertTeamPermission`)
is the cross-domain service edge; inverting it (workflow accepts a
permission-checker from its caller) would detach collaboration, leaving a
smaller media-internal SCC plus the realtime↔persistence pair.

### R3 — MEDIUM-LOW — Theme / site-scope triangle (3 files, 3 domains)

Members: `src/modules/core/site-settings.ts`,
`src/modules/presentation/request-theme.ts`,
`src/modules/public/site-scope.ts`.
Small but on the per-request hot path: `site-scope.ts` fan-in 76,
`site-settings.ts` fan-in 32. The three bindings (`requestTheme`,
`publicSiteForHost`, `resolveSiteSettings`) are each read only inside
functions; no top-level calls. Initialization impact: none. Runtime risk
is the consequence-if-wrong (every request resolves site/theme through
this triangle), not likelihood. Disposition: **retain-with-rationale**.

### R4 — MEDIUM-LOW — Editorial/public hierarchy & discovery (4 files, 2 domains)

Members: `src/modules/editorial/hierarchy.ts`,
`src/modules/public/{discovery,hierarchy,semantic-url-service}.ts`.
Runtime-only calls (trail building, semantic-path assertion); no top-level
calls. Disposition: **retain-with-rationale**. Candidate break:
`editorial/hierarchy.ts` → `public/semantic-url-service.ts`
(`assertRecordSemanticPath`) is the single edge that pulls editorial into
the public cluster; the assertion helper is the natural leaf extraction.

### R5 — LOW-MEDIUM — Podcast-studio production cluster (4 files, intra-domain)

Members: `src/modules/podcast-studio/{production,promotion}.ts`,
`intelligence/service.ts`, `render/render-service.ts`.
One feature's pipeline wiring; `production.ts` line 393 reaches
`promotion.ts` via dynamic `import()`. No top-level calls. Disposition:
**retain-with-rationale**.

### R6 — LOW — Live-events cluster (3 files, 2 domains)

Members: `src/modules/community/{live-events,room-media}.ts`,
`src/modules/live-media/sessions.ts`.
The closing edges in `live-events.ts` are dynamic imports at call sites
(lines 199, 256–260), so evaluation order is not involved at all.
Disposition: **retain-with-rationale**.

### R7 — LOW — Presentation/public rendering pair (2 files, 2 domains)

Members: `src/modules/presentation/document.tsx`,
`src/modules/public/page-builder.tsx`.
Mutual renderer entrypoints (`renderPresentation`, called at
`page-builder.tsx` line 482, inside a function; document.tsx line 155
recursion is internal). Request-time only. Disposition:
**retain-with-rationale**.

### R8 — LOW — Social dispatch pair (2 files, intra-domain)

Members: `src/modules/social/{provider-runtime,worker}.ts`.
`provider-runtime.ts` imports `ADAPTER_REGISTRY` from `worker.ts` (at line
317 — a mid-file import statement, hoisted by ESM; a style curiosity, not
an init hazard) and reads it only inside `socialProviderFor()` (lines
336–339). `worker.ts` defines the registry as an object literal of adapter
values at line 28; it does not call `socialProviderFor` at module scope.
Disposition: **retain-with-rationale**.

### R9 — LOW — Conversation composer pair (2 files, intra-domain)

Members: `src/modules/community/{conversation-composer,
message-attachments}.ts`. Mutual function calls at runtime; the back-edge
is an error class (`ConversationError`). Disposition:
**retain-with-rationale**.

Summary: **no SCC has demonstrated initialization impact; all 9 are
retain-with-rationale.** No high-risk cycle requires resolution in this
lane; the two sketched break points (R2, R4) are optional simplifications,
not fixes.

## 4. Type-only and generated relationships

Running Tarjan over the union graph (value + type-only edges) yields
**14 SCCs instead of 9** — the difference is entirely type-assisted and
has zero runtime meaning (type imports are erased):

- A merged 18-file SCC: type edges through
  `src/modules/presentation/contracts.ts` ↔ `src/modules/public/contracts.ts`
  / `page-builder.tsx` / `presentation/themes/components.tsx` stitch the
  media/collaboration SCC (R2) and the rendering pair (R7) into one
  on-paper component. These same files also form one of only two SCCs in
  the type-only graph alone.
- Five small type-assisted pairs/trios, each one value edge + one type
  edge back: `email/{delivery,postmark}.ts`,
  `media/{contracts,transcript-validation}.ts`,
  `media/{MediaPicker,OpenMediaPanel}.tsx`,
  `monetization/{catalog,catalog-external,catalog-sponsorship}.ts`,
  `operations/{https-diagnosis,task-readiness}.ts`.
- `portability/{preflight,workflow}.ts`: the second pure type-graph SCC —
  `preflight.ts` imports `type PortableStore` from `workflow.ts` while
  `workflow.ts` value-imports `preflightPortableManifest` from
  `preflight.ts`. Acyclic in the value graph.

Generated relationships: `src/payload-types.ts` (generated, 19,521 lines)
participates in no SCC of any kind; it is a sink for type imports.
`src/migrations/index.ts` likewise is acyclic. No SCC member is a
generated file.
