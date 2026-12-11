# SITE-02 PX-03 — Result: layout & pattern composition

Packet: V1-SITE-02 §8 PX-03. Status: **BUILT, parked as ONE local
commit — no push, no PR** (pushes wait for the owner's tap).
Design: `DESIGN.md` in this folder.

## 1. Base, branch, composition

- **Base**: fresh GitHub main `01e71c1` (merge of #278; fetched and
  verified before the worktree was cut — main's verify is green again
  at this tip).
- **Branch / worktree**: `v1-site-02-px03-layout-patterns` in
  `~/workspace/v1-site-02-px03-tree`.
- **Composition**: PX-02's commit `44076d2` (which itself composes
  PX-01 R1) cherry-picked `--no-commit` onto the base; all 26 files
  cmp-verified **byte-identical** to the PX-02 tree before any PX-03
  edit. Main's delta since PX-02's base (`dc545d8..01e71c1`) touched
  none of the 26 files. Baseline on the composed tree before PX-03
  work: PX-01 suite 18/18 + PX-02 suite 23/23 PASS.
- The single commit = composition + PX-03 layer (whichever of
  PX-01/PX-02/PX-03 pushes first carries the earlier work; identical
  hunks compose out).

## 2. What was built (with proofs)

- **Four bounded container primitives** — `publisher.section`,
  `publisher.stack`, `publisher.flex`, `publisher.grid` — each one
  `children` slot + the shared style field set, registered in both
  themes. Proof: unit fixtures (registration in both themes, nested
  layouts validating clean, public rendering markup for each
  primitive, hidden-child filtering, container-as-child renders
  unavailable) — 23/23 in
  `tests/unit/site02-px03-layout-patterns.test.tsx`.
- **starter.css PX-03 section**: stack/flex/grid rules on the theme
  spacing tokens; fixed grids `minmax(0, 1fr)` tracks, mobile
  single-column collapse ≤767px, children `min-width: 0` — the 320px
  no-overflow construction, pinned by fixture text.
- **R1 nesting ruling enforced and pinned at every bound**: 20/slot
  and container-in-container and editorial-as-child were already
  pinned by PX-01; PX-03 adds the previously unpinned bounds — 100
  top-level, 256 KB — and proves enforcement at the **publish gate**
  (`publishLayout` throws) and the **import gate**
  (`validatePresentationImport` flags an over-limit nested layout).
  No limit was raised.
- **Pattern machinery** (`composition.ts`): `getPatternUsage` (deep
  usage map), `duplicatePattern` (deep id remap, draft),
  `searchPatterns` (pure name/category search),
  `previewTemplateSync` (the sync merge extracted to a pure
  computation shared by preview and apply), `layoutBlocksDeep`.
- **Pattern instance styling**: `publisher.pattern` declares the five
  R1 style properties; instance overrides validate and compile under
  `core-responsive-v2` and stay bare under v1 (fixtures); both
  instance roots carry the `[data-block]` attribute set.
- **Four latent defects fixed** (all the same shape — slot children
  invisible to a top-level-only scan/copy):
  1. `instantiatePattern` snapshot shallow copy → duplicate child
     ids + aliasing on double insertion of a nested pattern.
  2. `applyLayoutAction` duplicate shallow copy → same aliasing for
     containers.
  3. `checkLayoutDeletionSafeguards` top-level-only pattern scan → a
     pattern linked only inside a container was deletable while in
     use.
  4. Import: `remapPatternReferences` + the pattern-dependency scan
     were top-level only → nested instances kept the SOURCE pattern
     id after import (cross-site reference) and were never flagged
     as dependencies.
     Proofs: unit fixtures for 1–2; integration for 3–4.

## 3. Gauntlet

- **PX-03 unit fixtures**: 23/23 PASS.
- **Integration** (fresh `px03_release_acceptance` DB, 195/195
  migrations via `payload migrate`): PX-03 integration **4/4 PASS**
  (nested pattern create → snapshot+linked instantiate → save →
  publish; deep usage map; deep deletion safeguard; duplicate;
  rollback deep-equal; preview→sync identical report with a
  no-write proof; export/import nested-reference round trip) and
  pre-04 integration re-run **5/5 PASS** (composition.ts is touched).
- **Adjacent unit suites**: PX-01 18/18, PX-02 23/23, pre-04 17/17,
  s2-05 7/7, s2-06 7/7, s2-07 7/7, s2-08 6/6, page-builder 3/3,
  pre-03 4/4, pre-06 13/13, CAT-01 freeze 10/10, RC4-03 a11y
  component contracts **166/166** (the new primitives render clean
  under the axe contracts with no exclusion entries).
- **Full unit suite**: 4,024 tests — the first full run reported
  **4,023 passed / 1 failed**; the failure was located by a batched
  re-run (three batches, logs kept) as the RC4-14 privileged-call
  ratchet: this packet's new composition services raised
  `composition.ts` overrideAccess occurrences 25 → 31. The baseline
  entry was updated in this same delivery with the justification
  extended (the ratchet's own rule), and the ratchet suite re-runs
  **5/5 PASS**; every other suite in the batched re-run passed
  (1,147 + 1,346 + 1,530).
- **Typecheck**: full `tsc --noEmit` with
  `NODE_OPTIONS=--max-old-space-size=4096` — **exit 0, zero errors**
  (main was type-clean at `01e71c1` and stays that way).
- **Lint**: ESLint `--max-warnings=0` on every PX-03-touched source
  and test file — clean.
- **Format**: repo-wide `npm run format:check` (pinned Prettier
  3.6.2) — **PASS** ("All matched files use Prettier code style!").

## 4. NOT RUN (honest labels)

- **Production build: NOT RUN locally** (rig OOM on this VM; CI is
  the build arbiter, per the standing pattern).
- **Browser journeys / live viewport proof: NOT RUN** — no browser
  harness in this lane. The 320px no-overflow claim rests on the CSS
  construction (minmax(0,…) tracks, `min-width: 0` children, mobile
  single-column collapse) pinned by fixture text + rendered-markup
  fixtures, not on a measured viewport.

## 5. Filed forward to PX-04+

- **Pattern named-variant selection**: instances cannot yet select a
  named variant — that waits on PX-04's variantStyles adoption (the
  R1 declaration layer exists; no shipped component consumes it).
  Instance-level R1 overrides (this packet) are the scoped-override
  mechanism in the meantime.
- **§3.2 long tail**: constrained positioning, sticky, transforms,
  aspect ratio, overflow modes, min/max dimensions — not expressible
  in the frozen typed style vocabulary; they need a contract
  decision (a future recorded revision), not unvalidated props.
- **Pattern change-impact preview**: patterns resolve live at render,
  so there is no per-page sync to preview; the usage map + deletion
  safeguard delivered here are the impact surface. (Template sync —
  where a preview is meaningful — got one.)
- **Copy/paste across pages**: duplicate within a layout and pattern
  snapshot insertion cover copy semantics in the current seams; a
  clipboard-style cross-page paste has no existing seam and was not
  invented here.
