# PERF-07 — Scope, verified claims, ranked findings, implementation

Plan: `v1-performance-master-plan-adopted-2026-12-05.md`, PERF-07
(§"PERF-07 — JavaScript bundles and lazy loading"). Tree `45c499e`.
Workflow: inventory (INVENTORY.md) → verify inherited claims → rank →
smallest defensible implementation. Measurement status up front:
route-level bundle attribution from a production build is **NOT RUN**
on this rig — the lane's single solo build attempt died at the
optimization phase (BENCH.md). Every claim below is marked with the
evidence class that supports it: source-level import-graph proof, or
build-output measurement (NOT RUN).

## 1. Lane scope and invariants (from the plan)

**In scope:** route-level bundle attribution with the installed
Next.js/Turbopack tooling (compressed transfer and decoded sizes
recorded separately; initial vs interaction-loaded tracked per route);
extending the presentation bundle gate across public home, article,
shop, public community, login, admin shell, builder, media studio and
other applicable routes; isolating Puck, Monaco, HLS.js, Yjs,
editor-only Lexical and other heavy dependencies to authorized
surfaces (distinguishing legitimate public playback needs from
leakage); reviewing barrel imports, server-only modules, shared
providers, duplicate library versions and dynamic-import boundaries;
disabled modules not exposing UI/routes; lazy features loading on
demand with graceful chunk-failure handling.

**Acceptance (plan):** zero confirmed editor/admin-only bundle leakage
onto ordinary public routes; route-specific compressed-JS budgets or
ratcheted exceptions; no server secrets/modules in client code;
required lazy features load and remain accessible; cold/warm
navigation and failure/retry tested. Route size is never inferred from
all static chunks on disk.

**Invariants:** budgets remain PROVISIONAL (owner has not ratified the
PERF budget package) — measured values are reported, never claimed as
budget PASSes. No behavior change to any route's rendering, data, or
authorization semantics in this lane.

## 2. Inherited claims — verified

| #   | Claim                                                                                       | Verdict                                                          | Evidence                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | The existing presentation gate covers only the canonical public route and the builder route | **CONFIRMED**                                                    | `scripts/verify-presentation-bundles.mjs` at base: 25 lines, two hard-coded manifest paths                                                                                                                                                                     |
| C2  | Puck reaches only the builder route                                                         | **CONFIRMED at source level**; build-output confirmation NOT RUN | INVENTORY §1: the import chain `VisualEditor ← BuilderShell ← builder/[id]/page.tsx` is single-path and exhaustive; manifest confirmation is the extended gate's job, awaiting a full build                                                                    |
| C3  | Monaco / Yjs are first-party browser dependencies that may leak                             | **REFUTED**                                                      | INVENTORY §2: zero import sites in `src/`; both are root pins deduping `@payloadcms/ui` / `@payloadcms/richtext-lexical` transitives into the Payload admin surface only                                                                                       |
| C4  | HLS.js is bundled into public routes                                                        | **REFUTED as stated**                                            | INVENTORY §3: the only import is a dynamic `import('hls.js')` in `RoomView.tsx` — interaction-loaded on the one surface with a legitimate playback need                                                                                                        |
| C5  | The Lexical editor ships to public readers                                                  | **REFUTED**                                                      | INVENTORY §1: `@payloadcms/richtext-lexical` is imported only by server-side Payload config/collections; no `@lexical/*` or richtext-lexical import exists in any public module. ('payload-lexical' strings elsewhere are a data-format name, not the library) |
| C6  | Route-level sizes can be measured on this rig                                               | **NOT RUN**                                                      | BENCH.md: one solo `next build` died silently at "Creating an optimized production build …" — the documented OOM signature on this VM; partial output discarded, never measured from                                                                           |

## 3. Findings, ranked

| Rank | Finding                                                                                                                                                                  | Impact                                                                      | Disposition                                                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | The bundle gate watched 2 routes out of ~110 page surfaces; any future editor-code leak into home/article/shop/community/login/admin/studio routes would ship silently   | High — the plan's acceptance is a standing guarantee, not a one-time check  | **Implemented:** gate rewritten to discover every client-reference manifest, classify routes (public / app / builder / builder-preview / rooms / payload-admin), and enforce per-class forbidden/required library rules via manifest markers + chunk fingerprints                                                                        |
| F2   | No route budgets or ratchet existed for initial JS                                                                                                                       | Med — sizes can grow unnoticed once measured                                | **Mechanism implemented; values NOT RUN:** gate reports per-manifest raw + gzip sizes and enforces budgets from `scripts/presentation-bundle-budgets.json` where set; all values ship null because no valid build exists to measure from (BENCH.md). Populating them from the first full build is filed forward with the exact procedure |
| F3   | Chunk-load failures strand users: the only error boundary's `reset()` re-renders against the same stale document, so a post-deploy chunk miss can never recover by retry | Med — every deployment creates the stale-page window                        | **Implemented:** `(frontend)/error.tsx` detects chunk-load errors, performs one session-guarded full reload, and its manual retry also reloads for chunk failures; ordinary errors keep the existing reset behavior and identical UI copy                                                                                                |
| F4   | Disabled modules: collections/APIs are registry-gated, but module page shells are not module-gated (INVENTORY §6)                                                        | Low for bundles (surfaces are isolated routes); a product-behavior question | **Filed forward, not changed:** gating page UI by profile is a product decision with UX consequences (dead links vs hidden routes), outside a bundle lane's smallest defensible scope. No ordinary-public-route exposure exists either way                                                                                               |
| F5   | `src/modules/telecom/index.ts` barrel re-exports all server services via `export *`                                                                                      | Latent only                                                                 | **Recorded, not changed:** the barrel has zero importers in `src/`; all consumption is deep-path. No client reachability exists to fix                                                                                                                                                                                                   |
| F6   | PERF-06's filed-forward data-layer items (depth-2 presentation bundle / author-member resolution; serial candidate-probe chain)                                          | n/a                                                                         | **Out of scope** per the lane brief — database loader call counts, not JavaScript bundles; they remain filed forward for a data-layer lane                                                                                                                                                                                               |

## 4. Implementation (smallest defensible)

1. **`scripts/verify-presentation-bundles.mjs` — rewritten as a
   route-table gate.** Discovers all `(page|layout)_client-reference-manifest.js`
   files under `.next/server/app`; classifies each route
   (`classifyRoute`); detects the five heavy libraries by manifest
   module markers plus chunk-content fingerprints (HLS requires two
   distinct string-enum fingerprints so one stray literal cannot
   convict a route); enforces `FORBIDDEN_BY_CLASS` /
   `REQUIRED_BY_CLASS` (builder must carry Puck — the original gate's
   positive check, preserved); sums each manifest's unique referenced
   JS chunks into raw (decoded) and gzip (compressed-transfer
   estimate) sizes and enforces budgets where set. Pure logic is
   exported for tests, following the PERF-02 script pattern; CLI
   behavior (exit 0/1, run from repo root after a build) is unchanged,
   and `npm run verify:presentation-bundles` still works.
2. **`scripts/presentation-bundle-budgets.json` — new.** Budget
   structure (per-class + per-route overrides) with all values null
   and the ratchet rule written into the file: populate from the
   first full build's gate report, shrink deliberately, never raise
   silently. (PERF budgets are the owner's to ratify; this file is
   the mechanism, not a ratification.)
3. **`src/app/(frontend)/error.tsx` — chunk-failure recovery (F3).**
   Exported `isChunkLoadError` detector (webpack/Turbopack chunk
   error shapes); one automatic full reload guarded by a
   `sessionStorage` flag; manual retry reloads for chunk failures,
   resets otherwise. UI copy and styling unchanged.
4. **Tests.** `tests/unit/perf07-bundle-gate.test.ts` (13 tests)
   exercises the gate against synthetic `.next` fixture trees —
   classification, marker/fingerprint detection, per-class rules,
   budget resolution/enforcement, missing-chunk and missing-builder
   failures, and the CLI exit contract.
   `tests/unit/perf07-chunk-recovery.test.ts` (2 tests) pins the
   chunk-error detector's positive and negative cases.

**Explicitly NOT done, with reasons:**

- No isolation code changes: the source audit confirms zero leakage
  to fix (C2–C5). Inventing refactors against a clean audit would be
  churn, not engineering.
- No dependency removals: Monaco/Yjs root entries are load-bearing
  version pins for Payload's transitive stack (INVENTORY §2).
- No numeric budgets: there is no honest number to write without a
  completed build (C6). Null-with-mechanism beats fabricated precision.
- No wiring of the gate into `verify:release`/CI in this lane: CI
  builds in a clean clone and the gate needs that build's `.next`;
  adding it to `verify-clean-clone.mjs` is a one-line follow-up once
  budgets are populated — filed forward so the sequencing is explicit
  rather than smuggled.
