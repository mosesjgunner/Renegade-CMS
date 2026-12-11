# SITE-02 PX-07 — Navigation & Global Surfaces: Result

Status: BUILT and parked as one local commit on `v1-site-02-px07-navigation`
(base: fresh main `5603370`). No push, no PR — delivery waits for the
owner's tap.

## What shipped

All surfaces are delivered through the existing global-slot machinery
(page-layouts documents with `surface: 'global'`, rendered from published
snapshots by the frontend layout) — no parallel system.

- **`publisher.navigation` EXTENDED in place.** The shipped field set
  (`link`/`secondaryLink`/`tertiaryLink`) is untouched and the legacy
  rendering is preserved when the new `display` prop is unset; `display:
'menu'` opts into the NavMenu island over six bounded link slots.
- **`publisher.header-nav` (NEW).** Brand link, NavMenu (items 1–6,
  dropdown children 1–3 on items 1–4), CTA button, sticky placement via
  `data-sticky` consumed by starter.css. `contained` variant resolves
  through the PX-02 style cascade.
- **`publisher.mega-menu` (NEW).** Four bounded columns (title, optional
  heading link, four item links), route-state marking via NavCurrentScope.
- **`publisher.breadcrumbs` (NEW).** Home + up to five crumbs + an
  explicit current-page label rendered with `aria-current="page"`. The
  trail is author-declared; nothing is fabricated from the URL.
- **`publisher.footer-nav` (NEW).** Three link columns + legal row
  (legal text, privacy, terms).
- **`publisher.sticky-bar` (NEW).** Message + optional link + optional
  dismiss (per-page-view only; no storage), sticky or static placement.
  Also admitted to the announcement slot.
- **`NavMenu` island** (`src/modules/presentation/NavMenu.tsx`):
  platform-first, zero dependencies. Server render is the truthful no-JS
  state (desktop list + CSS hover/focus-within dropdowns + visible panel,
  toggle `aria-expanded=true`); the island collapses the panel on mount,
  opens with focus to the first panel link, closes on Esc with focus
  returned to the toggle, traps Tab within toggle + panel, closes on
  panel-link activation and on viewport change to desktop. Route-aware
  state matches the shell navigation's semantics exactly
  (`aria-current="page"` exact, `"location"` section prefix, root exact
  only, external links never marked) and is applied client-side on mount
  - popstate so renderers stay server-pure. `NavCurrentScope` gives the
    server-rendered blocks (mega menu, footer) the same marking.
- **Slot admission** (layout template): header += header-nav, mega-menu,
  navigation, sticky-bar; footer += footer-nav, navigation;
  announcement += sticky-bar.
- **starter.css**: the PX-07 section — dropdown on hover + focus-within,
  drawer below 768px (`@media screen and (max-width: 767px)`, written in
  that form so PX-03's lastIndexOf CSS pin keeps finding its own block),
  sticky placement, mega/footer grids on `minmax(min(100%, 12rem), 1fr)`
  tracks, focus-visible outlines in the PX-02 focus color. No horizontal
  overflow at 320px by construction (wrapping flex, minmax(0,…) tracks,
  `overflow-wrap: anywhere`).

Registry: 85 components (80 + 5). The two older pins that count the
registered set (PX-05, PX-06 suites) and the two exact header-palette
pins (CAT-01 freeze, PRE-03 editor) were updated in-lane, per the
standing registration-expectation rule.

## Composition (PX-06 layer)

Base main already contains PX-01..05 via PR #283. The PX-06 layer (parked
commit `8b33898`, 18 files vs composed PX-05 `17a8795`) was applied onto
`5603370`: every pre-existing file in the delta was already byte-identical
on main, and after application all 18 files were cmp-verified against the
parked PX-06 tree. Final state: 14/18 still byte-identical; the 4 that
differ (components.tsx, starter.css, the PX-05/PX-06 test files) differ
only by PX-07's own additive layer — `diff` shows zero removed lines in
the shared source files (the test files carry the 80→85 count pins).

## Proofs

- PX-01..06 fixture suites green on the composed tree before building
  (with PX-07 + RC4-03 contracts: 416/417 first run, the one failure
  being PX-07's own variant assertion, fixed; see below).
- PX-07 unit fixtures (`site02-px07-navigation.test.tsx`, 25 tests):
  legacy navigation rendering preserved; menu mode; unsafe-href dropping;
  header-nav render + sticky data + variant cascade; NavMenu DOM behavior
  (collapse on mount, focus-in on open, Esc close + focus return, Tab
  trap both directions, close on link activation); route marking
  page/location/external; mega-menu, breadcrumbs (incl. the
  fabricate-nothing case), footer legal row; sticky-bar dismiss; slot
  admission; publish equivalence; CSS construction pins. **25/25 PASS**
  (re-run after final formatting: PASS).
- RC4-03 a11y component contracts cover all five new components
  registry-wide (exactly-one-heading, link/button names, landmarks, axe
  wcag2a/aa): PASS as part of the targeted runs.
- Integration (`site02-px07-navigation.integration.test.ts`, dedicated
  `px07_release_acceptance` DB, 195+ migrations): a global header layout
  carrying header-nav + sticky-bar validates, publishes (snapshot
  document addresses `slots.header`), renders through
  `renderPresentation` exactly as the frontend layout re-homes it, and
  survives edit + `rollbackLayout(publish: true)` — blocks deep-equal to
  v1 and the restored snapshot render byte-identical to the original.
  **1/1 PASS** (re-run after final formatting: PASS).
- Full unit suite: **4,303 passed / 2 failed** on first full run — both
  failures were the exact header-palette pins (CAT-01, PRE-03) described
  above, updated in-lane; the three affected files re-run **39/39 PASS**.
  No other failures.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **zero errors**.
- Lint (ESLint `--max-warnings=0`) on all touched files: **clean**.
- `check:privileged-calls`: **PASS**, no baseline change (the PX-07 layer
  adds no privileged calls; baseline stays at main's 621 keys, zero
  drops). One pre-existing ratchet-down candidate on main
  (audience/campaign processEnv) is not part of this delivery.
- Format: repo-wide `format:check` (pinned Prettier 3.6.2) **PASS** on
  the final tree (6 PX-07 files formatted in-lane, affected fixtures
  re-run green afterward).

## NOT RUN (honest labels)

- **Production build: NOT RUN locally** (rig OOM history; GitHub CI is
  the build arbiter).
- **Browser journeys: NOT RUN** (no browser harness in this lane). The
  drawer/focus/route behavior is proven at DOM level in happy-dom
  fixtures; a Chromium save-to-publish journey remains the filed-forward
  proof for the whole SITE-02 chain (same gap PX-06 recorded).

## Filed forward

- Hierarchy-derived breadcrumbs (from `public/hierarchy.ts`): PX-08.
- Sticky-bar dismissal persistence (needs a consent/storage decision):
  PX-09 / privacy work.
- `PublicNavigationBar` (the shell's own details-based menu) left
  untouched; whether it adopts NavMenu semantics is a shell decision,
  not PX-07's.
- Bundle accounting for the NavMenu island in a production build: CI's
  build + the PERF gate own the formal number (PERF budgets govern;
  the island is two small client components, no new dependencies).
