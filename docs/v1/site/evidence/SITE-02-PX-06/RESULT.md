# SITE-02 PX-06 — Result: premium editor interactions and the R1 interaction engine

**Base:** fresh GitHub main `01e71c19a28477a73446a9708c37630d846aa116`
(merge of PR #278), fetched and verified by this lane before the
worktree was cut.
**Branch:** `v1-site-02-px06-editor-interactions`
**Worktree:** `~/workspace/v1-site-02-px06-tree`
**Commit:** ONE parked local commit (composition + PX-06 layer) — see
the lane report for the SHA. No push, no PR.
**Progress log:** `~/workspace/rc3-wave3-logs/progress-site02-px06.md`
**Design:** `DESIGN.md` in this folder.

## Composition verification

PX-05's commit `17a8795` (the parked chain PX-01 → PX-02 → PX-03 →
PX-04 → PX-05) was cherry-picked `--no-commit` onto the base; all
**50 files cmp-verified byte-identical** to the PX-05 tree before any
PX-06 edit. The PX-01..05 fixture suites ran green on the composed
tree before building: **121/121** (18 + 23 + 23 + 29 + 28, matching
each packet's reported counts).

## What was built (with proofs — PX-06 suite, 39 fixtures)

- **The R1 interaction engine** (DESIGN §1–§3): pure compiler
  (`interaction-engine.ts`, closed recipe registry: fade-in, slide-up,
  slide-down, scale-in, reveal, stagger, progress), server scope
  (`BlockInteraction.tsx`, `display: contents`, addressable wrappers
  for exactly the sources ∪ targets — computed across slots, slot
  children, and pattern bodies), and the bounded client runtime
  (`InteractionRuntime.tsx`). All six triggers and all six actions of
  the frozen vocabulary execute, with the draft §3.3 rails: fire-once
  load/viewport triggers, no synthetic events (no loop can form),
  animate re-entry guard, hover/focus equivalence, keyboard path for
  click, rAF-throttled scroll progress, overlay focus management with
  Escape close and focus return, reduced-motion no-op for `animate`,
  silent skip for runtime-absent targets, no-op for unknown recipes.
  Runtime size measured: **2,054 B gzip** (esbuild minified bundle,
  React external); the island enters a page only when a block on it
  declares interactions. No new dependency.
- **Zero-change guarantee**: a layout with no interactions renders
  with no wrapper, no `data-block-id`, no payload (fixture-pinned);
  execution is proven under v1, v2, and no policy (not policy-gated —
  freeze R1.2/R1.4 gate only style application).
- **`publisher.tabs`** (APG tabs: roving tabindex, arrows/Home/End,
  automatic activation; every panel in the server render) and
  **`publisher.accordion`** (APG accordion: aria-expanded/controls,
  header arrow navigation, single/multi-open, openFirst) as
  first-class components on new islands (737 B / 774 B gzip);
  **`publisher.timeline`** as a semantic `<ol>` reusing PX-05's
  MotionReveal for its reveal option. Registry 77 → **80**; the PX-05
  suite's count pin was updated in-lane with the reason recorded.
- **Editor**: `__interactions` pseudo-prop in the puck adapter (both
  levels, `__style` presence semantics) + `InteractionsInspector`
  visual controls (closed selects over the validator's own exported
  vocabularies; 'self' + layout block ids as targets; 4-per-block cap
  in UI and data). **BuilderShell policy threading** (PX-02's
  filed-forward item, closed): the overview route derives
  `responsivePolicy` via `requestTheme` and returns it; BuilderShell
  passes it to VisualEditor; the canvas applies overrides under the
  site's actual policy (v2 default until the overview lands).
- **Editor scope dispositions**: drag/drop, undo/redo history, device
  viewports, viewport zoom — **ALREADY** (Puck 0.23 built-ins,
  enabled by the existing config; API surface verified against the
  pinned version's types). Multi-select/bulk — **FILED FORWARD**
  (Puck 0.23's store holds a single itemSelector and exposes no
  multi-select API; a parallel selection store would fork editor
  state — DESIGN §5).

## Gauntlet (all runs by this lane, on this tree)

- **PX-06 fixtures: 39/39 PASS** — compiler determinism and tolerant
  parsing; addressable-set computation; zero-change rendering;
  source/target wrapping incl. container slot children; validation +
  publish round-trip; runtime click toggle, keyboard Enter path,
  hover apply/reverse with focus equivalence, animate classes +
  re-entry guard, unknown-recipe no-op, overlay open/Esc/focus
  return, scroll-progress variable; negative fixtures (mutual
  load-trigger settle, runtime-missing target skip, dangling target
  rejected at validation, reduced-motion animate no-op with state
  actions intact, viewport-enter once + no-IO fallback); tabs and
  accordion SSR + APG keyboard proofs; timeline semantics; adapter
  round-trips (both levels, clear-on-undefined, preserve-on-absence),
  duplicate/undo-delete integrity; inspector surface + change
  emission + cap; starter.css contract; registry count.
- **Adjacent suites on the final tree: 363/363 PASS** — PX-01 (18),
  PX-02 (23), PX-03 (23), PX-04 (29), PX-05 (28) re-run with PX-06 in
  place, RC4-03 a11y component contracts over the grown 80-component
  registry (incl. axe over tabs/accordion/timeline fixture renders),
  S2-06 composition.
- **Full unit suite: 494 files / 4,189 tests, ALL PASS.**
- **Integration: 17/17 PASS** on a fresh dedicated
  `px06_release_acceptance` DB (195/195 migrations) — legs:
  site02-px03 layout patterns, page-builder-acceptance, pre-06
  presentation pass gate, rc404 presentation journeys (the same leg
  set PX-04/PX-05 ran).
- **Privileged-call ratchet: PASS** (`check:privileged-calls`);
  baseline set-compare vs base main: 616 (file, class) keys, zero
  dropped, zero added; only count changes are the composition's own
  PX-03/PX-04/PX-05 in-lane updates (DESIGN §6).
- **Typecheck: exit 0, zero errors** (4096 MB heap).
- **Lint: clean** on all 15 touched code/test files
  (`--max-warnings=0`).
- **Format: repo-wide `format:check` PASS** on the final tree
  (pinned Prettier 3.6.2) — see the lane report for the run record.

## NOT RUN (honest labels)

- **Production build — NOT RUN locally** (rig OOM; GitHub CI
  arbitrates), and consequently `verify:presentation-bundles` (gates
  on build output) and the full `verify:release` chain (CI on push).
  Island sizes were measured with esbuild directly instead of
  estimated (DESIGN §3).
- **Full Puck editor mount / browser journeys — NOT RUN** (no
  component-testing harness in this repo; PX-02 precedent). Editor
  proofs are the adapter round-trips, inspector surface/behavior, and
  typecheck. The BuilderShell threading is proven at its seams
  (route derivation reuses the PX-02-proven `preflight` derivation;
  prop wiring typechecks); the live canvas under a v1-policy site is
  a browser-journey proof this harness cannot run.
- **Live 320px viewport proof — NOT RUN** (no harness); the
  no-overflow claim rests on the pinned CSS construction
  (minmax(0, …)/min-width: 0, display:contents wrappers) + fixtures,
  as in PX-03..05.

## Filed forward to PX-07+

- **Multi-select / bulk editor operations** — blocked on Puck's
  single-selection store (DESIGN §5); revisit on a Puck version that
  exposes multi-selection.
- **Timeline (P1) motion authoring** — keyframe/timeline editing of
  recipes stays gated P1 per the draft §3.3; PX-06 ships the runtime
  and the P0 recipes only. Recipe _sequences_ (chained declarations)
  are expressible only as independent declarations today.
- **Interaction authoring inside pattern bodies** — declarations on
  pattern-body blocks execute (the graph walk covers them), but the
  inspector's target list is built from the layout being edited;
  pattern editing surfaces its own block list when a pattern is the
  edited layout. No action needed unless pattern editing grows a
  distinct surface.
- **Social embeds** (PX-05's owner policy decision) and the
  page-builder placeholder media href observation (PX-05) stand as
  previously filed.
