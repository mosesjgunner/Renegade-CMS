# SITE-02 PX-08 — Dynamic bindings and queries: RESULT

**Packet:** V1-SITE-02.PX-08 (draft §8; deps PX-01, PX-03). **Base:**
fresh GitHub main `56033706ba0334e8e091974519da2c63934f6c4c` (merge of
PR #292), with the PX-06 layer composed from parked commit `8b33898`
before this packet's work began. NOT 1.0 scope (adoption
reconciliation, 2026-12-11); ratified PERF budgets govern.

## Composition verification (PX-06 layer onto main 5603370)

Main did not move on any of the 18 PX-06 layer paths relative to the
layer's composed base `17a8795` (main carries the PX-01..05 chain via
merged PR #283; PR #292 touched no presentation paths). Per-file
diffs against parked `8b33898`:

- 14 of 18 layer files are byte-identical to the parked PX-06 tree.
- `themes/components.tsx` and `themes/starter.css` differ only by
  PX-08's own additive sections (starter.css: 0 removed lines).
- The PX-05 and PX-06 fixture files differ only by the registry-count
  pin 80 → 84 (PX-08's four new components), updated in-lane with
  explanatory comments — registrations and their expectation lists
  kept together.

## What was built

- **One adapter layer** (`src/modules/presentation/query-adapters.ts`)
  behind the frozen R1 bounded-query vocabulary. `runPublicQuery`
  re-validates and clamps stored queries at execution time
  (collections {content, events, albums, discussions}, limit 1..24,
  sort, tag); an out-of-vocabulary collection resolves to an explicit
  unavailable state, never a throw. One `payload.find` per distinct
  query (fetch bounded at limit × 4, hard cap 96, because the
  permission filter is in-memory); a per-document cache makes blocks
  carrying the identical query share one find — no N+1 by
  construction, proven by query-count fixtures.
- **The tag filter now applies.** The legacy inline resolver ignored
  `query.tag`; the adapter applies it (in-memory over the projected
  tag names, case-insensitive). The vocabulary's promise is kept.
- **Permission-aware projection**, unchanged in substance from the
  existing discipline: same site, `canDiscoverPublic`, no
  `requiredEntitlement`, forum discoverability for discussions,
  canonical path present and site-relative. The projection widens to
  the typed `HydratedQueryItem` (excerpt ≤ 240 chars, `dateISO`,
  ≤ 8 tag names) — public fields only.
- **Bindings execute.** Until this packet the R1 `binding` vocabulary
  was validated by `validateLayout` and executed nowhere — a bound
  block rendered sample content forever. `hydratePublicComposition`'s
  block visitor (top level, container slot children, resolved pattern
  bodies) now resolves every block's binding: query bindings run
  through the adapter onto `props.bindingResults` /
  `props.bindingUnavailable`; reference bindings project the
  reference's own public face (`props.bindingItem`) and refuse
  foreign-site references with an explicit reason — a reference
  carries no collection, so no record payload is ever fetched for it.
- **The item adapter** (`resolvePublicReference`): one bounded find
  by id + site. Drafts, unpublished and foreign records confirm
  nothing (unavailable); an entitlement-gated record projects
  **locked** — `{id, title, locked: true}` and nothing else (no
  href, no excerpt, no date — the POD-14 rule applied to items).
- **Components (registry 80 → 84):**
  - `publisher.query-list` — list/grid over the adapter projection
    (binding results preferred, then the `query` prop's results),
    item template = title link, date, excerpt, tags; optional
    visitor tag filtering; explicit empty / unavailable states; the
    unhydrated editor state is marked `data-query-state="sample"`
    and fixtures pin it never presents sample items as results.
  - `publisher.query-item` — one item via the item adapter or the
    block's reference binding; locked renders title + "Members
    only" with no link; unavailable renders its reason.
  - `commerce.product-carousel` — PX-05's filed-forward commerce
    resolver variant: server-resolved products through
    `runProductQuery`, which mirrors the `/api/catalog` route's own
    presentation rules exactly (first active offer, first
    purchasable variant decides availability, formatted minor-unit
    price; no active offer → the catalog's own "Price
    unavailable", never an invented price). Follows the commerce
    family's discipline: no title/heading fields, heading-less
    shell (`commerceShell`) per the RC4-03 contracts.
  - `publisher.portfolio-grid` — PX-05's filed-forward filterable
    portfolio surface: the site's albums + creator-projects through
    `runPortfolioQuery`, every record gated by the portfolio
    module's own `publishedPortfolio` **without headers**, so
    members-visibility pages resolve to nothing and are excluded
    rather than leaked; only `visibility: 'public'` pages project.
    Optional kind filter.
- **The filter island** (`QueryFilter.tsx`) — the only new client
  code: dependency-free, fetches nothing, toggles `hidden` on the
  already-rendered bounded set (≤ 24 items), `aria-pressed` chips
  and a polite live region reporting the visible count. The server
  renders every item visible, so the surface is complete with no
  JavaScript.
- **Loading state, honestly:** hydration is server-side and terminal
  (results, empty, or unavailable) — there is no asynchronous public
  loading state in this architecture; the draft's "loading" is the
  unhydrated sample state, which the editor shows and the public
  pipeline always replaces before render.

## The R2 proposal (recorded, not enacted)

Per R1.6, bounded-query widening is pending-counterparty; nothing
was widened here. The one widening the evidence supports, recorded
in DESIGN §5 for a future recorded revision: **products are
unreachable from the vocabulary** — the commerce catalog is a
first-class public collection, yet `ContentQueryValue` cannot name
it, so the product carousel needed a parallel adapter speaking the
catalog contract. Proposed R2 item: add `'products'` to the bounded
collection set with the catalog's published-state discipline named
in the revision. No other widening proved necessary.

## Gauntlet (all runs on the final tree, this lane's own execution)

- **PX-01..06 fixture suites on the composed tree: PASS** — run with
  the PX-08 suite and the RC4-03 a11y contracts (425 tests): the only
  failures were the three PX-08 defects itemized below, all fixed
  in-lane; the PX-01..06 suites themselves were green throughout.
- **PX-08 fixtures** (`tests/unit/site02-px08-dynamic-bindings.test.tsx`):
  **37/37 PASS** — vocabulary re-validation, projection and
  permission filter, tag filter, hard caps, query-count proofs (one
  find per distinct query; identical queries shared; bindings on
  container children), locked-item projection, legacy hydration
  parity, binding execution, rendering states, the filter island,
  the commerce and portfolio adapters, registry and lifecycle.
- **RC4-03 a11y component contracts: PASS** (the commerce no-heading
  contract is what the carousel's heading-less shell satisfies).
- **Full unit suite: 4,313 tests, 508 files** — the single failure
  was the RC4-14 privileged-call ratchet (below), fixed in-lane and
  re-verified solo (rc414 + PX-08 + PX-05 + PX-06 + RC4-03 suites:
  355/355 PASS on the final tree).
- **Privileged-call ratchet: PASS, deliberately updated in-lane.**
  `check:privileged-calls` exits 0. Baseline delta vs main is
  exactly two changes, set-compared with zero key drops: **+1 entry**
  (`query-adapters.ts|overrideAccess`, count 4, with a file-specific
  justification — the adapter layer's in-code permission discipline)
  for **622 total**, and `public-queries.ts|overrideAccess` **10 →
  9** (this packet's refactor moved the query find into the
  adapter). One ratchet-down candidate is reported and deliberately
  left for its owner: main's baseline carries a `processEnv` entry
  for the audience campaign route that PR #292 removed without a
  baseline update — the stale entry was restored verbatim rather
  than silently dropped by this packet.
- **Targeted integration: 17/17 PASS** on the dedicated
  `px08_release_acceptance` database (195/195 migrations applied):
  page-builder-acceptance, rc404-presentation-journeys,
  pre-06-presentation-pass-gate, site02-px03-layout-patterns.
- **Typecheck: zero errors** (`NODE_OPTIONS=--max-old-space-size=4096`).
  **Lint: clean** (`--max-warnings=0`). **Repo-wide format check
  (pinned Prettier): PASS** on the final tree. **Import cycles and
  module boundaries: PASS** (no new cycles, no new cross-domain
  edges).
- **Production build: NOT RUN** locally (rig memory; CI arbitrates).
- **Browser journeys: NOT RUN** (no browser harness in this lane);
  the interactive proof is the happy-dom filter-island fixture plus
  the integration-level hydration journeys.

## Defects found and fixed in the continuation lane

The predecessor's build was substantively complete; its first
fixture run (executed by this lane) exposed three defects, all fixed
in-lane and covered above:

1. `commerce.product-carousel` rendered through `kitShell` with the
   common title field, producing a heading — violating the RC4-03
   contract that commerce blocks render no heading (the existing
   commerce family carries no title/heading fields at all). The
   carousel now drops the common fields and renders through a
   heading-less `commerceShell` preserving the kitShell attribute
   set (DESIGN §4 records the discipline).
2. A fixture assertion (`not.toContain('<a')`) matched the locked
   item's `<article>` wrapper — the component output was correct
   (no anchor); the assertion now matches an anchor element
   precisely.
3. The lifecycle fixture used `validateLayout` / `renderLayout`
   against signatures they do not have; corrected to the real APIs
   (`.errors`; `renderToStaticMarkup(renderLayout(page, 'all'))`).
