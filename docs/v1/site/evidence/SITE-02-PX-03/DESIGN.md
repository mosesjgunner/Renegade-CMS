# SITE-02 PX-03 — Design: layout & pattern composition

Packet: V1-SITE-02 §8 PX-03 (deps PX-01, PX-02). Base: fresh GitHub main
`01e71c1`, with PX-02's commit `44076d2` (carrying PX-01 R1) composed
byte-identically underneath — this packet's single commit is
composition + the PX-03 layer.

## 1. Container primitives (§3.2, bounded)

Four new components in `src/modules/presentation/themes/components.tsx`,
all category `Layout`, all registered in both shipped themes through the
shared registry (they join the layout surface's main-slot allowlist
automatically, like columns):

| Component           | Arrangement                              | Own fields (beyond `...common`)                                                           |
| ------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `publisher.section` | normal block flow inside a section shell | `children` slot                                                                           |
| `publisher.stack`   | vertical flex column (`.rg-stack`)       | `gap` token, `children` slot                                                              |
| `publisher.flex`    | horizontal flex row (`.rg-flex`)         | `gap` token, `wrap` boolean, `justify` select (start/center/end/between), `children` slot |
| `publisher.grid`    | CSS grid (`.rg-grid`)                    | `gap` token, `columns` select (2/3/4/auto-fit), `children` slot                           |

Design choices:

- **One `children` slot per primitive** (columns' two fixed slots were
  the only container shape before this packet). The validator, the
  public renderer, the Puck adapter, and the visual editor all handle
  slot fields generically, so the primitives work through every seam
  with no renderer or editor changes — verified by fixtures, not
  assumed.
- **`...common` on every primitive**: title/headingLevel, alignment,
  spacing, width, background, emphasis — so revision-R1 style
  overrides and the PX-02 cascade apply to containers unchanged.
- **Bounded hierarchy, no pixel canvas**: children are leaf blocks,
  ever. The R1 nesting ruling (one child level) is a property of the
  validator, not of these components; the §3.2 long tail that implies
  free positioning (constrained positioning, sticky, transforms,
  aspect ratio, min/max dimensions) is NOT smuggled in as unvalidated
  props — it is filed forward (RESULT.md §5) rather than faked.
- Renders mirror columns' shell (`<section data-block=…>` + optional
  heading + arrangement div) so the starter stylesheet's `[data-block]`
  attribute rules paint primitives like every other block. The slot
  value is normalized for the two render contexts (rendered nodes
  publicly, SlotComponents in Puck), exactly as columns does.

## 2. Stylesheet (starter.css, PX-03 section)

- Gaps ride `var(--presentation-spacing-*)` with the style engine's
  own fallbacks (compact 0.75rem / normal 1.5rem / relaxed 3rem),
  selected by `data-gap`.
- Fixed grids: `repeat(N, minmax(0, 1fr))` for N ∈ {2,3,4};
  auto-fit: `repeat(auto-fit, minmax(min(220px, 100%), 1fr))`.
- **320px no-overflow construction**: every track is `minmax(0, …)`,
  flex/grid children get `min-width: 0`, and fixed grids collapse to
  a single `minmax(0, 1fr)` column at ≤767px (the `.rg-columns`
  precedent). Pinned by fixture text + markup fixtures; a live
  viewport proof is NOT RUN (no browser harness in this lane).
- `publisher.section` needs no rule: children flow in normal block
  flow. Recorded, not faked.

## 3. Pattern composition (composition.ts)

- **`instantiatePattern` snapshot fix (defect)**: the shallow copy
  shared a container's slot arrays with the pattern body and kept the
  children's ids — inserting the same nested pattern twice produced
  duplicate child ids the validator rejects, and edits aliased the
  pattern. Snapshot insertion now deep-copies with fresh ids at both
  levels (`remapBlockIdsDeep`).
- **`applyLayoutAction` duplicate fix (defect, page-builder.tsx)**:
  same aliasing for containers; the duplicate now deep-copies and
  remaps child ids deterministically (`-copy`, `-copy-2`, …) against
  every id in the layout.
- **`getPatternUsage`**: site-scoped usage map over DEEP blocks
  (top-level + slot children) with per-layout instance counts. This
  is also the pattern change-impact surface: linked instances resolve
  the latest published revision at render time, so the listed layouts
  are exactly what a pattern edit reaches.
- **`duplicatePattern`**: mirror of `duplicateTemplate` for patterns —
  draft status, category preserved, ids remapped DEEP (a pattern copy
  is an independent body, unlike template pages which keep ids for
  sync — the difference is commented in code).
- **`searchPatterns`**: pure case-insensitive substring search over
  name + category; composes with `listPatterns`.
- **`previewTemplateSync`**: the sync three-way merge was extracted
  to a pure `computeTemplateSync(page, template, baseEntry)` used by
  both `syncPageWithTemplate` (applies) and the preview (reports the
  identical `TemplateSyncReport`, writes nothing — proven by a
  no-revision-bump assertion in integration).
- **Deletion safeguard deep scan (defect)**: `checkLayoutDeletionSafeguards`
  scanned only top-level blocks for pattern references; a pattern
  linked only inside a container was deletable while in use. It now
  scans `layoutBlocksDeep`.
- **Import deep fixes (defects)**: `remapPatternReferences` and the
  `prepareImportLayouts` pattern-dependency scan were both top-level
  only — an instance nested in a container kept the SOURCE pattern id
  after import (a cross-site reference) and was never registered as a
  package dependency. Both now operate deep.

## 4. Pattern instance styling

`publisher.pattern` now declares the five R1 style properties
(background/spacing/alignment/width/emphasis from `common`), so an
instance carries base props and per-breakpoint/state overrides that
validate and compile through the PX-02 engine. Both instance roots —
the unresolved reference card (`components.tsx`) and the resolved body
wrapper (`document.tsx`) — carry the shared `[data-block]` attribute
set, so the base cascade paints instances like any other block and
`BlockStyleScope` lands overrides on the instance root. Named-variant
SELECTION on instances waits for PX-04's variantStyles adoption (the
declaration layer exists since R1; no shipped component consumes it
yet) — filed forward, not faked.

## 5. Enforcement, not new limits

The R1 bounds (one child level, 20/slot, 150 total, 100 top-level,
256 KB) were preserved deliberately in PX-01 and were already enforced
by `validateLayout`; this packet pins the previously unpinned bounds
(100 top-level, 256 KB) and proves enforcement at the publish gate
(`publishLayout` throws) and the import gate
(`validatePresentationImport` flags an over-limit nested layout), plus
renderer revalidation (a container smuggled in as a slot child renders
as unavailable). No limit was raised.
