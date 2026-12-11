# CAT-01 — Shared Theme & Component Contract: FREEZE

**Packet:** V1-07.CAT-01 (Addendum R2 §3), disposition per the SITE-01 reconciliation
(2026-12-09): **FIRE WITH CORRECTIONS** — the contract already exists; this document is a
freeze plus conformance fixtures, not a design. Canonical schemas are reused as found;
nothing here extends them.

**Base:** `c6a90d36fca0befc836dd6d2c15c29d46741c210` (GitHub main, fetched 2026-12-09).
**Verified at:** the lane worktree `v1-site-01-phase-0` at that exact HEAD; every element
below was re-read in code at HEAD, not copied from the reconciliation or the code audit.

## Freeze statement

> This document freezes the shared theme & component contract **as it exists in code at
> `c6a90d3`**. The frozen contract is the code cited below, not this prose: where prose and
> code disagree, the code at the base SHA governs. **Any change to a cited schema,
> validator, registry, lifecycle, or failure behavior after this freeze requires a recorded
> contract revision** (a new section in this file naming the change, the reason, and the
> new base), agreed by both counterparties (see COUNTERPARTY.md). Silent drift is a
> contract breach, not an implementation detail.

Scope of the freeze: theme identity/version, compatibility semantics, required modules,
route roles, token schema, layout references, component versions & the typed allowlist,
asset ownership, responsive rules, migration/rollback semantics, failure semantics, and
the converter's targeting of this same contract. Out of scope: any new theme family,
starter, or builder capability (CAT-02+), and converter wiring (MIG's side; §12 records
the open obligations without fixing them).

---

## 1. Theme identity & version

- The in-code manifest type is `ThemeManifest`
  (`src/modules/presentation/contracts.ts`), built over `LegacyThemeManifest`
  (`src/modules/public/contracts.ts`, `THEME_CONTRACT_VERSION = 1`). Identity fields:
  `id` (must match `/^[a-z][a-z0-9-]*$/`), `label`, `description`, semver `version`,
  `contractVersion: 1`, `compatibility: { min, max }` (both must bracket 1), and
  `integrity: { source: 'bundled', release }`.
- The registry is `src/modules/presentation/registry.tsx`: `themes` (frozen,
  deep-frozen via `freeze()`), `resolveTheme(id)` (unknown ids fall back to
  `neutral-starter`; the resolved manifest is re-validated on every resolve),
  `validateManifest(theme)` (throws on identity, compatibility, integrity, token,
  asset, component, template, or fallback violations), `resolveTemplate(theme, surface,
requested)` (incompatible/unknown template requests fall back to the surface fallback).
- Exactly **two bundled themes** exist at the base: `neutral-starter` and
  `renegade-party`, defined in `src/modules/presentation/themes/legacy.ts`
  (`legacyThemes`) and wrapped by `makeTheme` in `registry.tsx` with `version: '1.0.0'`,
  `renegade: '^1.0.0'` (checked against `RENEGADE_PRESENTATION_VERSION = '1.0.0'`,
  `contracts.ts`), `capabilities: ['public-rendering', 'layout']`, the token schema (§5),
  the component registry (§7), a per-surface template registry (§4), fallbacks for every
  surface, and `globalRegions: { header: 'starter.shell', footer: 'starter.shell' }`
  (the only legal values; `runtime.ts` `shellRegistry` maps `starter.shell` to
  `StarterShell`).
- On-disk versioned packages live in `theme-packages/` and are the installable form:
  `neutral-starter-1.0.0/theme.json`, `neutral-starter-1.1.0/theme.json`,
  `renegade-party-1.0.0/theme.json`. Package schema is `LocalTheme`, validated by
  `validatePackage` in `src/modules/presentation/packages.ts`: exactly the keys
  `id, version, label, renegade, renderer, tokens, assets, migrations` plus the optional
  declarative keys `responsivePolicy, templateDefaults, componentVariants` — **unknown
  keys are rejected** ("executable configuration is forbidden"). `renderer` must be a key
  of the in-code `themes` registry: a package carries **no code**, only a renderer name,
  tokens, inert assets, and token migrations.
- Package discovery is `discoverThemes` (`packages.ts`): real directories only (no
  symlinks), `theme.json` ≤ 64 KB, no undeclared files, every declared asset's sha256
  verified against disk, duplicate `id@version` refused, and a per-package sha256
  `digest` of the manifest bytes that the lifecycle pins (§9).

## 2. Compatibility semantics

Two preflights, both frozen:

- **Package preflight** — `preflight(configuration, installed)` in
  `src/modules/presentation/lifecycle.ts`: the candidate `Configuration`
  (`{ id, version, digest, renderer, tokens }`) must match an installed package that is
  compatible (`satisfies(RENEGADE_PRESENTATION_VERSION, package.renegade)`), error-free,
  and digest-identical to what is on disk; its tokens must pass `validateTokens`; the
  renderer manifest must pass `validateManifest`; and **every registered template is
  render-exercised** before commit. Any failure throws and nothing is committed.
- **Site preflight** — `preflightSiteCompatibility(payload, siteId, configuration,
installed)` in `src/modules/presentation/compatibility.ts`: inventories the site's
  actual published `page-layouts` (published pages, global regions, templates, patterns,
  linked pattern instances) and checks them against the candidate renderer. Blockers:
  a required template slot missing from published output; a canonical domain block
  (from `domain-templates.ts` adapters) unregistered or version-mismatched in the
  candidate; declared assets not the verified digest-pinned set. Warnings (ride along
  in the report, never silent): any other unregistered/version-mismatched block,
  missing/unpublished linked patterns, unreadable published blocks. Activation routes
  refuse candidates with blockers.
- Selection-level compatibility: `validateThemeReference` / `selectTheme` /
  `activateTheme` in `src/modules/presentation/selection.ts` — a `ThemeSelection`
  (`version: 1`, per-site, revisioned) may only activate a reference whose id exists in
  `themes` and whose version equals the registered manifest version; activation is a
  compare-and-swap on the selection revision (`ThemeSelectionStore`).

## 3. Required modules

The contract has **no per-theme "required modules" declaration field**, and this freeze
does not invent one. What exists at the base, and is frozen as the mechanism:

- A theme declares what it _provides_, not what it requires: manifest
  `capabilities: ['public-rendering', 'layout']` (`registry.tsx` `makeTheme`), and each
  component declares `permissions` and `capabilities` (`ComponentDefinition` in
  `src/modules/public/page-builder.tsx`). Every shipped component at the base declares
  `permissions: ['layout:edit']` and `capabilities: []`
  (`src/modules/presentation/themes/components.tsx`).
- Product modules are installation-level, not theme-level: the progressive module
  registry `src/modules/module-registry.ts` decides which Payload collections an
  install registers (lean floor by default; optional modules — `events`, `forms`,
  `commerce`, etc. — enabled via `RENEGADE_MODULES`). Presentation never gates a theme
  on a module.
- What happens when a backing module/collection is off or a block's dependency cannot
  be resolved: the render pipeline resolves dependencies server-side before rendering
  (`src/modules/presentation/public-queries.ts`); an unresolvable dependency yields an
  explicit `*Unavailable` reason on the block (`galleryUnavailable`, `formUnavailable`,
  `embedUnavailable`, `patternUnavailable`) and the block renders that reason — never
  invented content (contract comment in `contracts.ts`, "Server-hydrated composition
  props (S2-06)"). Content-query blocks bind only the bounded collection set
  `content | events | albums | discussions` (`ContentQueryValue`,
  `page-builder.tsx`), validated by `validateLayout`.

## 4. Route roles (surfaces & slots)

Two related vocabularies, both frozen:

- **Renderer surfaces** (`Surface`, `contracts.ts`):
  `page | article | home | archive | search | 404 | layout`. Every theme's
  `templateRegistry` carries one template per surface, each with `contentTypes`,
  slots, and a `render`; `fallbacks` maps every surface to a template whose
  `contentTypes` include it (enforced by `validateManifest`).
- **Layout-record surfaces** (`LayoutSurface`, `page-builder.tsx`; `surface` select on
  the `page-layouts` collection, `src/collections/PageLayouts.ts`):
  `page | global | template | pattern`.
- **Slots** (`ThemeSlot`, `src/modules/public/contracts.ts`):
  `announcement | header | navigation | main | aside | related-content | footer | cta`.
  Layout records edit a subset (`LayoutSlot`: `main | header | footer | announcement |
cta`). Rules enforced by `validateLayout` (`page-builder.tsx`): a `global` record
  must target `header | footer | announcement | cta`; `page`/`template` records edit
  `main` only; patterns may target any slot. In the `layout` template, `main` is
  required and `header`/`footer`/`announcement`/`cta` are optional with their own
  allowed-component lists (`registry.tsx`). Global regions (header/footer) resolve to
  the theme's `globalRegions` shell component (`starter.shell`).

## 5. Token schema

Two token layers, both frozen:

- **Manifest tokens** (`ThemeTokens`, `src/modules/public/contracts.ts`): `color`
  (`canvas, surface, ink, muted, accent, focus` — `#rrggbb`), `typography`
  (`display`, `body`, `scale: sm|base|lg|xl` lengths), `spacing`
  (`compact|normal|relaxed` lengths), `direction.rtlSupported: boolean`.
  `validateManifest` enforces the manifest `tokenSchema` map
  (`'color.*': 'color'`, `'typography.display'/'typography.body': 'font'`,
  `'typography.scale.*'/'spacing.*': 'length'`, `'direction.rtlSupported': 'boolean'`),
  hex color format, length format (`rem|em|px`), and rejects font values containing
  `;{}<>`. Frozen manifests are deep-frozen; mutation throws (pinned by the existing
  PRE-00 test).
- **Package/design tokens** (`src/modules/presentation/tokens.ts`): the closed key set
  is `tokenDefaults` (`color.canvas/surface/ink/accent/focus`, `typography.body/display`,
  `spacing.normal`, `radii.normal`, `borders.width`, `shadows.card`, `widths.content`,
  `motion.duration`). `validateTokens(input)` rejects unknown keys and non-string
  values, enforces per-key allowed values/formats, and enforces **contrast gates**:
  ink and accent ≥ 4.5:1 and focus ≥ 3:1 against both `color.canvas` and
  `color.surface`. `tokenStyle` maps tokens to `--presentation-*` CSS variables.
  Package tokens and migration tokens both pass through `validateTokens`
  (`validatePackage`), so no package can activate tokens the native path would reject.

## 6. Layout references (the layout IR)

- The portable IR is `PresentationDocument` (`contracts.ts`): `{ version: 1, siteId,
contentId?, theme: ThemeReference, template: { id, version }, surface, slots }` —
  presentation state only; **content is referenced by canonical id/revision and
  resolved independently**, never embedded.
- The stored form is the `page-layouts` collection (`src/collections/PageLayouts.ts`):
  fields `path` (unique index on `(site, path)`), `themeId`, `surface`, `slot`,
  `templateId`, `templateVersion`, `templateMode: inherited | explicit | detached`,
  `isRetired`, `category`, `layoutVersion` (1), `status: draft | published`,
  `visibility`, `blocks` (JSON, staff-only read), `unknownBlocks` (JSON, staff-only
  read), `revision`, `publishedRevision`, `revisionHistory`, `publishedPresentation`,
  plus `seoFields()`/`retentionFields()`. The `PageLayout` TS type mirrors this in
  `page-builder.tsx` (`PAGE_LAYOUT_VERSION`).
- **Publishing is snapshot-based**: the `beforeChange` hook validates via
  `validateLayout` and, on publish, writes an immutable `publishedPresentation`
  snapshot via `snapshotLayout` (`src/modules/presentation/snapshots.ts`) and sets
  `publishedRevision` to the snapshot revision. Anonymous reads can only ever see
  `status = 'published' + visibility = 'public'` records. Published snapshots pin
  their theme/template exactly as published; `readPublishedPresentation` is the
  compatibility reader (pre-version snapshots normalized to version 1; malformed or
  newer-version snapshots return `null` and callers fall back to the record's own
  blocks).
- Block references are stable: a `LayoutBlock` is `{ id, component, componentVersion,
props, visible?, hidden?, placeholder? }` with ids matching
  `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/`, unique per layout. Linked patterns reference
  the pattern record by `patternId` prop and follow its **latest published revision**
  (`HydratedPattern`, `contracts.ts`); snapshot-mode pattern instances are detached
  copies.

## 7. Component versions & the typed allowlist

- Components are typed `ComponentDefinition`s (`page-builder.tsx`): `{ id, version,
label, category, permissions, capabilities, fields, validate, render, fallback }`.
  Ids are namespaced (`publisher.*`); versions are integers ≥ 1. The shipped registry
  is `starterComponents` (`src/modules/presentation/themes/components.tsx`), plus
  `publisher.editorial` (the canonical editorial body) added in `registry.tsx`.
  `validateManifest` requires registry key === `component.id`, `version ≥ 1`, a
  `render` function, and that every component named in any template slot's
  `allowedComponents` exists in the registry.
- **The allowlist is per template + slot** (§4) and is enforced twice: at save time by
  `validateLayout` (a registered component not allowed in the slot is a fatal error)
  and at render time by `renderPresentation` (`document.tsx`), which re-checks the
  slot allowlist, the component version, and `definition.validate(props)`.
- **The Puck palette is derived server-side and cannot be expanded client-side**:
  `paletteFor` in `src/modules/presentation/puck-adapter.ts` builds the palette from
  the resolved theme + template + active slot's `allowedComponents` only (and always
  excludes `publisher.editorial`). `puckVisualEditor` (`id: 'puck', version: '1.0.0'`)
  is the single editor adapter; Puck edits one active slot and preserves other slots
  and opaque/unknown blocks losslessly. There is exactly one Puck registry path and
  one builder editor at the base.
- Custom React components are deploy-time code only: `registerDeveloperComponent`
  (`page-builder.tsx`) requires the `layout:developer-register` permission and returns
  a new frozen registry — a browser/user cannot register a component. No arbitrary
  JS/PHP is accepted anywhere in the contract (packages are data-only, §1).
- Nesting bounds: containers may hold children one level deep, ever
  (`MAX_CHILDREN_PER_SLOT = 20`, `MAX_TOTAL_LAYOUT_BLOCKS = 150`, layout JSON ≤ 256 KB,
  ≤ 100 top-level components — `page-builder.tsx` / `validateLayout`).

## 8. Asset ownership

- Theme-package assets: declared in `theme.json` as `{ path, sha256 }` with
  `path` matching `assets/<name>.(png|jpg|webp|woff2)`; discovery verifies each file's
  sha256, forbids undeclared files and symlinks, and refuses duplicate identities
  (`packages.ts`). Manifest-level assets (`ThemeManifest.assets`) must be absolute
  in-app paths with `sha256-…` integrity strings (`validateManifest`). Packages are
  inert data — an asset can never be code.
- Starter assets: the shipped set lives in `public/starter-assets/` (SVG artwork for
  the two starter sites). Ownership/provenance is enforced by
  `src/modules/starters/provenance.ts`: starter-installed content is marked
  `importSourceSystem = 'starter:<starterId>'` (or `'onboarding-starter'`) with an
  `importSourceChecksum` over its managed fields; starter layouts carry their
  baseline in `revisionHistory`. An item is a removable example **only while it still
  hashes to its install-time checksum**; once edited it is protected and refresh /
  removal never touches it.

## 9. Migration & rollback semantics

- **Document migration**: `migratePresentation(document, target)` (`document.tsx`)
  runs only the target manifest's explicit `migrations` entry matching
  `from → to`; a missing entry throws "Missing explicit migration; original
  preserved." A migration may not change `siteId`/`contentId`/theme id, its result
  must render against the target, and migrations transform presentation only — never
  canonical content (also stated on `migrateThemeConfig`,
  `src/modules/public/contracts.ts`). Layout-level: `migrateLayout` /
  `PAGE_LAYOUT_VERSION` in `page-builder.tsx`; a non-1 `layoutVersion` blocks publish
  ("Migrate the layout version before publishing; draft preserved.",
  `snapshots.ts`).
- **Token migration (packages)**: `migrateTokens(pkg, from, tokens)` (`packages.ts`)
  applies the package's declared `defaults` migration step for `from` (steps must
  target the package's own version, one step per `from`), then re-validates through
  `validateTokens`; no step → throw. Shipped example: `neutral-starter` 1.1.0 declares
  the 1.0.0 → 1.1.0 step setting `radii.normal: '0.75rem'`. The lifecycle's draft path
  migrates the active configuration's tokens through this when the same theme id
  changes version (`changeTheme`, `lifecycle.ts`).
- **Theme change / preview / rollback**: `changeTheme` (`lifecycle.ts`) is a single
  transaction over `presentation_theme_state` (per-site `revision, active, draft,
previous`) with optimistic revision checking, a `presentation_theme_audit` row per
  action, and preflight before commit (§2). Actions: `draft` (stage a candidate),
  `activate` (draft → active, old active → previous), `rollback` (previous → active).
  `createThemePreview` issues a 15-minute, actor-bound, hashed preview token for the
  draft or previous configuration. `resolveConfiguration` self-heals: if the active
  configuration fails preflight and a valid `previous` exists, it rolls back — unless
  a concurrent activation has already won, which is never overwritten.
- **Layout rollback**: `POST /api/layouts/[id]/rollback` →
  `rollbackLayout` (`src/modules/presentation/composition.ts`), staff-only,
  operator-grant checked, serialized by the layout write lock, guarded by
  `expectedRevision` (409 on conflict), targeting a `revisionHistory` revision, with
  optional re-publish.
- **Starter refresh safety**: provenance/checksum rules in §8 — refresh and rerun
  paths (onboarding recipe, starter service) only ever rewrite records that still
  match their install-time provenance; edited records are reported protected.

## 10. Responsive rules

- Exactly one registered responsive policy exists at the base: `core-responsive-v1`
  (`RESPONSIVE_POLICIES`, `contracts.ts`). A theme package may declare it via the
  optional `responsivePolicy` key — and nothing else: `validatePackage` rejects any
  unregistered policy id, and packages can never supply raw CSS or their own
  breakpoints.
- The policy is implemented in `src/modules/presentation/responsive.tsx`:
  breakpoints are mobile < 768px, tablet 768–1279px, desktop ≥ 1280px
  (`responsiveBreakpoints = { tablet: 768, desktop: 1280 }`). One HTML stream serves
  all viewports on public pages; per-block visibility (`ResponsiveVisibility` on
  `LayoutBlock`, validated by `validateLayout` — unknown visibility keys are an
  error) is expressed as `rg-hide-mobile|tablet|desktop` CSS classes via
  `BlockVisibility`. The authenticated preview instead filters server-side with the
  same map (`renderLayout`'s viewport argument), and both paths must agree on which
  blocks a viewport sees.

## 11. Failure semantics (as they are TODAY, with evidence)

The packet's stated contract is "unknown/missing component or module fails visibly and
safely." At the base, that is **true for components and unresolved dependencies**, with
the precise behaviors below — and one hard-failure case, stated plainly:

- **Unknown component or version mismatch, at save/validate time**: `validateLayout`
  moves the block **unchanged** into `unknownBlocks` and records the non-fatal error
  `Unavailable component preserved: <component>@<version>`. The `page-layouts`
  `beforeChange` hook and `publishLayout` treat exactly this error class as non-fatal
  and all other validation errors as fatal. Data is never dropped or rewritten.
- **Unknown component, at render time**: `renderPresentation` renders a visible
  placeholder — `<section data-unavailable-component="<id>">This section is
unavailable.</section>` — for any block that is unregistered, not allowed in the
  slot, version-mismatched, or whose props fail `definition.validate`. The input
  document is never mutated (pinned by the existing PRE-00 test). Published snapshots
  include `unknownBlocks` in their slot (`snapshotLayout`), so the placeholder — not a
  silent hole — is what the public sees.
- **Unresolved dependency / module-backed content**: hydration assigns an explicit
  `*Unavailable` reason (§3) and the block renders the reason text; linked patterns
  render `data-pattern-unavailable` with the reason (`document.tsx`). Nothing is
  fabricated.
- **Unknown theme/template ids**: `resolveTheme` falls back to `neutral-starter`;
  `resolveTemplate` falls back to the surface's fallback template. (Deliberate,
  long-standing behavior — recorded here because a counterparty must not "fix" it
  unilaterally.)
- **Hard failures (throw, original preserved)**: a document whose theme id/version or
  template version does not match the rendering manifest ("Presentation migration
  required; original preserved."), a missing **required** slot in a document being
  rendered, an unsupported layout/document version, and any non-"preserved" validation
  error at save/publish time. These stop the operation; they never partially render
  or partially save. Site preflight (§2) exists precisely so a theme switch cannot
  push a site into the blocker cases silently.

## 12. Converter targeting (the MIG seam) — and two open obligations

Converter output targets **this same contract**, by construction:

- `convertWordpressTheme` (`src/modules/portability/legacy-migration/wordpress-theme.ts`)
  maps theme.json settings to native `DesignTokens` **through `validateTokens`**
  (§5) — a source color that fails the native contrast gate is reported, not smuggled
  in — and converts templates/parts into `LayoutBlock[]` layouts (§6) with
  `surface: 'template' | 'global'` and `slot: 'main' | 'header' | 'footer'`, template
  parts resolving by their declared theme.json area to header/footer global
  references and post-content to the canonical editorial slot. Every parsed region
  keeps exactly one report entry (`converted | approximated | omitted | quarantined |
droppedEmpty | unsupported`); the rollup's `unaccounted` is always 0. Style
  variations and PHP pattern files are listed in `notConverted` with reasons — never
  silently ignored.
- Staging is `stageWordpressThemeConversion` /
  `rollbackWordpressThemeConversion`
  (`src/modules/portability/legacy-migration/wordpress-theme-apply.ts`): converted
  layouts are staged as **draft** `page-layouts` records (`unknownBlocks: []`,
  per-region accounting on a manifest layout record); staging never touches the
  site's active theme; rollback removes the staged records and verifies the theme
  state still equals the staged prior snapshot.

**Open obligations — stated as obligations, NOT fixed by this packet:**

- **G2 — the converter has zero production callers.** At the base,
  `convertWordpressTheme` and `stageWordpressThemeConversion` are referenced only by
  tests (`tests/unit/rc404-wordpress-theme.test.ts`,
  `tests/integration/rc404-template-conversion.integration.test.ts`); no operator
  route, admin surface, or migration flow invokes them (verified by grep over `src/`
  at HEAD). Wiring the converter into an operator flow is MIG-side work under the
  counterparty's direction.
- **G3 — converted-theme token activation is not wired.** Staged conversion output
  cannot be activated through the native lifecycle (§9): nothing hands a converted
  theme's tokens/package to `changeTheme`/`preflight`, and there is no theme-package
  intake that would make a converted theme an installable `LocalTheme`. (RC4-04's own
  RESULT records the same gap.) Native token activation exists and is frozen in §5/§9;
  the converted-theme leg is an obligation on the joint seam — SITE owns native
  activation wiring, MIG owns converter intake/wiring, per the reconciliation §3.4/D6
  proposal — not a SITE-side fix in this packet.

## 13. Conformance fixtures

The frozen behaviors above are pinned by tests (see RESULT.md for the run record):

- Existing: `tests/unit/pre-00-presentation.test.tsx` (manifest validation, unknown
  component rendering + preservation, cross-theme refusal),
  `tests/unit/pre-01-themes.test.ts` (package discovery, token migration,
  malformed-package rejection), `tests/unit/rc404-wordpress-theme.test.ts` (converter
  targeting).
- Added by CAT-01: `tests/unit/cat-01-contract-freeze.test.ts` — shipped-package
  manifest acceptance + missing-field rejection, shipped-token acceptance +
  invalid-token rejection, unknown-component layout behavior per §11, palette
  allowlist pinning, and the 1.0.0 → 1.1.0 token migration path.

---

## Revision R1 — SITE-02 PX-01 (2026-12-11)

**Recorded per this freeze's own revision rule** (see the freeze statement):
this section names each change, its reason, and the new base. §§1–13 above
are unaltered and remain the contract as frozen at `c6a90d3`.

- **New base:** `dc545d841d3b004a03f10983ecbfc1a23cc898cd` (GitHub main,
  fetched 2026-12-11). The freeze's substance was re-verified at this base
  by SITE-02 PX-00 before this revision was drafted.
- **Packet:** V1-SITE-02.PX-01, under the SITE-02 adoption reconciliation
  (2026-12-11): SITE is Harbor's lane; SITE-02 is post-1.0 scope and does
  not enter the 1.0 contract. Full revision document:
  `docs/v1/site/evidence/SITE-02-PX-01/REVISION.md`; decision record:
  `docs/v1/site/evidence/SITE-02-PX-01/ADR-001.md`; fixtures:
  `tests/unit/site02-px01-contract-revision.test.ts`.
- **Contract version:** `RENEGADE_PRESENTATION_VERSION` **1.0.0 → 1.1.0**
  (`src/modules/presentation/contracts.ts`). The revision is additive and
  backward-compatible: the layout IR (`PAGE_LAYOUT_VERSION`) and document
  version stay at 1, every pre-revision document validates unchanged, and
  no migration exists or is needed. Manifests and packages declare
  `^1.0.0`, which 1.1.0 satisfies.

### R1.1 — Per-component capability declaration (revises §3)

`ComponentDefinition` (`src/modules/public/page-builder.tsx`) gains an
optional `requiresModules?: readonly string[]`: the optional installation
modules (ids from `src/modules/module-registry.ts`) the component cannot
function without. `validateManifest` rejects a declaration naming an
unknown module id, an empty list, or duplicates. Absence means the
component renders on the lean floor. Nothing gates rendering on the
declaration — a block whose module is off still resolves through §11's
`*Unavailable` reasons; the declaration exists so the starter capability
preflight (SITE-02 PX-11) can plan against declared requirements instead
of guessing.

Annotations applied at this revision, each evidenced by the component's
own render/hydration path: the eight `commerce.*` blocks and
`publisher.product-showcase` declare `['commerce']` (they read the live
catalog/cart through commerce-owned collections);
`publisher.form` declares `['forms']` (it hydrates published
`form-definitions`). Deliberate non-annotations, recorded so they are not
"fixed" later: `publisher.donation` (a static widget; renders in full
without commerce — `commerce.donation-card` is the module-backed one),
`publisher.album-and-gallery` (the `albums` collection is not owned by
any single optional module in the registry), and every generic
content-query block (their dependency is the _query's_ collection,
resolved per-block at hydration under §3/§11, not a component-level
constant).

**Package-schema decision:** the declaration lives on the code-side
component definition, and the `LocalTheme` key set (§1) is **unchanged**.
Packages carry no code and no components; a package-level requirements
key would declare facts about code the package does not contain. A
theme's effective requirements are derived from its renderer's registry
at preflight time.

### R1.2 — Typed style / binding / interaction vocabulary (new IR surface; §6, §7)

`LayoutBlock` gains three optional, data-only keys, validated by
`validateLayout` for known components (top-level and slot children
alike) and preserved verbatim — never validated, never stripped — on
unknown/version-mismatched blocks, exactly as §11 requires:

- `style?: BlockStyleOverrides` — per-breakpoint (`mobile|tablet|desktop`)
  and per-state (`hover|focus-visible|active|disabled`) overrides over a
  closed property set (`background|spacing|alignment|width|emphasis`).
  A value is valid only when the component declares a same-named
  token/select/alignment field and the value is one of that field's
  options — an override can restate an exposed option, never invent one.
- `binding?: BlockBinding` — `{ kind: 'reference', reference }` (a
  canonical reference to the same site, checked like a link field) or
  `{ kind: 'query', query }` (a bounded content query under the exact
  bounds §3 froze for `ContentQueryValue`). Closed shape: unknown keys
  or kinds are errors.
- `interactions?: readonly BlockInteraction[]` — at most 4 per block;
  each is `{ trigger, action, target, recipe?, duration? }` over closed
  trigger/action vocabularies, `target` is `'self'` or another block id
  in the same layout (checked layout-wide after all ids are known),
  `recipe` is a bounded identifier, and `duration` is on the
  `motion.duration` token scale (§5). No code, selectors, or
  expressions anywhere in the vocabulary.

Renderers at this revision preserve the vocabulary losslessly (layout
validation, published snapshots via `snapshotLayout` /
`readPublishedPresentation`, and the Puck adapter's previous-block
carry-over) but do not yet _apply_ it: style application is gated on
responsive policy v2 (R1.4) and lands with PX-02; interaction execution
is PX-06. **The subset of this vocabulary a converter may emit is a
pending-counterparty item (§12 seam) — not revised here.**

### R1.3 — Named variants (revises §7)

`ComponentDefinition` gains an optional `variants?: readonly string[]`:
the named variants the component declares (bounded identifiers, 1–16,
unique; `validateManifest` enforces). Selection is **unchanged** — the
existing typed `variant` prop, validated against the field's options.
What R1 adds is the declaration layer the freeze lacked: components
built on the shared variant field declare its options
(`default|split|contained`) as their variant list, and
`validatePackage` now refuses a package whose `componentVariants`
approves a name the component does not declare (previously any
≤40-char string passed). A component with no declaration has no named
variants and a package may not approve any for it. The three shipped
packages declare no `componentVariants` and validate exactly as before.

### R1.4 — Responsive policy v2 (revises §10)

`core-responsive-v2` is registered in `RESPONSIVE_POLICIES` alongside
`core-responsive-v1`. v2 keeps v1's breakpoints (mobile < 768, tablet
768–1279, desktop ≥ 1280) and visibility semantics **exactly**, and
additionally makes R1.2 `style` overrides applicable under it. v1 stays
registered and valid for existing packages; under v1 an override map is
preserved but never applied. v2 is opt-in per package via the existing
`responsivePolicy` key — the key set (§1) is unchanged, and packages
still may never supply raw CSS or their own breakpoints. The inspector
that authors overrides under v2 is PX-02.

### R1.5 — Nesting ruling (affirms §7; no change)

The frozen bounds are **preserved, deliberately**: one child level,
ever; `MAX_CHILDREN_PER_SLOT = 20`; `MAX_TOTAL_LAYOUT_BLOCKS = 150`;
≤ 100 top-level blocks; layout JSON ≤ 256 KB. Reason: no fixture in
CAT-00, CAT-01, or the PX-00 audit demonstrates a real layout that
needs a second container level — columns-style slot props compose every
catalogued pattern within one level — and the SITE-02 draft's own rule
(§1.2) requires demonstrated need with fixtures plus budget proof
before limits move. Raising depth remains possible by a future recorded
revision carrying that proof; silence or drift is not a decision. The
PX-01 fixtures pin all three bounds behaviorally.

### R1.6 — Pending counterparty (NOT revised; recorded as held)

The following remain exactly as §§3/12 record them, pending the MIG
counterparty, whose capacity past V1-17 is the owner's call (noted
2026-12-11) and is not assumed by this revision:

- The converter-targeting subset of the R1.2 vocabulary (which bindings,
  styles, and interactions converted layouts may emit) — to be agreed
  before PX-12 builds against it.
- Bounded-query widening (CAT-01 §3's frozen collection set and the
  domain-adapter registry), if PX-08 ever wants it.
- Obligations **G2** (converter production wiring) and **G3**
  (converted-theme token activation) — unchanged, still open.

A counterparty signature recorded in COUNTERPARTY.md after this
revision must name **Revision R1** as the contract text it accepts.

### R1.7 — Failure semantics (affirms §11; no change)

R1 introduces no new failure class. Vocabulary violations on known
components are ordinary validation errors (fatal at save/publish, like
any other non-preserved error); vocabulary on unknown components rides
the existing preservation path untouched. Hard-failure cases in §11 are
unchanged.
