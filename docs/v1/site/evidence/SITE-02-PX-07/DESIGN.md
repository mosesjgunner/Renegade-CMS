# SITE-02 PX-07 — Navigation & global surfaces: DESIGN

**Packet:** PX-07 (draft §8): "Header/footer/menu/mega menu/drawer/
breadcrumbs/sticky controls through existing global slots.
Keyboard/mobile focus, route-aware state, rollback." Deps PX-02, PX-03.
**Base:** fresh main `5603370` (PX-01..05 chain merged via #283) with the
parked PX-06 layer (commit `8b33898`, 18 files vs composed PX-05
`17a8795`) composed on top — every pre-existing file in that delta is
byte-identical on main, so the layer applied as a clean patch and all 18
files cmp-verified byte-identical to the parked PX-06 tree.

## What exists already (PX-00 gap matrix, Navigation rows)

- Global regions machinery is real: `page-layouts` documents with
  `surface: 'global'` and slot ∈ {header, announcement, cta, footer} are
  rendered from their **published snapshots** by the frontend layout
  into `StarterShell` — snapshot-backed, so the presentation rollback
  path governs them. PX-07 adds components _into_ that machinery; it
  builds no parallel system.
- The shell's own `PublicNavigationBar` (site-settings navigation) is a
  separate, already-accessible surface (details-based mobile menu,
  aria-current). It is not touched.
- `publisher.navigation` was a 3-link generic-factory block (EXTEND).
  Header/footer as blocks: ALREADY only as shell regions. Mobile
  drawer, mega menu, sticky header: NEW. Breadcrumbs: EXTEND
  (`public/hierarchy.ts` exists; no block). Legal/footer links: EXTEND.

## Decisions

1. **One island for menu behavior — `NavMenu.tsx`.** Following the
   PX-05/PX-06 island pattern (Tabs, Accordion): the server render is
   complete and truthful with no JavaScript (desktop list visible,
   mobile panel visible, toggle states `aria-expanded="true"`); the
   island then collapses the panel, wires the drawer (open → focus
   first link; Esc → close + focus returns to the toggle; Tab cycles
   within toggle+panel while open; link click closes; switching to the
   desktop breakpoint closes), and marks the current route. Desktop
   dropdowns are CSS hover/focus-within, the PublicNavigation pattern —
   keyboard users reach child links by Tab, which reveals the panel via
   `:focus-within`. No library (Radix/Floating UI stay uninstalled
   candidates per PX-00; platform-first holds).
2. **Route-aware state is client-marked, honestly.** Block renderers
   are server-pure and do not know the request path (the same reason
   PX-06's canvas does not execute interactions). The islands mark
   `aria-current` on mount (and on `popstate`) from
   `window.location.pathname`, using the shell navigation's semantics
   (exact match → `page`, section prefix → `location`). Block links are
   plain anchors (the factory pattern), so public navigation is a full
   document load and the marking is fresh on every page. A shared
   `NavCurrentScope` wrapper gives the purely-server blocks (mega
   menu, footer nav) the same marking without forking the logic.
3. **Bounded numbered props, as the substrate requires.** The field
   vocabulary has no repeatable type; menus use numbered `link` fields
   (the shipped link/secondaryLink/tertiaryLink pattern): header-nav
   items 1–6, dropdown children 1–3 on items 1–4; mega-menu columns
   1–4 × items 1–4; footer columns 1–3 × items 1–4; breadcrumbs home +
   crumbs 1–5 + an explicit current-page label. Unfilled slots render
   nothing; a block with nothing filled falls back to the generic
   body/query rendering it shipped with.
4. **`publisher.navigation` keeps its legacy rendering.** The override
   keeps the exact legacy field set and only adds fields (the PX-04
   rule). With `display` unset (every already-published layout) it
   renders the shipped 3-link nav; `display: 'menu'` and the three
   added link slots are opt-in new behavior.
5. **Slot admission is part of the delivery.** The layout template's
   global slots admitted only cta/rich-content/newsletter-cta/pattern.
   PX-07 admits: header ← header-nav, mega-menu, navigation,
   sticky-bar; footer ← footer-nav, navigation; announcement ←
   sticky-bar. Breadcrumbs and mega menus also live in page `main`
   (already all-components). Without this the blocks could never be
   placed in a global region — the packet's core requirement.
6. **Sticky is a property, not a hack.** `sticky` selects on
   header-nav and sticky-bar map to a `data-sticky` attribute consumed
   by starter.css (`position: sticky; top: 0`) under the v2 responsive
   policy's block wrapper, same cascade family as PX-02/PX-03. The
   sticky-bar's dismissal is per-page-view state only — no storage is
   written and none is faked; the bar returns on the next load, which
   the field help states plainly.
7. **Headings discipline.** Nav blocks render their block title via
   the shared kit shell (at most one heading, the RC4-03 contract);
   brand text, column titles, and crumb labels are styled text or
   links, never headings.

## Components

| Component               | Disposition | Shape                                                                                                              |
| ----------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `publisher.navigation`  | EXTEND      | legacy 3-link render preserved; `display: menu` renders the NavMenu island; +3 link slots (6 total)                |
| `publisher.header-nav`  | NEW         | brand link + NavMenu (items 1–6, dropdown children on 1–4) + optional CTA + sticky select; the global-header block |
| `publisher.mega-menu`   | NEW         | 4 link columns with column heading links, grid panel, current-marked                                               |
| `publisher.breadcrumbs` | NEW         | home + up to 5 crumbs + explicit current label (`aria-current="page"`), `<ol>` semantics                           |
| `publisher.footer-nav`  | NEW         | 3 link columns + legal line + privacy/terms links; the global-footer block                                         |
| `publisher.sticky-bar`  | NEW         | message + optional link + optional dismiss (island); sticky-top placement for the announcement slot                |

Registry: 80 → 85 components; the PX-05/PX-06 count pins are updated
in-lane (the registration-expectation rule).

## Proofs (fixtures + integration)

- PX-01..06 suites green on the composed tree before building.
- PX-07 unit fixtures: legacy navigation byte-shape preserved;
  menu-mode render; header-nav items/children/CTA/sticky attrs;
  drawer behavior in a DOM (collapse on mount, open focuses first
  link, Esc closes + refocuses toggle, Tab trap, link click closes);
  route marking (exact → page, prefix → location, external untouched);
  mega-menu columns; breadcrumbs semantics (aria-current on the
  explicit current item only); footer columns + legal row; sticky-bar
  dismiss; registry count 85; slot admission lists; starter.css
  completeness (drawer/dropdown/sticky rules, ≤767px single-column,
  minmax(0,…) tracks); no-overflow construction pinned by CSS text.
- Integration (dedicated `px07_release_acceptance` DB): a global
  header layout carrying header-nav survives save → publish → edit →
  `rollbackLayout` (the composition service's global-region rollback)
  with the rendered output restored; the published snapshot renders
  the block through `renderPresentation`.

## Filed forward

- Hierarchy-derived breadcrumbs (auto-trail from `public/hierarchy.ts`)
  belong to PX-08's dynamic bindings — a resolver-backed mode, not
  faked here; PX-07 breadcrumbs are author-declared.
- The shell's `PublicNavigationBar` could adopt the NavMenu drawer
  behavior; it is a working accessible surface today and stays
  untouched (no unrelated refactor).
- Sticky-bar dismissal persistence (per-visitor, consent-aware) is a
  PX-09/privacy question, not silently added here.
