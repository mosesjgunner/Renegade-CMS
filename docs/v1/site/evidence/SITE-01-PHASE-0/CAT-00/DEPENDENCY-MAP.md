# CAT-00 — Dependency Map (V1-SITE-01 Phase 0)

**Base:** `c6a90d36fca0befc836dd6d2c15c29d46741c210`. Companion to `BASELINE-LEDGER.md` in this directory.

---

## 1. Template-route inventory

Two different "template" layers exist at HEAD and must not be conflated:

### 1a. Theme template registry (per theme, generated in `makeTheme`, `src/modules/presentation/registry.tsx`)

Both registered themes (`neutral-starter`, `renegade-party`) carry the identical generated registry: one template per surface in `surfaces = ['page', 'article', 'home', 'archive', 'search', '404', 'layout']` (`registry.tsx:14`). Each template is `version: '1.0.0'`, `contentTypes: [surface]`, `fallbacks[surface] = surface` (identity fallback), and renders `slots.main` inside a `Fragment`.

| Route role (surface) | Slots                                              | Required slot                                   | Allowed components in `main`                                                                                                                                                | Required module                                 | Fallback when unavailable                                                                                                                                    |
| -------------------- | -------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `page`               | `main`                                             | yes                                             | `publisher.editorial` only                                                                                                                                                  | Presentation (core)                             | Identity fallback template (same surface); `resolveTheme` falls back to `neutral-starter` for unknown theme ids                                              |
| `article`            | `main`                                             | yes                                             | `publisher.editorial` only                                                                                                                                                  | Presentation + Editorial (`StarterArticleView`) | Same as above                                                                                                                                                |
| `home`               | `main`                                             | yes                                             | All `starterComponents`                                                                                                                                                     | Presentation (core)                             | Same as above                                                                                                                                                |
| `archive`            | `main`                                             | yes                                             | All `starterComponents`                                                                                                                                                     | Presentation (core)                             | Same as above                                                                                                                                                |
| `search`             | `main`                                             | yes                                             | All `starterComponents`                                                                                                                                                     | Presentation (core)                             | Same as above                                                                                                                                                |
| `404`                | `main`                                             | yes                                             | All `starterComponents`                                                                                                                                                     | Presentation (core)                             | Same as above                                                                                                                                                |
| `layout`             | `main` + `header`, `footer`, `announcement`, `cta` | `main` only; the four global slots are optional | `main`: all `starterComponents`; global slots: bounded subsets (`publisher.cta`, `publisher.rich-content`, `publisher.pattern`, + `publisher.newsletter-cta` in footer/cta) | Presentation (core)                             | Global regions default to `starter.shell` (`globalRegions: { header: 'starter.shell', footer: 'starter.shell' }`, rendered via `runtime.ts` `shellRegistry`) |

**Module-off behaviour at this layer:** there is no per-surface module switch in the theme registry itself — all 7 surfaces are core presentation and always resolve. Module dependence enters at the block and domain-adapter layers (§1b, §1c): a block whose backing module is off has no fallback renderer in the registry; the palette is derived from theme + template server-side, so unavailable components are simply not offered in the editor.

### 1b. Page-layout records (`page-layouts` collection, `src/collections/PageLayouts.ts`)

The editable layer Puck writes to. Fields: `surface` (select, required, default `page`), `slot` (select, required, default `main`), `themeId` (select generated from `themes`), `templateId` / `templateVersion` / `templateMode` (`inherited|explicit|detached`), `revision` / `publishedRevision` / `revisionHistory` / `publishedPresentation` (immutable published snapshot), unique index on `(site, path)`.

| Layout surface (role)        | Slots it can occupy                       | Required module     | Fallback when the module/record is off or absent                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page` — flexible page       | `main`                                    | Presentation (core) | Anonymous reads only ever see `status='published' + visibility='public'` layouts; an absent/unpublished layout means the path falls through to canonical content resolution in the catch-all route                                                                                                                                                |
| `global` — global region     | `header`, `footer`, `announcement`, `cta` | Presentation (core) | Theme's `starter.shell` global regions render instead (`registry.tsx` `globalRegions`, `runtime.ts` `shellRegistry`)                                                                                                                                                                                                                              |
| `template` — page template   | `main` (via `templateId`/`templateMode`)  | Presentation (core) | `templateMode: inherited` layouts follow the source template; `detached` layouts keep their own blocks; selection logic in `src/modules/presentation/selection.ts` resolves document-vs-template precedence with a `core-fallback` outcome — an unauthorized or incompatible candidate never hard-fails the page, it falls back to the core frame |
| `pattern` — reusable pattern | Any slot allowing `publisher.pattern`     | Presentation (core) | Pattern block renders its referenced layout's blocks; a missing pattern target leaves the referencing slot without that section (no error surface in the registry)                                                                                                                                                                                |

### 1c. Domain template adapters (`src/modules/presentation/domain-templates.ts`)

Content-type → renderer routing used by template composition. `adapterForContentType` returns the registered adapter, or the generic fallback adapter for any unregistered key.

| Content-type key                                              | Surface   | Renderer id                    | Status       | Required module              | Fallback when module is off / key unregistered                                                                                                |
| ------------------------------------------------------------- | --------- | ------------------------------ | ------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `article`                                                     | `article` | `editorial.article-view`       | registered   | Editorial                    | — (registered)                                                                                                                                |
| `page`                                                        | `page`    | `presentation.layout`          | registered   | Presentation (core)          | — (registered)                                                                                                                                |
| `directory`                                                   | `page`    | `public.hierarchy-view`        | registered   | Public hierarchy (`/browse`) | — (registered)                                                                                                                                |
| `product`                                                     | `page`    | `commerce.product-detail`      | registered   | Commerce                     | Adapter notes keep pricing/entitlement/purchase in the commerce domain; if commerce is off there is no presentation-layer substitute renderer |
| `profile`                                                     | `page`    | `community.member-profile`     | registered   | Community                    | Privacy/relationship behaviour stays in the community domain                                                                                  |
| `podcast`                                                     | `page`    | `media.podcast-show`           | registered   | Media                        | Episode media/feed behaviour stays in the media domain                                                                                        |
| _(any other key, incl. `book`, `video`, `event`, `campaign`)_ | `page`    | `presentation.generic-content` | **fallback** | Presentation (core)          | This **is** the fallback: page frame + generic content renderer + `main` slot, per the adapter's own notes, "until one is registered"         |

All adapters declare `requiredSlots: ['main']`.

### 1d. Public routes consuming the above

| Route                                                                      | Consumes                                                                                                                                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/(frontend)/page.tsx` (homepage)                                   | `homepageSelection` on the `site-settings` global (`default` feed / `page` content / `layout` page-layout); `PresentationSurface` with `surface="home"`; published layouts via `public-queries.ts` |
| `src/app/(frontend)/[...path]/page.tsx` (semantic catch-all)               | Published page-layouts by canonical path + canonical content (articles/books/events/products/…), redirect resolution, discovery metadata                                                           |
| `src/app/(frontend)/articles/page.tsx`, `search/page.tsx`, `not-found.tsx` | `PresentationSurface` with `archive` / `search` / `404` surfaces                                                                                                                                   |
| `src/app/(frontend)/layout.tsx`                                            | `resolveTheme` for the request; shell + navigation                                                                                                                                                 |

---

## 2. Surface-to-surface dependencies

```
site-settings global (themeId select, homepageSelection)
        │  options generated from
        ▼
registry.tsx ── themes / validateManifest / resolveTheme / resolveTemplate
        ▲ built from                │ consumed by
themes/legacy.ts (legacyThemes)     ├─► Surface.tsx / document.tsx / runtime.ts ─► public routes (page, [...path], articles, search, not-found)
        │                           ├─► VisualEditor.tsx + puck-adapter.ts ─► BuilderShell ─► /builder/[id]
packages.ts (discoverThemes,        ├─► compatibility.ts ─► api/admin/themes route
  validatePackage, migrateTokens)   └─► lifecycle.ts (changeTheme, previews) ─► api/admin/themes route ─► ThemeCenter.tsx
        ▲ token validation                   ▲ also called by
tokens.ts (validateTokens, tokenStyle) ──────┴─ api/admin/starters route (createThemePreview)

starters/definitions.ts (starterDefinitions, 2 starters)
        │ installed by
starters/service.ts (installStarter / plan / upgrade / rollback)
        ├─► called by api/admin/starters route
        └─► called by operations/onboarding.ts (journaled recipe) ─► /setup + /guided-setup
starters/provenance.ts (checksums) ─► guards service.ts refresh/upgrade safety
public/page-builder.tsx (starterRecipes ×7, guidedRecipes ×8) ─► /guided-setup goal→recipe flow, previewRecipe

portability/legacy-migration/wordpress-theme.ts (convertWordpressTheme)
        └─► NO production caller (tests only) ──✗──► wordpress-theme-apply.ts (stage/rollback)
                                                        └─► NO importer in src/ at all
        Converted tokens are staged as review records only; they never reach
        tokens.ts validation-for-activation, lifecycle.ts, or the registry.
        (The native conversion-review gate on layouts — ConversionReviewPanel +
        api/layouts/[id]/conversion-review — is wired and blocks publishing;
        it reviews converted content blocks, not converted themes.)
```

Key dependency facts:

- **Single registry, single editor, single renderer.** One `themes` registry, one Puck registry (palette derived server-side), one presentation renderer family (`Surface`/`document`/`runtime`). The conversion path does **not** currently flow through any of them in production (see diagram) — that is the CAT-01 seam: the contract exists, the conversion side is not yet a live consumer.
- **Starters depend on the theme lifecycle** (starter preview calls `createThemePreview`) and on provenance checksums for safe refresh; onboarding depends on the starter service, not vice versa.
- **Theme switching depends on packages + compatibility:** `changeTheme` ← `discoverThemes` (packages.ts) + `validateTokens` (tokens.ts); the admin route runs `preflightSiteCompatibility` (compatibility.ts) before change.
- **`site-settings` is a singleton global.** Every per-site behaviour above rides that global plus by-site JSON maps — a hard constraint for CAT-02/CAT-04 design.

---

## 3. UX / PERF / HARD evidence reconciliation

What the already-merged programs proved about the presentation/builder/theme surfaces, cited by evidence path. **UX-15, UX-16 and UX-17 are open** (UX-16 requires real human participants; UX-17 is independent acceptance on the frozen candidate, last). UX is **not** complete; no statement in CAT-00 treats it as complete.

### UX program (`docs/v1/ux/`)

| Evidence                                                                    | What it proves about these surfaces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/v1/ux/UX-SURFACE-INVENTORY.csv` rows S022/S023/S116                   | The builder is inventoried as a floor presentation surface: `/builder/[id]` (staff-admin page, operator check), `/builder/[id]/preview` (404 via `notFound()` + `checkOperatorRecordAccess` gate), and the Puck builder (`VisualEditor` + `puck-adapter` + `BuilderShell`) mapped to areas 9 (visual page builder) and 8 (theme engine), owned by UX-07.                                                                                                                                                                                                     |
| `docs/v1/ux/UX-SURFACE-INVENTORY.csv` row S134                              | Theme Center inventoried as an admin-only interactive surface (`ThemeCenter.tsx` + Design System primitives), owned by UX-05.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `docs/v1/ux/UX-LEDGER.md` rows for areas 8/9                                | Theme engine and visual page builder graded **PASS but STATIC-ONLY** evidence under UX-07 — code-complete, evidence graded conservatively; not browser/human-proofed. UX-07 itself has **no dedicated evidence directory** under `docs/v1/ux/evidence/` (dirs present: UX-00, 01, 02, 03, 05, 06, 08–14, UX-FIX-01) — its record lives in the ledger/inventory/matrix files.                                                                                                                                                                                 |
| `docs/v1/ux/evidence/UX-14/public-accessibility.md`                         | UX-14 directly exercised the public shell of both bundled themes: mobile disclosure menu (keyboard path, Escape focus restore), skip link, contrast fixes for article date/discussion text **in the two bundled themes**, axe runs on the header, 320 CSS px reflow, reduced-motion, route sample incl. home/article/archive/search/store/cart/checkout. Explicitly does **not** establish WCAG conformance for arbitrary content or third-party themes; manual screen-reader/device evidence still outstanding (that residue belongs to the open UX lanes). |
| `docs/v1/ux/evidence/UX-02/` (first run) + `UX-CRITICAL-TASKS-AND-GOALS.md` | First-run/setup journey evidence covering the `/setup` wizard the starter flow builds on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Accessibility policy                                                        | WCAG 2.2 AA adopted with V1-UX-01 (reconciliation C104) — the policy CAT-G04 measures against; it exists, the human-participant proof (UX-16) does not yet.                                                                                                                                                                                                                                                                                                                                                                                                  |

### PERF program (`docs/v1/perf/evidence/PERF-00…PERF-05` merged; PERF-06 in flight, not in this base)

| Evidence                                                                      | Relevance to these surfaces                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/v1/perf/evidence/PERF-01/RESULT.md`                                     | Dead-code/dependency scan explicitly **keeps** theme packaging and dynamic presentation surfaces as live entry points ("theme files … are not ordinary import-only trees"); its candidates are configuration-sensitive, not deletion authority. PERF-01 did not remove or alter any presentation surface. |
| `docs/v1/perf/evidence/PERF-04/RESULT.md`                                     | Access/freshness fan-out includes a `host-theme` leg among its verified surfaces (theme resolution under the request-dedupe work).                                                                                                                                                                        |
| `docs/v1/perf/evidence/PERF-02/RESULT.md` (per reconciliation C79)            | Verified the Lean profile is an exact subsequence of the full profile — the module-off behaviour the template inventory in §1 relies on degrades by omission, not by alternate code paths.                                                                                                                |
| `docs/presentation/evidence/performance-baseline.json` (pre-V1 PRE programme) | Earlier presentation performance baseline; superseded in method by the PERF programme.                                                                                                                                                                                                                    |
| Budget status                                                                 | PERF budgets exist but are **provisional pending owner ratification** (PERF-00 package; reconciliation C100/C103). CAT-00 records measurements against them as provisional; it claims no budget PASS.                                                                                                     |

### HARD program (`docs/v1/hard/evidence/HARD-00…HARD-04` merged; HARD-05 in PR #237, not in this base)

| Evidence                                                                                                    | Relevance to these surfaces                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/v1/hard/evidence/HARD-00…HARD-04/`                                                                    | The permission/site-boundary/rollback gates CAT-G06 cites are delivered here in general form: the themes admin route's owner-only + operator-grant + same-origin checks (§2.6 of the ledger) are an instance of this programme's access model, not a presentation-local invention.                                                                               |
| `docs/v1/hard/evidence/HARD-02/RESULT.md`                                                                   | Credential/keyring hardening across builders and providers; its "builder" references are env/config builders (e.g. enterprise IdP), **not** the Puck page builder — recorded here to prevent a false cross-reference. No HARD evidence directly exercises theme switching or the Puck registry; those rely on the PRE programme tests named in the ledger §2.10. |
| Pre-V1 presentation programme (`docs/presentation/PRE-00…06`, `docs/presentation/evidence/a11y-audit.json`) | The direct ancestor evidence for theme lifecycle (PRE-01), visual editor (PRE-03), reusable composition (PRE-04), legacy migration (PRE-05) and the presentation pass gate (PRE-06) — still the deepest evidence these surfaces have.                                                                                                                            |

### Reconciliation bottom line

- Presentation/builder/theme surfaces are **code-complete and test-covered** (PRE programme + unit/integration/browser tests), **UX-baselined at STATIC-ONLY grade** (UX-07), **public-shell accessibility-reviewed** (UX-14, with manual residue open), and **not yet human-proofed** (UX-16 open) or **independently accepted** (UX-17 open).
- Nothing in PERF/HARD evidence contradicts the baseline in `BASELINE-LEDGER.md`; nothing in it upgrades the catalog counts or closes the conversion-wiring gaps (G2/G3).
