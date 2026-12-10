# PERF-09 — Unified UI, CSS and design-system refinement — RESULT

Base: fresh main `97b328e`. Branch `v1-perf-09-ui-css-refinement`.
One local commit, parked unpushed. Budgets PROVISIONAL throughout —
this lane measures and reports; it claims no budget PASS.

## What the lane did

Two read-only audits (public/theme side, admin/CSS side) inventoried
the design system as it actually is; every load-bearing claim was
re-verified on the tree by the coordinator before anything changed.
The fix set was then limited to what this rig can prove: token
contract repairs, literal discipline in the one global public
stylesheet, a global-rule relocation, one measured render-cost fix
filed forward from PERF-08, and ratchets that pin the audited state.
Everything whose proof needs the production build (restyling,
visual comparison) is filed forward below with its evidence and
fix shape rather than landed unproven.

## Shipped

1. **Token contract completion** (`src/modules/presentation/tokens.ts`).
   The manifest contract (`ThemeTokens`, `src/modules/public/contracts.ts`)
   requires `color.muted` and `spacing.{compact,normal,relaxed}`, and
   `themeStyle()` emits `--presentation-muted` /
   `--presentation-spacing-*` for them — but the package/owner
   override layer had no such keys, so `validateTokens` rejected them
   as unknown and no owner or package could set values the CSS
   already reads. Added all three keys (13 → 16) with defaults equal
   to the shipped neutral-starter manifest values. Muted is held to a
   3:1 contrast floor against canvas/surface (secondary text; the
   shipped default measures ~3.8:1) alongside the existing 4.5:1
   ink/accent and 3:1 focus checks. Also aligned the
   `color.focus` default `#005ea8` → `#0369a1`: every other default
   mirrors neutral-starter value-for-value, and `#0369a1` is that
   theme's focus color (`#005ea8` is renegade-party's own, unchanged
   in its manifest). Additive and backward-compatible: CAT-01's
   frozen-contract suite passes unchanged.
2. **The compact spacing variable is now consumed**
   (`themes/starter.css`). `--presentation-spacing-compact` was
   emitted by every manifest and read by no CSS anywhere; the
   `[data-spacing='compact']` block rule hard-coded `0.75rem`. It now
   reads the variable with the shipped value as fallback, as does
   `[data-spacing='relaxed']` (was a hard-coded `3rem`). Zero default
   rendering change; both steps are now actually themeable.
3. **Accent/highlight literals follow their tokens** (`starter.css`).
   Three `rgba(185,28,28,α)` literals (the light accent decomposed)
   in the primary-button shadows and the form focus ring are now
   `color-mix(in srgb, var(--color-accent) α, transparent)` —
   byte-identical output for the default accent, correct for custom
   accents and in the dark scheme. The `.badge-info` border was the
   _dark_ highlight decomposed (`rgba(56,189,248,0.3)`) applied in
   both schemes; it is now derived from `--color-highlight`
   (documented light-scheme delta: the border takes the light
   highlight's hue at the same 30% strength).
4. **Dead and duplicated starter CSS removed** (`starter.css`).
   `--color-bg-surface-elevated` and `--color-border-subtle` were
   defined in both schemes and consumed by no `var()` anywhere under
   `src/` (verified) — deleted. The two split
   `body[data-theme] main[aria-labelledby='article-title']` rules are
   merged into one block.
5. **Selection color follows the theme** (`(frontend)/layout.tsx`).
   Removed `selection:bg-red-600 selection:text-white` from the body
   class: it fought the stylesheet's own `::selection` (accent
   background, white text) with a fixed `#dc2626`. Selection now
   renders in the active theme's accent.
6. **Portfolio fallback corrected**
   (`creator-studio/PortfolioView.module.css`):
   `var(--presentation-spacing-relaxed, 2rem)` → `3rem`, matching
   the shipped token value (the fallback only fires when no theme
   has set the variable, but it documented a third, divergent value).
7. **Admin focus default relocated** (`admin/writing-canvas.css` →
   `admin/styles/admin-tokens.css`). The admin-wide `:focus-visible`
   outline — the only global keyboard-focus rule in the admin — lived
   in an editor stylesheet; any editor refactor could silently
   remove focus visibility for the whole admin. It now sits in the
   token/global layer with its rationale comment. The Payload layout
   imports tokens after `@payloadcms/next/css` and before
   writing-canvas, so the rule keeps its cascade position.
8. **Discussion tree memoization** (PERF-08 B-F11;
   `community/ForumThreadView.tsx`,
   `community/components/CommentSection.tsx`). `discussionRows()`
   ran inline in both render bodies; it is now `useMemo` on the
   posts/comments identity. Bench: BENCH.md (5.0–6.0 ms of
   main-thread build per keystroke removed at 5,000 posts).
9. **CSS ratchets** (`tests/unit/perf09-css-ratchets.test.ts`,
   `tests/unit/perf09-token-contract.test.ts`). Pin: token parity
   between the two layers; per-file raw-hex and `!important` counts
   in module CSS at or below the audited baseline (may only shrink);
   the focus rule's location; starter.css discipline (no decomposed
   accent literals, no dead palette vars, one article rule); and
   every `--presentation-*` variable consumed by any stylesheet
   under `src/` is produced by a token emitter.
10. **Visual-regression harness** (`tests/visual/`,
    `playwright.visual.config.ts`). Screenshot comparison for the
    public shell at 375/768/1280 with a documented 1% tolerance,
    reusing the gate's deterministic fixtures — deliberately outside
    the release gate (its config only loads `tests/browser`), with
    the baseline procedure and gate-promotion criteria in
    `tests/visual/README.md`. **NOT RUN**: the production build OOMs
    on this rig, so no baselines exist yet.
11. **Surface × state review** (`SURFACE-REVIEW.md` in this
    directory): the nine canonical surfaces mapped to their shells,
    styling dialects and state expression from code. The live
    visual half of that review is NOT RUN (same build constraint)
    and is exactly what the harness in (10) is for.

## Audit headlines (evidence for the filed items)

- 14 CSS files / 2,284 lines under `src/`; the only authored global
  public CSS is starter.css (12,986 B). Compiled global stylesheet:
  134,546 B raw / 18,692 B gzip before, 134,944 / 18,684 after —
  transfer-neutral (BENCH.md).
- 1,458 hard-coded Tailwind palette classes in the public scope;
  159 of them inside `src/modules/presentation` itself.
- Admin TSX: 1,484 raw hex occurrences and 1,632 inline-style lines;
  module CSS outside primitives holds 102 direct `var(--theme-*)`
  uses and (except primitives) zero `var(--admin-*)` uses.
- Primitives are imported by 3 production views; the forms kit by
  15 files; 10 files hand-roll tab state; the tree has exactly one
  pagination implementation (PublishingCenter).

## Filed forward (with evidence, not fixed here)

- **F09-1 — Presentation components bypass the token system.**
  `StarterArticleView.tsx` (78 palette classes), `themes/components.tsx`
  (46), `StarterShell.tsx` footer: the article view, shell and
  widgets render in stone/red Tailwind classes, so owner token
  changes (accent, ink) do not reach them and dark mode is
  implemented twice (starter `--color-*` scheme vs `dark:` classes).
  Fix shape: map stone→`--color-text-*/--color-bg-*/--color-border`
  and red-600→`--color-accent` in the three files, dropping `dark:`
  duplicates. **Why not here:** it is a rendered-output change on
  the flagship public surfaces and this rig cannot produce the
  screenshot proof (build OOM); landing it unproven is how a theme
  regression ships. Proof path: the `tests/visual/` harness with
  baselines under both bundled themes × both schemes.
- **F09-2 — Universal transition override.**
  `starter.css` `body[data-theme] * { transition-duration:
var(--presentation-motion-duration, 0ms) }` beats `.btn` and
  `.surface-card` transitions, and since the token is unset by
  default, hover transitions are silently instant on every public
  page. Fix shape: narrow the selector to theme-owned elements.
  **Why not here:** restoring motion is a visible behavior change
  needing the same screenshot/interaction proof as F09-1, and it
  touches the meaning of a persisted owner token (validated values
  0–200 ms) — narrow the selector only, never the default.
- **F09-3 — Custom tokens are ignored in the dark scheme (owner
  decision).** The `--presentation-*` → `--color-*` remap in
  starter.css exists only under `prefers-color-scheme: light`
  (deliberate when written: "the bundled dark palette remains
  explicit"). A dark-scheme visitor never sees owner colors.
  Options: apply the remap in dark too (contrast is only validated
  against light backgrounds today), or add dark token variants
  (additive schema change to persisted data). This is a product
  call about what a theme promises, not a defect fix.
- **F09-4 — ThemeCenter token migration.** Worst module-CSS
  offender (45 hex, 5 `!important`, 0 `--admin-*`); its brand accent
  `#aa1d2f` has no `--admin-*` token (an `--admin-accent` decision
  is required), and its `!important`s exist only to beat its own
  broad `.center …` descendant rules. Migration map is mechanical
  but parity needs a live Payload-shell check this rig cannot run
  against a build.
- **F09-5 — Primitives/forms adoption (UX-owned).** The double
  save-state/validation kits (primitives vs forms), showcase-only
  LoadingSkeleton/ValidationSummary, zero-consumer
  `focusFieldBySelector`, hand-rolled headers/empty states in the
  registered Payload views, and the missing shared Tabs primitive
  (10 hand-rolled) are all counted in SURFACE-REVIEW.md. UXF-011
  already files kit adoption to the UX program; this lane adds the
  measurements, not a second owner.
- **F09-6 — CommunityModerationCenter dual-shell registration.**
  Still registered as a Payload view (`payload.config.ts:74`) and
  mounted in the frontend shell (`(frontend)/moderation/page.tsx`);
  its Tailwind classes are inert in the Payload shell (that layout
  imports no Tailwind). UX-01 de-registered five dual paths after
  proving them frontend-served; moderation was not among them.
  Disposition needs the same live shell proof, then either
  de-registration (precedent) or a token-based restyle.
- **F09-7 — ImageEditorModal token + reduced-motion pass.** 47 hex,
  30 `var(--theme-*)` with hex fallbacks, and an infinite spinner
  animation with no `prefers-reduced-motion` guard. Bounded and
  mechanical; grouped with F09-4 as the module-CSS migration wave.
- **F09-8 — Arbitrary type sizes.** 42 of 52 arbitrary-value classes
  in the public scope are `text-[10px]`/`text-[11px]`; styles.css
  has no `@theme` block. Adding `--text-*` scale tokens plus a
  class sweep is a deliberate small pass of its own.

## Gauntlet (final tree)

| Leg                                                      | Result                                                                                                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| format:check (repo-wide, pinned Prettier 3.6.2)          | PASS                                                                                                                                      |
| lint (`eslint . --max-warnings=0`)                       | PASS                                                                                                                                      |
| typecheck (4 GB heap cap)                                | PASS                                                                                                                                      |
| Unit suite (`npm run test`)                              | PASS — 465 files / 3,837 tests (incl. the 9 new PERF-09 tests)                                                                            |
| Ratchets (boundaries / import-cycles / privileged-calls) | PASS — 0 new boundary violations, no new cycles, privileged-call baseline clean                                                           |
| Targeted integration                                     | NOT RUN — lane touches no API route, server contract or migration; behavior pinned by unit characterization (same disposition as PERF-08) |
| Production build                                         | NOT RUN — OOM ceiling on this rig; CI arbitrates                                                                                          |
| Browser gate                                             | NOT RUN — needs the build; CI arbitrates                                                                                                  |

## Anomalies

- None. No guard stops. HARD-10 ran concurrently; heavy legs were
  serialized (this lane claimed the gauntlet slot in its progress
  log first).
