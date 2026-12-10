# CAT-01 — Result

**Packet:** V1-07.CAT-01, Shared theme & component contract (freeze).
**Base:** `c6a90d36fca0befc836dd6d2c15c29d46741c210`, branch `v1-site-01-phase-0`,
worktree `~/workspace/v1-site-01-tree`. Nothing committed, nothing pushed.
**Disposition applied:** reconciliation FIRE WITH CORRECTIONS — freeze + conformance
fixtures over the existing contract (no design, no schema extension); MIG is the freeze
counterparty but SITE does not gate on MIG delivery; CAT-G09 re-scoped to a joint
integration check.

## Per-requirement status

| #   | Requirement (addendum §3, CAT-01)                                                                     | Status                                                  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Freeze the existing versioned theme-manifest + component/token contract                               | **PASS**                                                | CONTRACT-FREEZE.md §§1–13, every element cited to file/symbol at `c6a90d3` and re-verified in code at HEAD                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2   | Theme identity/version defined                                                                        | **PASS**                                                | Freeze §1 — `ThemeManifest`/`LegacyThemeManifest`, `registry.tsx`, `theme-packages/` (3 packages)                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3   | Compatibility semantics                                                                               | **PASS**                                                | Freeze §2 — `lifecycle.ts` `preflight`, `compatibility.ts` `preflightSiteCompatibility`, `selection.ts`                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4   | Required modules                                                                                      | **PASS** (as-found)                                     | Freeze §3 — no per-theme required-modules field exists; frozen mechanism is manifest/component `capabilities` + the installation module registry (`module-registry.ts`) + `*Unavailable` hydration reasons. No field invented                                                                                                                                                                                                                                                                                    |
| 5   | Route roles                                                                                           | **PASS**                                                | Freeze §4 — renderer surfaces `page\|article\|home\|archive\|search\|404\|layout`; layout-record surfaces `page\|global\|template\|pattern`; slots incl. header/footer                                                                                                                                                                                                                                                                                                                                           |
| 6   | Token schema                                                                                          | **PASS**                                                | Freeze §5 — `ThemeTokens` + manifest `tokenSchema`; `tokens.ts` `validateTokens` incl. contrast gates                                                                                                                                                                                                                                                                                                                                                                                                            |
| 7   | Layout references                                                                                     | **PASS**                                                | Freeze §6 — `PresentationDocument`/`PageLayout` IR, `page-layouts` revision/publishedRevision/revisionHistory, immutable `publishedPresentation` snapshots, stable block/content references                                                                                                                                                                                                                                                                                                                      |
| 8   | Component versions & typed allowlist                                                                  | **PASS**                                                | Freeze §7 — `ComponentDefinition`, per-slot allowlists enforced at save and render; Puck palette derived server-side (`paletteFor`), cannot be expanded client-side                                                                                                                                                                                                                                                                                                                                              |
| 9   | Asset ownership                                                                                       | **PASS**                                                | Freeze §8 — package asset sha256 pinning (`packages.ts`), `public/starter-assets/` + starter provenance/checksum rules (`starters/provenance.ts`)                                                                                                                                                                                                                                                                                                                                                                |
| 10  | Responsive rules                                                                                      | **PASS**                                                | Freeze §10 — registered policy `core-responsive-v1` only (`RESPONSIVE_POLICIES`), breakpoints mobile <768 / tablet 768–1279 / desktop ≥1280 (`responsive.tsx`); packages may name a policy id, never raw CSS                                                                                                                                                                                                                                                                                                     |
| 11  | Migration/rollback semantics                                                                          | **PASS**                                                | Freeze §9 — `migratePresentation`, `migrateTokens` (1.0.0→1.1.0 shipped step), `changeTheme` draft/activate/rollback + preview tokens, layout rollback route, starter refresh-safety                                                                                                                                                                                                                                                                                                                             |
| 12  | Unknown/missing component or module fails visibly and safely                                          | **PASS — already true in code; NO product-code change** | Freeze §11 — `validateLayout` preserves unknown/version-mismatched blocks verbatim in `unknownBlocks` with the single non-fatal error class `Unavailable component preserved:`; `renderPresentation` renders a visible `data-unavailable-component` section; unresolved dependencies render explicit `*Unavailable` reasons. Pinned by the new fixtures below. Hard-failure cases (version mismatch at the document level, missing required slot) throw with the original preserved — stated as-is in the freeze |
| 13  | Converter output targets the same contract; documented                                                | **PASS**                                                | Freeze §12 — `wordpress-theme.ts` converts through `validateTokens` into the same `LayoutBlock` IR; `wordpress-theme-apply.ts` stages draft layouts with per-region accounting (`unaccounted = 0`)                                                                                                                                                                                                                                                                                                               |
| 14  | Open obligations G2 / G3 stated, not fixed                                                            | **PASS**                                                | Freeze §12 — **G2:** converter has zero production callers (grep over `src/` at HEAD: only tests reference `convertWordpressTheme`/`stageWordpressThemeConversion`). **G3:** converted-theme token activation is not wired into the native lifecycle. Both recorded as obligations on the joint seam                                                                                                                                                                                                             |
| 15  | No arbitrary JS/PHP, duplicate theme engine, second Puck registry, or second content store introduced | **PASS**                                                | Nothing built; freeze §1/§7 record the existing prohibitions (data-only packages, single registry/adapter)                                                                                                                                                                                                                                                                                                                                                                                                       |
| 16  | Conformance fixtures + adapter tests supplied                                                         | **PASS**                                                | See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 17  | Counterparty handling                                                                                 | **PASS**                                                | COUNTERPARTY.md — SITE side complete and signable; MIG side **PENDING COUNTERPARTY**; no joint freeze claimed; CAT-G09 recorded as a joint integration check, not a SITE release gate                                                                                                                                                                                                                                                                                                                            |

## What was frozen

CONTRACT-FREEZE.md freezes, at `c6a90d3` and with a recorded-revision rule for any
later change: theme identity & version (manifest + 3 versioned packages), both
compatibility preflights, the as-found required-modules mechanism, route roles
(surfaces + slots), both token layers, the layout IR and its snapshot publishing,
component versions and the server-derived typed allowlist, asset ownership and
starter provenance, migration/rollback semantics, the registered responsive policy,
the failure semantics exactly as implemented, and the converter's targeting of the
same contract with obligations G2/G3 stated.

## Fixtures / tests added

- **Added:** `tests/unit/cat-01-contract-freeze.test.ts` (10 tests) —
  shipped-package manifest acceptance (all 3 packages, via `validatePackage` on the
  on-disk `theme.json` files + `discoverThemes`); rejection of a manifest with any
  required field missing (all 8 keys) and of unknown keys; `validateManifest`
  acceptance of both registered themes and rejection of missing identity/integrity;
  token acceptance for every shipped package incl. migration tokens; token rejection
  (unknown key, bad value, contrast-gate violation, non-object); the 1.0.0 → 1.1.0
  token migration (result, idempotence, unknown-source rejection); unknown-component
  behavior per the frozen semantics (verbatim preservation in `unknownBlocks`,
  non-fatal publish, visible `data-unavailable-component` render); version-mismatch
  treated identically; palette allowlist pinning for the layout header slot.
- **Run results** (vitest 3.2.7, node_modules symlinked from the same-base
  `v1-perf-06-tree`; heavy gate checked first — PERF-06 DONE, no overlapping run):
  - `cat-01-contract-freeze.test.ts` — **10/10 PASS**
  - Adjacent: `pre-00-presentation.test.tsx` 8/8, `pre-01-themes.test.ts` 15/15,
    `pre-03-visual-editor.test.ts` 4/4, `pre-04-reusable-composition.test.ts` 17/17,
    `rc404-wordpress-theme.test.ts` 9/9 — **all PASS** (63/63 total across the two runs)
- Prettier 3.6.2 (repo-pinned) applied to every file written.

## Product-code changes

**None.** Pinning the frozen behaviors showed the code already meets the packet's
stated contract for unknown/missing components and unresolved module-backed
dependencies (visible + safe, data preserved), so the conditional minimal fix was not
triggered. No typecheck was run (no product code touched).

## Counterparty status (plain)

The SITE/Harbor side of the freeze is complete and signable. The MIG/Jailbreak side
(the dots, under the owner's separate direction) is **PENDING COUNTERPARTY** — no
signature, and **no joint freeze has happened**. CAT-01's SITE deliverable does not
wait on it; CAT-G09 will be executed later as a joint integration check, not as a
SITE release gate.

## NOT RUN

- Full unit suite, integration tests, browser tests, typecheck — out of scope for a
  docs + unit-fixture packet with zero product-code changes; the scoped presentation
  suites above are the adjacent coverage. Integration tests were not needed (no DB
  surface touched).
