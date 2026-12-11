# SITE-02 PX-02 — Design system & responsive inspector (result)

**Packet:** V1-SITE-02.PX-02 — design system and responsive inspector
(SITE-02 draft §8 PX-02 row), **composed with PX-01 Revision R1**
(see §1).
**Base:** `dc545d841d3b004a03f10983ecbfc1a23cc898cd` (GitHub main).
**Branch:** `v1-site-02-px02-design-inspector` — one local commit;
**no push, no PR** (delivery is the owner's tap, per standing rule).
**Design record:** `DESIGN.md` in this directory.

## 1. Delivered

This commit carries **two layers** so the packet is self-contained
against main:

- **PX-01 Revision R1 (composed byte-identically):** PX-01 is parked
  unmerged (commit `58e6816`); its full diff is applied here verified
  per-file with `cmp` (10/10 files). Whichever packet merges first
  carries R1; the other's identical hunks compose out.
- **PX-02 (this packet):**

| Piece                                       | Where                                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pure style engine (cascade + compiler)      | `src/modules/presentation/style-engine.ts` (new)                                                                                                                               |
| `variantStyles` declaration (optional)      | `ComponentDefinition` in `src/modules/public/page-builder.tsx`                                                                                                                 |
| `BlockStyleScope` wrapper                   | `src/modules/presentation/BlockStyle.tsx` (new)                                                                                                                                |
| Policy parameter + scope wiring             | `renderPresentation` (`document.tsx`), `renderLayout` (`page-builder.tsx`), `PublicLayout` prop                                                                                |
| `responsivePolicy` derivation               | `lifecycle.ts` preflight                                                                                                                                                       |
| Callers                                     | `(frontend)/layout.tsx` regions, home + `[...path]` pages (via `requestTheme`), builder preview page                                                                           |
| CSS consumption (5 properties × 7 contexts) | `themes/starter.css` (appended section)                                                                                                                                        |
| `__style` adapter round-trip                | `puck-adapter.ts`                                                                                                                                                              |
| Style inspector                             | `StyleInspector.tsx` (new) + `VisualEditor.tsx` field/canvas wiring                                                                                                            |
| Fixtures                                    | `tests/unit/site02-px02-design-inspector.test.tsx` (new, 23 tests)                                                                                                             |
| Evidence                                    | this directory (`DESIGN.md`, this file)                                                                                                                                        |
| PERF-09 token contract                      | **honored, not forked** — `tokens.ts` untouched by PX-02; compiled values reference the existing `--presentation-*` variables; the muted 3:1 gate and focus default are pinned |

The engine's cascade is defaults → variant layer → instance props →
breakpoint overrides → state overrides; the compiler emits only
allowlisted `var(--presentation-*)` references and stylesheet
constants — layout data never becomes CSS text. Under policy v1 (or
no overrides) rendering is **byte-identical** to the pre-PX-02
renderer.

## 2. Proof

- **Baseline first:** PX-01 fixture suite on the composed tree
  before building: **18/18 PASS**.
- **PX-02 fixtures: 23/23 PASS** —
  cascade precedence (defaults < variant < props < breakpoint <
  state), reset/inherit-by-absence semantics, compiler allowlist and
  determinism, **brand change propagating** through token → engine →
  compiled reference (PERF-09 gates re-checked), mobile-only
  override scoping, two-block non-leakage, v2 wrapper emission with
  accessible-state classes for all groups, **v1/no-policy byte-
  identical output**, preview/publish equivalence across both render
  paths, starter.css consumption completeness (every group ×
  property), adapter round-trips (top-level + slot child, explicit
  clear), inspector surface (exactly the five styleable properties,
  Inherit + resets), preflight policy derivation (v1 default; v2
  adopted from a package that declares it).
- **Regression sweeps (unit):** pre-01, pre-03, pre-04, pre-06,
  s2-09, rc404-wordpress-theme, perf09 ratchets — **68/68 PASS**;
  pre-05, perf09 token contract, s2-01…s2-08, s2-10, s2-11 —
  **98/98 PASS**; pre-00 + CAT-01 freeze — **18/18 PASS**.
- **Integration (touched seams):** dedicated
  `px02_release_acceptance` database, 195/195 migrations —
  page-builder-acceptance, pre-01-theme-lifecycle,
  pre-06-presentation-pass-gate, rc404-presentation-journeys:
  **15/15 PASS**.
- **Typecheck:** full `tsc --noEmit` (4096 MB heap) — exactly **one**
  error, the base's pre-existing defect (§4); **zero errors in
  PX-01/PX-02 files**.
- **Lint:** ESLint `--max-warnings=0` on every PX-02-touched source
  file — **clean**.
- **Format:** repo-wide `format:check` with the pinned Prettier
  3.6.2 — **PASS** (six PX-02 files reformatted, fixtures re-run
  green after formatting: 54/54).

## 3. NOT RUN (honest labels)

- **Production build — NOT RUN locally** (this rig OOMs production
  builds; GitHub CI is the build arbiter, as in prior packets).
- **Full Puck editor mount / browser journeys — NOT RUN** (no
  component-testing harness exists in the repo): the inspector is
  proven by server-rendered markup fixtures, adapter round-trip
  fixtures, and typecheck.
- **Main's `verify:release`** — red on the base for an unrelated
  reason (§4); not this packet's gate to fix.

## 4. Base defects recorded (not chased)

- `src/app/(frontend)/api/admin/interviews/route.ts(2,27)` —
  **TS2614**: `Module '"payload"' has no exported member
'Interview'`. The file arrived with the dots' #272 (commit
  `14eaa39`) and is untouched by this delivery; independently
  reproduced on pristine `dc545d8` by the PX-01 and verify-fix lanes.
- Main's upgrade-rehearsal verify failure (HARD-12
  `operations-queue-samples` vs the frozen boundary schema) — owned
  by the verify-fix lane.

## 5. Filed forward

- **BuilderShell policy threading:** the editor canvas applies
  overrides under v2; threading the site package's actual derived
  policy into the builder shell is the recorded follow-up
  (DESIGN.md §6).
- **Variant adoption → PX-04:** shipped components declaring
  `variantStyles` for their named variants (mechanism + fixtures
  delivered here).
- **PX-03** (layout/pattern composition) builds on this contract as
  sequenced.
