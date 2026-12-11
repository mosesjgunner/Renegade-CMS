# SITE-02 PX-02 — Design system & responsive inspector (design record)

**Packet:** V1-SITE-02.PX-02 — Design system and responsive inspector
(SITE-02 draft §8 PX-02 row; depends on PX-01, recorded as composed —
see §1).
**Base:** `dc545d841d3b004a03f10983ecbfc1a23cc898cd` (GitHub main).
**Branch:** `v1-site-02-px02-design-inspector` — parked local commit;
**no push, no PR**.

## 1. Composition with PX-01 Revision R1

PX-01 is parked unmerged (commit `58e6816`). PX-02's single commit
composes R1 by applying PX-01's full diff **byte-identically** —
verified per-file with `cmp` before the build and again before this
commit (10/10 files: `page-builder.tsx`, `contracts.ts`, `packages.ts`,
`registry.tsx`, `components.tsx`, `CONTRACT-FREEZE.md`, the three
SITE-02-PX-01 evidence documents, and the PX-01 fixture suite).
Whichever of PX-01/PX-02 merges first carries R1; the other's identical
hunks compose out. PX-02's own hunks are separable and are listed in
RESULT.md §1 — notably, `page-builder.tsx` carries both: R1's
vocabulary (byte-identical) plus PX-02's `variantStyles` declaration
and `renderLayout` policy parameter.

## 2. The cascade (§3.2 of the draft)

Implemented in `src/modules/presentation/style-engine.ts` (pure, no
React rendering, no I/O):

```
component defaults → named-variant layer → instance props
  → breakpoint overrides (mobile / tablet / desktop)
  → state overrides (hover / focus-visible / active / disabled)
```

- **Defaults** are the shared factory's (`STYLE_DEFAULTS`, mirroring
  `themes/components.tsx` `simple()` fallbacks); a caller may pass a
  bespoke component's own defaults. The PERF-09 token contract is the
  layer beneath all of this — owner tokens resolve to
  `--presentation-*` variables via the existing `tokenStyle`, and the
  gates are untouched (muted 3:1, focus default `#0369a1`).
- **Variant layer** reads the new optional
  `ComponentDefinition.variantStyles` declaration, keyed by the block's
  existing typed `variant` prop. Shipped components declare none —
  their variants are structural and already styled via `data-variant`
  CSS — so the layer is proven by fixtures with a declaring fixture
  definition, and adoption by shipped components is filed to PX-04.
- **Instance props** are the block's own typed props for the five
  vocabulary properties.
- **Breakpoint/state overrides** are the revision-R1 `LayoutBlock.style`
  map. On the render path they are not folded into props — they compile
  (§3) and CSS applies them, with state rules carrying pseudo-class
  specificity so a state beats a breakpoint for the same property,
  exactly as `effectiveBlockStyle` resolves them in the engine.

`resolveBlockStyle` returns the base plus per-group resolved maps;
`effectiveBlockStyle` returns the single map for one render context.
Both are fixture-pinned.

## 3. The safe compiler

`compileBlockStyle` maps each override to:

- a **presence class** (`rg-o-<group>-<property>`, plus a `…bgink`
  companion when a brand/accent background flips the ink to white), and
- a **scoped custom property** (`--rg-o-<group>-<property>`) whose value
  is taken from the compiler's allowlist table — the _same_
  `var(--presentation-*)` references starter.css already consumes for
  the corresponding `data-*` attribute option, or the stylesheet's own
  constants (spacing fallbacks, heading weights 500/600/800, width
  90rem/none, `#ffffff` ink).

An option name outside the table is never emitted: unknown data
degrades to no override. No string from layout data reaches CSS text.
Output is deterministic (vocabulary order, not input key order).

`BlockStyleScope` (`BlockStyle.tsx`) renders the wrapper:
`display: contents` (layout-transparent, like `BlockVisibility`), the
compiled classes + inline custom properties, and `data-block-id`.
**Zero-change guarantee:** policy v1 / no policy / no overrides /
nothing compilable → children render unwrapped, byte-identical to the
pre-PX-02 renderer (fixture-pinned).

Consumption rules live at the end of `themes/starter.css`: all five
properties × {mobile ≤767px, tablet 768–1279px, desktop ≥1280px,
hover, focus-visible + focus-within, active, disabled via
`:has(:disabled)`}. Selectors carry the wrapper's `[data-block-id]`
so an override (0,3,0) beats the attribute rules (0,2,0); state rules
add a pseudo-class (0,4,0) so states beat breakpoints. Custom
properties are set inline on the wrapper and consumed only by its
direct child — scoping is structural, so overrides cannot leak across
blocks or sites (fixture-pinned with two differently styled blocks).

## 4. Policy threading

- `lifecycle.ts`: `Configuration` gains `responsivePolicy`, **derived
  in preflight** from the installed package on every read (stored
  configurations predate the field; derivation upgrades them). Absent
  in the package → `core-responsive-v1`. No shipped package declares
  v2 yet — v2 is opt-in per package, exactly as R1 recorded.
- `document.tsx`: `renderPresentation(document, theme, options?)`
  gains the optional policy; `renderBlock`/`renderChild` and the slot
  map wrap block output in `BlockStyleScope` inside the existing
  `BlockVisibility`. Default (no options) is today's behavior.
- `page-builder.tsx`: `renderLayout` gains the same optional parameter
  and threads it through.
- Callers wired where the configuration is already in hand:
  `(frontend)/layout.tsx` global regions (the shell's
  `themeConfiguration`); `PublicLayout` gains an optional
  `responsivePolicy` prop, passed by the home page and the
  `[...path]` page from `requestTheme` (React-cached — the layout's
  own call); the builder preview page passes the layout site's
  derived policy, so preview and public output agree (fixture-pinned
  equivalence between the two render paths).

## 5. Editor surface

- `puck-adapter.ts`: `block.style` round-trips as the `__style`
  pseudo-prop (top level and slot children). Presence of the key is
  the signal in `editorItemToBlock`: an explicit `undefined` (the
  inspector's reset-all) clears the stored map; absence leaves the
  previous block's map untouched. The pseudo-prop is never persisted
  as a block prop (fixture-pinned).
- `VisualEditor.tsx`: components whose definition exposes a styleable
  property (any of the five vocabulary properties declared with an
  option list) gain a `__style` custom Puck field rendering the new
  `StyleInspector`; the canvas render wraps each component in
  `BlockStyleScope` under v2 (WYSIWYG for the vocabulary).
- `StyleInspector.tsx`: per-group (3 breakpoints + 4 states) selects
  per property with **Inherit** as the empty value, plus per-group and
  global reset buttons — all backed by the engine's
  `withStyleOverride` / `resetBlockStyle`, so reset restores
  inheritance (inherit-by-absence) rather than writing a fallback
  value.

## 6. Filed forward

- **BuilderShell policy threading:** the editor canvas applies
  overrides under v2 unconditionally. Threading the _site package's
  actual_ derived policy into BuilderShell (so a v1 site's canvas
  shows overrides unapplied, matching its public path) needs the
  configuration plumbed into the builder shell — recorded here as the
  follow-up, deliberately not improvised in this packet.
- **Variant adoption (PX-04):** shipped components declaring
  `variantStyles` for their named variants.
- **PX-03** builds layout/pattern composition on this contract as
  sequenced.
