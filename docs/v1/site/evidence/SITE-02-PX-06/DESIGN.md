# SITE-02 PX-06 — Design: premium editor interactions and the R1 interaction engine

Packet: V1-SITE-02 §8 PX-06 (deps PX-01, PX-02; briefed deps PX-02..PX-05).
Design recorded in the lane's progress log
(`~/workspace/rc3-wave3-logs/progress-site02-px06.md`); this document
carries the decisions and the implementation record. Result:
`RESULT.md` in this folder.

## 1. The engine: compiler, scope, runtime — the PX-02 shape, again

PX-02 split style application into a pure compiler (`style-engine.ts`),
a layout-transparent server scope (`BlockStyleScope`), and CSS
consumption rules. PX-06 gives interaction execution the same shape,
because the constraints are the same (data-only vocabulary, zero-change
rendering for blocks outside the feature, preview/publish parity):

- **`interaction-engine.ts`** (pure, server-safe): the closed recipe
  registry and the deterministic serializer that turns a block's
  validated `interactions` into the JSON payload carried on a
  `data-interactions` attribute, plus the tolerant parser the runtime
  uses and the addressable-id helper.
- **`BlockInteraction.tsx`** (server): a `display: contents` wrapper
  carrying `data-block-id` and, for declaring blocks, the compiled
  payload and the runtime island. A block is wrapped only when it
  participates in the layout's interaction graph.
- **`InteractionRuntime.tsx`** (client island): installs once per page
  (global listeners singleton; per-element binding idempotent, so the
  several scopes on a page may each render it), scans for
  `[data-interactions]`, and binds each declaration.

**Addressability.** Before PX-06 the public renderer emitted no block
id anywhere except inside BlockStyleScope under v2 with compilable
overrides — a declaration could name a target the DOM could not
address. `renderPresentation` now computes the interaction graph for
the whole document first (sources ∪ targets, walking slots, container
slot children, and resolved pattern bodies — pattern children render
through the same `renderBlock` and are legitimate targets), and
`BlockInteractionScope` wraps exactly those blocks. Every other block
renders byte-identically to the pre-PX-06 renderer; the PX-06 suite
pins the zero-change case.

**Not policy-gated.** The freeze's R1.2/R1.4 gate only style
_application_ on `core-responsive-v2`; interaction execution is
assigned to PX-06 with no policy condition. The engine therefore
executes under v1 and v2 alike (fixture-pinned under both, plus no
policy).

## 2. Execution semantics (the bounded contract the runtime implements)

Triggers: `load` and `viewport-enter` fire **at most once** per
declaration (viewport via IntersectionObserver, threshold 0.15;
without IO support they fire immediately — the safe fallback).
`click` fires on click and on Enter/Space when the event does not
originate from a real interactive descendant (whose activation already
bubbles a click); a click-triggered block with no interactive
descendant is made focusable (`tabindex="0"`) so the keyboard path can
reach it. `focus` fires on focusin from outside the block. `hover`
applies on pointerenter/focusin and **reverses** show/hide/toggle on
pointerleave/focusout — focus is the keyboard equivalent, per the
draft's "keyboard/touch equivalents" rule. `scroll-progress` drives a
`--rg-scroll-progress` custom property on the target through one
passive, rAF-throttled scroll listener, adds the recipe class for
`animate`, and applies a halfway threshold state for show/hide/toggle.

Actions: `show`/`hide`/`toggle` toggle the `rg-interaction-hidden`
class plus `aria-hidden` (and `inert` where the platform supports it)
on the target wrapper; the stylesheet hides the wrapper's child.
`animate` adds `rg-animating` + `rg-recipe-<id>` for the declared
duration (motion token scale; default 200 ms). `scroll-to-anchor`
scrolls the target into view. `open-overlay` marks the target
`rg-overlay-open` (fixed, centered, backdrop-shadow styling), uses a
native `<dialog>`'s `showModal()` when the target contains one, moves
focus into the target, and closes on Escape or a `[data-overlay-close]`
click, returning focus to the source.

**Cycle and thrash safety, by construction.** Actions mutate classes,
attributes, one CSS variable, focus, and scroll position — they never
dispatch synthetic events, so declarations cannot chain: the only
feedback path in the system (state change → trigger) does not exist.
Load/viewport declarations are additionally fire-once, `animate` has a
per-target re-entry guard, and the mutual load-trigger pair (A hides
B, B hides A) is a fixture: both fire once and the engine settles. The
runtime's only layout-adjacent reads are scroll metrics in the
rAF-throttled handler; all writes are class/attribute/variable writes.

**Safe fallbacks.** A recipe id outside the registry is valid data
(R1 validates a bounded identifier, not membership) whose `animate`
execution is a no-op. A declaration whose target is absent at runtime
(viewport-filtered, pattern unavailable) is skipped silently. A
malformed payload parses to no declarations. None of these can throw
into the page.

**Reduced motion.** The runtime checks `matchMedia` at action time:
under `prefers-reduced-motion: reduce`, `animate` is a no-op (content
is already in its final visible state), anchor scrolling is instant,
and state actions (show/hide/toggle/overlay) still work — they are
state, not motion. starter.css independently declares every recipe
animation only under `no-preference` and kills the recipe layer under
`reduce` (CSS-contract fixture, the PX-05 pattern).

**No-JS.** The server render carries no hidden state and no
pre-applied animation state: every effect is runtime-applied, so a
no-JS visitor reads the page exactly as rendered (the MotionReveal
safety property, generalized).

## 3. Measured size (ratified PERF budgets)

esbuild bundle of each island, minified, React external (React is in
the page's shared bundle already), measured on this tree:

| Island                                   | Minified | Gzip    |
| ---------------------------------------- | -------- | ------- |
| Interaction runtime (runtime + compiler) | 4,966 B  | 2,054 B |
| Tabs                                     | 1,473 B  | 737 B   |
| Accordion                                | 1,615 B  | 774 B   |

The runtime island enters a page's render tree only when a block on
that page declares interactions; tabs/accordion only where those
components are used. All figures sit far inside the ratified
≤150 KB initial public JS budget. No new dependency was installed:
IntersectionObserver, matchMedia, classList, and CSS animations met
every requirement — Motion stays an uninstalled candidate, the same
platform-first verdict PX-05 recorded for Embla/Motion.

## 4. Tabs, accordion, timeline — first-class components

Filed forward by PX-04 ("standalone accordion/tabs runtime") and
PX-05, these land as registered components on the existing substrate:

- **`publisher.tabs`** + the `Tabs` island: the APG tabs pattern —
  tablist/tab/tabpanel roles, `aria-selected`, `aria-controls`,
  roving tabindex, ArrowLeft/ArrowRight/Home/End with automatic
  activation. Server render shows **every panel** (no-JS readable);
  the island hides the inactive panels on mount.
- **`publisher.accordion`** + the `Accordion` island: the styled APG
  accordion — header buttons with `aria-expanded`/`aria-controls`,
  region panels labelled by their buttons, ArrowUp/ArrowDown/Home/End
  header navigation, single-open by default with an `allowMultiple`
  option and an `openFirst` initial state. Server render is truthfully
  all-expanded; the island applies the configured initial state.
  `publisher.faq`'s native `<details>/<summary>` accordion is
  untouched and remains the zero-JS option — this is the styled
  variant PX-04 named, not a replacement.
- **`publisher.timeline`**: a semantic `<ol>` of dated entries; an
  ISO calendar date renders as `<time dateTime>`, any other date text
  as plain text (never an invalid `datetime`). Its optional reveal
  reuses PX-05's `MotionReveal` island — the component-scoped motion
  layer — rather than forking a second reveal path.

Items are numbered props (`tab1..4`, `item1..6`, `entry1..6`), the
substrate's established repeatable-item shape (faq's
`question1..6`). A dynamic slot-per-item is not expressible in the
IR's fixed slot fields and is not faked; item titles are styled
text, never headings — the RC4-03 one-heading contract reserves the
heading for the block's own title (the same trade PX-04 recorded).

## 5. Editor interactions — what Puck already does, and the two additions

Puck 0.23 (the pinned editor) already provides drag/drop canvas
editing, an undo/redo history, device viewports, and viewport zoom
controls; the existing VisualEditor config enables drag/duplicate/
delete/insert permissions and the viewport list. Those rows of the
PX-06 scope are **ALREADY** — no code, and no credit taken beyond
verifying the version's API surface.

PX-06's editor work is the two seams that were actually missing:

1. **Visual controls for interactions.** The puck adapter round-trips
   `interactions` as the `__interactions` pseudo-prop with the exact
   presence semantics PX-02 established for `__style` (explicit
   undefined clears; absence preserves the previous block's data), at
   top level and in slot children. `InteractionsInspector` renders it:
   closed selects over the validator's own exported vocabularies
   (trigger/action/duration imported from page-builder — one source
   of truth), target as 'self' plus the layout's block ids, recipes
   from the engine registry, and the 4-per-block cap enforced in the
   UI as the validator enforces it in data. The canvas does **not**
   execute declarations: click/hover triggers would fight Puck's own
   selection model. Execution parity lives on the builder preview
   route, which renders through the public path.
2. **BuilderShell policy threading** (the PX-02 filed-forward item,
   closed). The overview route now derives the site's responsive
   policy server-side (`requestTheme` → the preflight-derived
   `Configuration.responsivePolicy`, re-derived on every read, never
   trusted from stored state) and returns it; BuilderShell stores it
   with the overview and passes it to VisualEditor; the canvas
   BlockStyleScope applies overrides under that policy, defaulting to
   v2 until the overview lands or when a caller provides none.

**Undo/redo integrity** is proven at the layer this repo's harness
owns: Puck's history snapshots are the same `Data` the adapter
converts, and the PX-06 fixtures prove declarations survive
toEditor/fromEditor round-trips losslessly at both levels, survive
duplicate, and that undoing a duplicate (delete of the copy) restores
the original blocks exactly. The full Puck mount stays NOT RUN — the
repo has no component-testing harness for it (PX-02 precedent).

**Multi-select / bulk operations: FILED FORWARD.** Puck 0.23's store
holds a single `itemSelector` and exposes no multi-select API;
layering a parallel selection store over it would fork editor state
(selection the canvas doesn't know about) — the exact failure the
"don't fake it" rule exists to prevent. The blocker is Puck's
selection model; revisit if a future Puck version exposes
multi-selection.

## 6. Privileged-call baseline

PX-06 adds no privileged calls: the overview route's new derivation
goes through `requestTheme`, whose internals were already counted at
their own files. Set-compare of `docs/rc4/privileged-call-baseline.json`
against base main: **616 (file, class) keys on both sides, zero
dropped, zero added**; the only count differences from base are the
composition's own in-lane updates (composition.ts overrideAccess
25→31 from PX-03; public-queries.ts 6→10 from PX-04/PX-05).
`check:privileged-calls` passes.
