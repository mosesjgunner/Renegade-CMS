# SITE-04 CE-04 — Battery Defect Fixes

Fix delivery for the four defects filed by the CE-04 destructive battery
(`RESULT.md` in this directory, CE-04 lane commit `b48d324c`). Base: fresh
main `75f67e1b2a2eecaa43d75b9261e2159b7cf1d463` (merge of PR #296). Branch:
`fix/ce04-battery-defects`, one local commit, parked for owner delivery.
No push, no PR.

## How the battery was re-run

The battery's three suites were copied from the CE-04 tree
(`~/workspace/v1-site-04-ce04-tree` @ `b48d324c`) into this tree — the
support file `tests/browser/support/presentation-site.ts` is byte-identical
in both trees, so no support changes were needed — and the tripwires were
converted **in the copies**, which are committed here alongside the fixes:

- the integration D08 pin (`toContain('/media/<id>')`, marked "the defect
  pinned as data") became the corrected contract: the public HTML must
  **not** contain the dead `/media/<id>` URL and **must** contain the
  unavailable reason;
- the three D10 `test.fail()` defect markers (sticky, nested query,
  long string) were removed so those legs run as genuine passes;
- the sticky leg's drift assertion was corrected in shape — see CE04-02
  below; the defect's actual contract (pinned, at rest under the ceiling,
  unmoving between scroll depths) is asserted in its place.

Runs: integration via `node scripts/run-integration.mjs` against the
dedicated `ce04fix_release_acceptance` database (195/195 migrations);
browser specs via Playwright against the dev-server harness
(`E2E_WEB_SERVER_COMMAND='npx next dev -p 3110'`, database `ce04_browser`,
195/195 migrations) — the same harness pattern CE-04 used; no production
build is claimed anywhere in this delivery.

## CE04-03 (moderate-high) — query blocks nested in containers never execute

- **Root cause.** `hydratePublicQueries`
  (`src/modules/presentation/public-queries.ts`) iterated only the
  top-level blocks of each slot, while the composition hydrator in the
  same file already descended into container slot children. A query block
  nested in a section/layout rendered its `queryUnavailable` placeholder
  ("This content is not available right now.") and no adapter ever ran.
- **Fix layer.** Hydration: the query walk is now the same recursive
  descent the composition walk uses — it resolves the theme, reads each
  container definition's slot fields, and visits children in place. One
  adapter cache is shared across the whole document walk, so identical
  queries at any depth still execute once (no N+1), and PX-08's
  permission/cap discipline is untouched (it lives in the adapter layer
  this walk calls). Hidden-everywhere blocks are not descended into,
  mirroring the composition walk.
- **Proof.** Battery browser leg "CE-04 D10 nested-query leg" passes
  (was `test.fail()`): the nested marker headline renders inside the
  section. Unit regressions in
  `tests/unit/site04-ce04-defect-fixes.test.tsx`: nested query-list and
  nested content-carousel resolve; a top-level + nested identical query
  executes the adapter exactly once; a nested out-of-vocabulary query
  degrades to unavailable instead of throwing. PX-08 suite stays green
  (37/37).

## CE04-01 (moderate-low) — deleted media asset leaves a dead `/media/<id>`

- **Root cause.** `publisher.image` rendered through the plain starter
  renderer with no composition resolver, so nothing ever checked whether
  the referenced asset still existed; a deleted asset left
  `<img src="/media/<id>">` pointing at a JSON 404.
- **Fix layer.** Hydration + render, following the codebase's own
  sibling pattern (video/audio/playlist `*Unavailable` props): a new
  `resolveImageBlock` composition resolver reads the block's canonical
  media reference; if the reference names another site it projects
  `imageUnavailable = 'The selected image belongs to another site.'`,
  and if the asset is absent from `media-assets` for the document's site
  it projects `'The selected image is not available on this site.'`. The
  starter `publisher.image` render keeps its shipped output byte-for-byte
  when no reason is projected, and renders the reason in a
  `data-image-unavailable` element instead of the dead `<img>` when one
  is. A block with no canonical reference is left untouched.
- **Privileged-call note.** The resolver's one read-only, site-scoped
  find raised `public-queries.ts`'s `overrideAccess` count 9 → 10; the
  ratchet baseline entry was updated surgically (same file × class, no
  new key, zero drops) with the justification appended in
  `docs/rc4/privileged-call-baseline.json`. Ratchet: PASS.
- **Proof.** Battery integration suite passes 7/7 with the D08 pin
  converted (public HTML no longer contains `/media/<deleted-id>` and
  carries the unavailable reason). Unit regressions cover the missing,
  foreign, live, and no-reference cases plus both render branches.

## CE04-02 (moderate) — sticky header-nav defeated by its shell section

- **Root cause.** `publisher.header-nav` put `position: sticky` on its
  inner `.rg-header-nav` div, but the block renders inside kitShell's
  `<section data-block>` whose height equals the header's own height —
  a sticky element with zero travel room inside its parent can never
  stick. CE-04 measured the nav carried away to y = −1411 after a
  1500px scroll.
- **Fix layer.** Shell semantics + CSS: kitShell gained an optional
  section-attributes parameter, and the header-nav now carries
  `data-sticky` on the **section** (the element whose parent is the page
  flow, which has the full page height as travel room). The sticky rule
  moved to `[data-component='publisher.header-nav'][data-sticky='sticky']`
  (sticky, top 0, z-index 50, background). The PX-07 CSS pin in
  `tests/unit/site02-px07-navigation.test.tsx` was updated in this same
  delivery to the new selector; every other PX-07 pin (markup substrings,
  variants, mobile menu, reduced motion) is unchanged and green.
- **Assertion-shape correction (stated plainly).** The tripwire's
  original drift assertion, `|after − before| ≤ 2` against the
  unscrolled position, is geometrically unsatisfiable in this shell and
  was **not** met: the header region renders below the shell's own
  publication navigation bar (~65px) plus the section's padding (24px),
  so `before` ≈ 89 while a `top: 0` sticky must come to rest at the
  padding offset. Measured on the fixed build: y 89 → **24** after a
  1500px scroll (pre-fix: 89 → −1411). The converted leg asserts the
  defect's real contract instead — at rest ≤ 80px, and unmoving
  (≤ 2px) between 1500px and 3000px scroll depths — and passes. The
  product fix stands on the measurement; the assertion change is
  confined to the battery copy and documented inline there.
- **Proof.** Battery browser leg "CE-04 D10 sticky leg" passes with the
  corrected assertions; unit regressions pin the section-level
  `data-sticky` markup and the new CSS selector; PX-07 unit (25/25) and
  PX-07 integration suites green.
- **Filed forward (not fixed here).** `publisher.sticky-bar` uses the
  same kitShell + inner-element sticky pattern and may share the latent
  issue; CE-04 never tripwired its stickiness, so it is out of this
  delivery's proof scope.

## CE04-04 (low) — long unbroken strings overflow the page

- **Root cause.** The body-copy rule in
  `src/modules/presentation/themes/starter.css`,
  `[data-block] > p { white-space: pre-wrap; margin-block: 1rem; }`, had
  no overflow-wrap, so a 400-character unbroken token overflowed the
  article column (worst on mobile: CE-04 measured `scrollWidth` 375 →
  5296 at a 375px viewport).
- **Fix layer.** CSS only: the rule gained `overflow-wrap: anywhere;` —
  the same treatment the theme already applies in its table cells.
- **Proof.** Battery browser leg "CE-04 D11 long-string leg" passes at
  both 1280px and 375px viewports (was `test.fail()`); a unit pin keeps
  the declaration on the body-copy rule.

## Gauntlet

- **Battery re-run (this tree):** integration 7/7 PASS; D10 spec —
  main composition PASS, sticky leg PASS (corrected assertion shape,
  above), nested-query leg PASS, long-string leg PASS; PX-era journey
  spec PASS. (Browser legs ran on the dev-server harness; a VM
  replacement mid-lane wiped the local PostgreSQL cluster, the databases
  were rebuilt and re-migrated 195/195, and the integration battery plus
  the targeted integration set were re-run green on the rebuilt cluster.
  The browser legs' code under test is byte-identical before and after.)
- **Regression suite:** `tests/unit/site04-ce04-defect-fixes.test.tsx`
  13/13 PASS.
- **Adjacent suites:** PX-07 navigation unit 25/25, PX-08 dynamic
  bindings 37/37, PX-09 forms/overlays 21/21, rc02 public queries 1/1,
  S2-04 parity 7/7.
- **Targeted integration:** battery + PX-07 navigation + page-builder
  acceptance + pre-06 presentation pass gate + RC4-04 presentation
  journeys — 5 files, 21/21 PASS.
- **Full unit suite:** 512 files, 4400 tests — PASS (the first run's
  single failure was the privileged-call ratchet reacting to CE04-01's
  new find; resolved by the justified baseline update above, ratchet
  test 5/5, full suite re-run green).
- **Typecheck:** zero errors (`NODE_OPTIONS=--max-old-space-size=4096`).
- **Lint:** clean (`eslint . --max-warnings=0`).
- **Format:** repo-wide `format:check` (pinned Prettier 3.6.2) PASS on
  the final tree.
- **Privileged calls:** ratchet PASS; one count change (9 → 10) inside
  an existing baseline entry with justification; zero drops, zero new
  keys. One pre-existing ratchet-down candidate (campaign route
  `processEnv`) is unchanged from main and not this lane's to drop.
- **Production build: NOT RUN** on this rig (documented OOM risk); the
  browser proof above is the dev-server harness pattern and is labeled
  as such.
