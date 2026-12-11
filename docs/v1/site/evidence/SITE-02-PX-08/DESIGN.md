# SITE-02 PX-08 — Dynamic bindings and queries: DESIGN

**Packet:** V1-SITE-02.PX-08 — Dynamic bindings and queries (draft §8 row;
deps PX-01, PX-03). **Base:** fresh GitHub main
`56033706ba0334e8e091974519da2c63934f6c4c` (merge of PR #292), with the
PX-06 layer composed from parked commit `8b33898` (18 files, verified
byte-identical after application — main's copies of every layer path
were already identical to the layer's base `17a8795`, because main
carries the PX-01..05 chain via merged PR #283).

## 1. What existed (PX-00 said EXTEND, and it was right)

- The bounded content query is real: `ContentQueryValue`
  (`src/modules/public/page-builder.tsx`, CAT-01 §3 as revised by R1) —
  collections `{content, events, albums, discussions}`, `limit` 1..24,
  sort `{newest, oldest, title}`, optional `tag`. It is a **frozen**
  vocabulary: R1.6 records bounded-query widening as a
  pending-counterparty item, so this packet works strictly inside it.
- `hydratePublicQueries` resolved the query _prop_ of five components
  (article-list, feature-grid, article-grid, event-list,
  content-carousel) inline: one `payload.find` per block fetching
  `limit * 4`, an in-memory permission filter (same site,
  `canDiscoverPublic`, no `requiredEntitlement`, forum discoverability,
  canonical-path sanity), projecting `{id, title, href}` only. It
  **ignored `query.tag`** — the vocabulary promised a tag filter the
  execution never applied.
- The R1 `binding` vocabulary (`{kind:'reference'}` /
  `{kind:'query'}`) was validated by `validateLayout` and preserved
  losslessly — and executed **nowhere**. A bound block rendered its
  sample content forever: a painted door.
- Reference-style blocks (gallery, form, embed, video, audio, playlist)
  resolve through composition resolvers with an established discipline:
  same-site scoping, published-only sources, explicit `*Unavailable`
  reasons instead of invented content, and members-gated records
  projecting **locked with no payload** (the POD-14 rule).
- Commerce blocks read the catalog through a client fetch of
  `/api/catalog`; PX-05 filed the product carousel forward as "the
  commerce resolver variant" — a server-resolved carousel in the
  composition-resolver style, which this packet builds.

## 2. Architecture: one adapter layer behind the vocabulary

New module `src/modules/presentation/query-adapters.ts`. Every public
query in the presentation pipeline now flows through it:

- `runPublicQuery(payload, siteId, query, cache?)` — executes one
  bounded content query. The query is re-validated and clamped to the
  frozen vocabulary at execution time (defense in depth: hydration runs
  on stored layouts, so execution never trusts that authoring-time
  validation ran). An out-of-vocabulary collection resolves to an
  explicit unavailable state, never a throw and never a guess.
  Exactly **one** `payload.find` per distinct query: the fetch is
  bounded (`limit * 4`, hard-capped at 96 rows) because the permission
  filter is in-memory (Payload `where` cannot express
  `canDiscoverPublic`), then filtered and sliced to `limit`. An
  optional per-document cache keyed by the canonical query makes two
  blocks carrying the identical query share one find — the query-count
  fixtures prove both bounds (1 find for N identical blocks; 1 find
  per distinct query; 0 finds per item — no N+1 by construction,
  since projection reads only fields of the already-fetched rows at
  depth 1).
- The permission filter is the existing one, unchanged in substance:
  same site, `canDiscoverPublic`, no `requiredEntitlement`, forum
  discoverability for discussions, canonical path present and
  site-relative. The **tag filter now applies** (in-memory, matching
  tag name/title/slug at depth 1, case-insensitive) — the vocabulary's
  promise kept.
- Projection widens from `{id, title, href}` to the typed
  `HydratedQueryItem` (contracts.ts): `excerpt` (the record's own
  excerpt/summary, truncated at 240 chars), `dateISO`
  (`publishedAt` when present, else `createdAt`), `tags` (names,
  bounded at 8). Only public fields cross; nothing else on the record
  is read into props.
- `resolvePublicReference(payload, siteId, collection, id)` — the
  single-item adapter behind query-item blocks and reference
  resolution. One bounded find scoped by id + site. Outcomes:
  - record not found or foreign → unavailable reason (existence of
    other sites' records is never confirmed);
  - record not publicly renderable (`canRenderPublic` fails — draft,
    unpublished, removed) → unavailable reason (a draft's title is
    never projected);
  - record renderable but entitlement-gated (`requiredEntitlement`) →
    **locked projection**: `{id, title, locked: true}` and nothing
    else — no href, no excerpt, no date (the playlist rule, applied
    to single items);
  - otherwise the full public item projection.
- `runProductQuery(payload, siteId, {limit, featuredOnly})` — the
  commerce adapter behind `commerce.product-carousel`. Products are
  **not** in the frozen query vocabulary (see §5), so this adapter
  speaks the catalog's own contract: one find over `products` with
  `state = published` + same site (the storefront's discipline),
  projected through `catalogProductFromDocument` +
  `resolveActiveOffer` + `formatMinorMoney` — byte-for-byte the
  `/api/catalog` route's presentation rules (first active offer,
  first purchasable variant decides availability, canonical path as
  href with the same sanity check). Cap 24.
- `runPortfolioQuery(payload, siteId, {limit})` — the adapter behind
  `publisher.portfolio-grid` (PX-05's filed-forward surface). Lists
  the site's albums and creator-projects (one bounded find each),
  runs every record through the portfolio module's own
  `publishedPortfolio` **without headers** — so members-visibility
  pages resolve to null and are excluded rather than leaked — and
  projects `{id, title, href (canonicalPath), kind, summary}` for
  pages whose published visibility is `public`. Cap 24 across both
  kinds. (Cost note: `publishedPortfolio` may read the owning space
  for draft-carrying records; that cost is the portfolio module's own,
  bounded by the cap, and disclosed here rather than hidden.)

## 3. Execution wiring

- `hydratePublicQueries` is refactored onto `runPublicQuery` with a
  per-document cache. The five legacy components keep their exact
  behavior contracts (statuses per collection; the article
  `contentType` restriction for article-list/article-grid is passed
  as an adapter option, since it is a component rule, not a
  vocabulary rule), with two deliberate improvements: the tag filter
  applies, and the projection carries the richer item shape
  (renderers read the fields they always read; the rest is additive).
- **Bindings execute.** `hydratePublicComposition`'s block visitor
  now resolves `block.binding` for every visited block (top level,
  container slot children, resolved pattern bodies):
  - `kind: 'query'` → `runPublicQuery` against the binding's query,
    sharing the document's adapter cache; results land in
    `props.bindingResults`, failure in `props.bindingUnavailable`.
  - `kind: 'reference'` → the reference is itself the canonical
    pointer (id + site + label + href, selected from this site at
    authoring time and re-checked at execution): same-site references
    project to `props.bindingItem` `{id, title: label, href}`;
    foreign-site references resolve to `props.bindingUnavailable`.
    A reference carries no collection, so no record payload is ever
    fetched for it — the projection is exactly the reference's own
    public face, nothing more.
- New components consume whichever source they were authored with
  (`bindingResults` first, then the `query` prop's `queryResults`),
  so native authoring (typed `content-query` prop, editable in Puck
  today) and bound layouts (imports, packages, programmatic layouts)
  render through one path.

## 4. Components (registry 80 → 84)

- `publisher.query-list` (Queries) — the query list/item-template
  component: list or grid layout over the adapter projection, each
  item rendering title link, excerpt, date, and tags (the item
  template). Optional visitor tag filtering (`filter: 'tags'`): the
  server renders every projected item with its tags; a small client
  island (`QueryFilter.tsx`, no fetch, no dependency) toggles item
  visibility by tag with `aria-pressed` chips. States: results /
  explicit empty (`data-query-empty`, author-overridable message) /
  explicit unavailable (`data-query-unavailable`) / unhydrated sample
  (editor state, marked `data-query-state="sample"` — never shipped
  as results; the public pipeline always hydrates).
- `publisher.query-item` (Queries) — one item, resolved by
  `resolvePublicReference` from its reference + collection props, or
  from the block's reference binding. Locked items render title +
  "Members only" with **no link**; unavailable renders the reason.
- `commerce.product-carousel` (Commerce, `requiresModules:
['commerce']`) — PX-05's commerce resolver variant: the shared
  `Carousel` island over `HydratedProductSlide` projections (name
  link, formatted price, availability). No products → explicit
  empty/unavailable state; no fabricated prices, ever (a product
  with no active offer renders the catalog's own "Price
  unavailable"). It follows the commerce family's discipline — no
  title/heading fields and a heading-less shell (the RC4-03
  contracts require commerce blocks to render no heading); the
  kitShell attribute set is preserved via `commerceShell`.
- `publisher.portfolio-grid` (Media) — the filterable portfolio
  surface: public albums + creator-projects as a grid, with an
  optional kind filter (`filter: 'kind'`) driven by the same
  `QueryFilter` island (filter values are the entry kinds).

All four: typed props via the registry, honest sample content,
responsive at 768/1280 by the starter stylesheet's construction
(PX-08 section: `minmax(0, …)` tracks, single-column ≤767px), no
320px overflow, PERF budgets respected (the only new client code is
the dependency-free filter island; everything else is server
rendering over bounded projections).

**Loading state, honestly:** this architecture has no client fetch
in the query path — hydration is server-side and terminal (results,
empty, or unavailable). There is no asynchronous public loading
state to render; the draft's "loading" is the unhydrated sample
state, which the editor shows and the public pipeline always
replaces before render. The fixtures pin that an unhydrated
query-list never presents sample items as results.

## 5. The R2 proposal (recorded, not enacted)

Evidence gathered by this packet for a future recorded revision of
the bounded-query vocabulary (R1.6's pending-counterparty item;
widening is **not** done here):

- **Products are unreachable from the vocabulary.** The commerce
  catalog is a first-class public collection, yet `ContentQueryValue`
  cannot name it, so the product carousel needed a parallel adapter
  speaking the catalog contract instead of the binding vocabulary.
  Proposed R2 item: add `'products'` to the bounded collection set,
  with the catalog's published-state discipline named in the
  revision, so bound layouts can query products through the same
  vocabulary as content.
- No other widening proved necessary: sort, limit, and tag carried
  every query this packet's components honestly needed.

## 6. What did not change

- The frozen contract: no vocabulary widening, no package key
  changes, no version bump (adapters and components are additive
  surface under presentation version 1.1.0).
- Existing components' render contracts: the five legacy query
  components render the same fields as before; the richer projection
  is additive props.
- The composition resolvers' discipline: PX-08's resolvers join the
  same registry pattern with the same unavailable-reason language.
