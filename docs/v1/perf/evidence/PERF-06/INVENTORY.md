# PERF-06 — Rendering / caching inventory

Lane: V1-PERF-06 (Next.js rendering, caching and request lifecycle).
Tree: `v1-perf-06-rendering-caching` @ `c6a90d3` (fresh main, clean at
inventory time). Method: source reading + grep only — no server, no
bench, no test run in this step (another lane holds the heavy-work
window). All line numbers are at `c6a90d3`.

## 0. Installed framework versions and supported cache APIs

| Fact                                      | Evidence                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js **16.4.5**                        | `package.json` (`"next": "16.4.5"`); `package-lock.json` `node_modules/next` version `16.4.5`; sibling tree `~/workspace/v1-perf-05-tree/node_modules/next/package.json` version `16.4.5` (same lockfile)                                                                                                                             |
| React **19.2.8**, Payload **3.90.2**      | `package.json`                                                                                                                                                                                                                                                                                                                        |
| Cache Components **NOT enabled**          | `next.config.ts` sets no `cacheComponents` (config keys present: `distDir`, `output: 'standalone'`, `outputFileTracingExcludes`, `env`, `generateBuildId`, `turbopack`, `experimental.webpackMemoryOptimizations`, `headers()`)                                                                                                       |
| `'use cache'` directive                   | Exists in the installed docs (`node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-cache.md`) but is "a Cache Components feature" requiring `cacheComponents: true` in `next.config.ts` — **not available to this codebase as configured**, and enabling it is a rendering-model migration, not a lane-local change |
| `unstable_cache`                          | Present (`…/04-functions/unstable_cache.md`) but the installed docs state: "This API has been replaced by `use cache` in Next.js 16. We recommend opting into Cache Components…" — cross-request, persists "across requests and deployments". Zero uses in `src/` today                                                               |
| Fetch caching (non-Cache-Components mode) | Installed guide `…/02-guides/caching-without-cache-components.md`: by default `fetch` requests are **not cached**; `cache: 'force-cache'` opts in; `force-dynamic` segment ≡ every fetch `{ cache: 'no-store', next: { revalidate: 0 } }` + `fetchCache = 'force-no-store'`                                                           |
| React `cache()`                           | React 19 API; the codebase's established request-scoped dedupe pattern (3 production uses, §3). Per the site-settings comment (`src/modules/core/site-settings.ts:282-294`) it "scopes the memo to one request render"; callers with no request store (route handlers, workers, CLI) resolve fresh                                    |

Repo `AGENTS.md` warns this Next version differs from training data;
every API claim above is quoted from the installed tree's own docs.

## 1. Route rendering modes (`src/app`)

Corpus: 492 files under `src/app`; 93 `page.tsx`, 350 `route.ts`,
18 `layout.tsx`. Segment-config exports found (`grep export const
(dynamic|revalidate|fetchCache|runtime|dynamicParams)`): 269 lines —
**149× `dynamic = 'force-dynamic'`, 120× `runtime = 'nodejs'`,
0× `revalidate`, 0× `fetchCache`**. No `generateStaticParams`
anywhere; no `loading.tsx` anywhere; no `connection()` anywhere.

### 1.1 Public pages — every one is `force-dynamic`

| Route                                                                           | File                                            | Config                                                                                                                                                                               | Dynamic APIs                                                            |
| ------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Home `/`                                                                        | `src/app/(frontend)/page.tsx:28`                | `force-dynamic`                                                                                                                                                                      | `headers()` in metadata (:35) and page (:57, :67)                       |
| Articles list `/articles`                                                       | `src/app/(frontend)/articles/page.tsx:13`       | `force-dynamic`                                                                                                                                                                      | `headers()` ×3 (:28, :43, :56), `searchParams` (:34-35)                 |
| Article detail `/articles/[slug]`                                               | `src/app/(frontend)/articles/[slug]/page.tsx:4` | `force-dynamic`                                                                                                                                                                      | Delegates wholesale to the catch-all (page + `generateMetadata`, :1-16) |
| Catch-all (article/page/event/product/…)                                        | `src/app/(frontend)/[...path]/page.tsx:84`      | `force-dynamic`                                                                                                                                                                      | `headers()` (:91, :142, :152…), `searchParams` (:133)                   |
| Events `/events`                                                                | `src/app/(frontend)/events/page.tsx:10`         | `force-dynamic`                                                                                                                                                                      | `searchParams`; static `metadata` export (:9), no `generateMetadata`    |
| Storefront `/store`                                                             | `src/app/(frontend)/store/page.tsx:24`          | `force-dynamic`                                                                                                                                                                      | `headers()` (:43), `searchParams` (:45)                                 |
| Product `/store/[slug]`                                                         | `src/app/(frontend)/store/[slug]/page.tsx:18`   | `force-dynamic`                                                                                                                                                                      | `headers()` in metadata (:24) and page (:41)                            |
| Search `/search`                                                                | `src/app/(frontend)/search/page.tsx:19`         | `force-dynamic`                                                                                                                                                                      | `headers()` (:23, :50), `searchParams` (:43)                            |
| Discovery `/browse`                                                             | `src/app/(frontend)/browse/page.tsx:12`         | `force-dynamic`                                                                                                                                                                      | `headers()` (:19), `searchParams`                                       |
| Podcasts, videos, forums, community, members, calendar, forms, donate, policies | respective `page.tsx`                           | all `force-dynamic`                                                                                                                                                                  | `headers()`/`searchParams` per page                                     |
| Root (frontend) layout                                                          | `src/app/(frontend)/layout.tsx:25`              | `force-dynamic` — with the stated reason (:23-24): navigation/branding are PostgreSQL-backed and must be read at request time so an image build never contacts a deployment database | `headers()` (:69)                                                       |

Pages **without** any segment config (47 `page.tsx` total are
`force-dynamic`; the rest declare none) are almost all authenticated
surfaces (admin sub-pages, studio, members/settings, login,
member-auth, subscribe…) plus `(payload)/admin/[[...segments]]`.
They are still dynamic in practice because the root layout is
`force-dynamic` and they call `headers()`/`cookies()`/auth — but they
carry no explicit declaration. Out of this lane's public focus;
recorded for completeness.

### 1.2 Route handlers

350 `route.ts`. The public crawler/discovery handlers
(`feed.xml`, `feed.json`, `feeds/[scope]/[slug]`, `sitemap.xml`,
`sitemaps/[page]`, podcast feeds/transcripts/chapters, `robots.ts`)
are `force-dynamic` + `runtime = 'nodejs'` where declared. Admin/API
handlers overwhelmingly pair `runtime = 'nodejs'` with
`force-dynamic` or rely on request APIs. No handler uses
`revalidate`/ISR.

## 2. Server / client boundaries on public pages

142 files under `src/` declare `'use client'`. On the public render
path the server/client split is already mostly correct:

- Server components: root layout, all public pages above,
  `PublicLayout` (`src/modules/public/PublicLayout.tsx`, no directive),
  `PresentationSurface` (`src/modules/presentation/Surface.tsx`),
  `PlacedFeedSection` (server; renders nothing unless placed).
- Client islands on public pages: `ConsentManager`
  (`src/modules/analytics/ConsentManager.tsx:1`, mounted by the root
  layout on **every** public page — genuinely interactive: consent +
  `usePathname`), `CommentSection`
  (`src/modules/community/components/CommentSection.tsx:1` — client
  component that receives SSR comments as `initialComments` from the
  article branch of the catch-all), `PublicNavigation`
  (`src/modules/public/PublicNavigation.tsx`), commerce islands
  (`AddToCartControl`, `ProductGallery`, `CartView`, `CheckoutStatus`,
  `CommerceBlocks`, `LiveProductShowcase`, `DonationForm` — all
  interactive by nature).
- No noninteractive article/body content was found shipped as a client
  component: article body renders through the server
  `EditorialArticleView`. Bundle leakage of editor/admin code onto
  public routes is PERF-07's question, not evidenced here.

## 3. The public loader map (the heart of the lane)

Phases per public HTML request: **proxy** (§6) → **root layout** →
**generateMetadata** → **page** (layout and page are one render pass;
metadata is a separate pass — PERF-00 `FANOUT-ANALYSIS.md` records
`catalogSiteForHost` "executed twice per request — metadata phase and
render phase are separate passes").

Legend: ✅ = wrapped in React `cache()` today; ❌ = not wrapped.

| Loader                                                                                                                                                          | Defined                                                                                                        | cache()?                                                                                                                                                                                           | Called from                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicSiteForHost(payload, host)`                                                                                                                              | `src/modules/public/site-scope.ts:107`                                                                         | ✅ `cache()` (PERF-05 pattern reference; in-flight WeakMap variant `publicSiteForHostInRequest` :133 for the access path)                                                                          | proxy `src/proxy.ts:~71`; layout :72; home metadata :38 + page :59; articles metadata :28 + page :43 **and again :56**; search metadata :23 + page :50; store via `catalogSiteForHost`; catch-all via `catalogSiteForHost` metadata :92 + page :142; robots/sitemap/feeds |
| `resolveSiteSettings(payload, {includeTheme})`                                                                                                                  | `src/modules/core/site-settings.ts:300` (cached wrapper :295)                                                  | ✅ `cache()` — but **two distinct keys**: `includeTheme:false` (inside host resolution, `site-scope.ts:14`) and default `true` everywhere else; the distinction is load-bearing (comment :290-294) | layout :59; home page :53; articles page :41; search :48; catch-all :106/:307; **inside `resolveDiscoveryDocument`** (`discovery.ts:~960`) and `getAllIndexableDiscoveryDocuments` (`discovery.ts:3425`)                                                                  |
| `requestTheme(payload, siteId?)`                                                                                                                                | `src/modules/presentation/request-theme.ts:10`                                                                 | ✅ `cache()`                                                                                                                                                                                       | layout :115 (per-site theme)                                                                                                                                                                                                                                              |
| `resolveDiscoveryDocument(payload, {path/slug/collection, siteId, record?})`                                                                                    | `src/modules/public/discovery.ts:955` (3,677-line module; 19 `payload.find`/`findByID` call sites in the file) | ❌                                                                                                                                                                                                 | **Everywhere, repeatedly** — see §3.1                                                                                                                                                                                                                                     |
| `getAllIndexableDiscoveryDocuments(payload, siteId)`                                                                                                            | `src/modules/public/discovery.ts:3422`                                                                         | ❌                                                                                                                                                                                                 | articles page :46; `feed.xml:43`; `feed.json:24`; sitemap projection                                                                                                                                                                                                      |
| `resolvePublicSiteAccess(payload, {siteId, headers})` → `getSiteVisibility` (`findByID sites`) + conditional `payload.auth`                                     | `src/modules/public/site-visibility.ts:75` / `:31`                                                             | ❌                                                                                                                                                                                                 | home metadata :42 + page :65; catch-all metadata :94 + page :150                                                                                                                                                                                                          |
| `resolveRedirectForSite(payload, siteId, path, query)`                                                                                                          | `src/modules/public/discovery.ts:693`                                                                          | ❌                                                                                                                                                                                                 | proxy; catch-all page :175; **inside `resolveDiscoveryDocument`** (:~1057, when resolving by path without a record)                                                                                                                                                       |
| `loadPublishedArticleByPath(payload, {siteId, path})` → `buildArticlePresentation` (:1468) → `loadPresentationBundleByArticleId` (depth-2/depth-1 bundle loads) | `src/modules/editorial/persistence.ts:1671`                                                                    | ❌                                                                                                                                                                                                 | catch-all page :280; home page (homepage modes, twice: page-mode and root-article mode)                                                                                                                                                                                   |
| `loadPublicHierarchy` / `publicContentHierarchyTrail`                                                                                                           | `src/modules/public/hierarchy.ts` (`loadPublicHierarchy` :35, trail :107 per PERF-00)                          | ❌                                                                                                                                                                                                 | catch-all page (hierarchy branch + article breadcrumb :318) and **inside discovery's `buildContentDiscoveryDocument`**                                                                                                                                                    |
| `hydratePublicLayoutRecord` / `hydratePublicQueries`                                                                                                            | `src/modules/presentation/public-queries.ts:15` / `:33`                                                        | ❌                                                                                                                                                                                                 | layout branch of catch-all :273; home page layout modes                                                                                                                                                                                                                   |
| `lookupPortfolio`                                                                                                                                               | `src/modules/creator-studio/portfolio-public.ts`                                                               | ❌                                                                                                                                                                                                 | catch-all metadata :97 **and** page :407                                                                                                                                                                                                                                  |
| `loadContentArchive`                                                                                                                                            | `src/modules/public/content-archives.ts`                                                                       | ❌                                                                                                                                                                                                 | catch-all metadata :104 (authors/tags) **and** page :349                                                                                                                                                                                                                  |
| `catalogSiteForHost`                                                                                                                                            | `src/modules/commerce/site-scope.ts:6`                                                                         | wrapper (delegates to ✅ `publicSiteForHost`; throws on no site)                                                                                                                                   | catch-all metadata + page; store pages                                                                                                                                                                                                                                    |
| `querySearchProjection`                                                                                                                                         | `src/modules/public/search-projection.ts`                                                                      | ❌                                                                                                                                                                                                 | search page :~73 (page only)                                                                                                                                                                                                                                              |
| `findPublicEvents`                                                                                                                                              | `src/modules/events/public.ts`                                                                                 | ❌                                                                                                                                                                                                 | events page only (no metadata copy — events uses a static `metadata` export)                                                                                                                                                                                              |
| Publications find (site + active + public, limit 1)                                                                                                             | inline, not a shared loader                                                                                    | ❌ (raw `payload.find`)                                                                                                                                                                            | layout :84 **and** catch-all page :158 **and** home page :94 — three independent copies of the same query shape per article/home request                                                                                                                                  |
| Global-regions find (`page-layouts`, surface=global)                                                                                                            | inline in layout :123                                                                                          | n/a (layout only)                                                                                                                                                                                  | layout only                                                                                                                                                                                                                                                               |

### 3.1 The duplication set — `resolveDiscoveryDocument` above all

Per **public-article** request (`/articles/[slug]` → catch-all):

1. `generateMetadata` (`[...path]/page.tsx:86-127`): site resolution,
   `resolvePublicSiteAccess`, `lookupPortfolio`, then
   `resolveDiscoveryDocument` (:121) — a full resolution: settings,
   redirect resolution (≥2 `public-redirects` finds per hop,
   `discovery.ts:693ff`), record find, `buildContentDiscoveryDocument`
   (family/revision/author/taxonomy/hierarchy/media selects).
2. Page (`:129ff`): site resolution again, `resolvePublicSiteAccess`
   again, publications find again (layout also ran it), redirect
   resolution again (:175), then a **sequential candidate probe chain**
   (§4), `loadPublishedArticleByPath` (content + article-family +
   depth-2 presentation bundle), then `resolveDiscoveryDocument`
   **again** (:308) for the same path — re-deriving the same record
   the page just loaded, without the `preloadedArticleFamily` /
   `preloadedPublishedRevision` inputs the function already accepts
   (`discovery.ts:936-953`).
3. Root layout: settings, host resolution, publications find,
   `requestTheme`, global-regions find.

Per **public-articles** request: metadata resolves discovery for
`/articles` (:30); the page calls `getAllIndexableDiscoveryDocuments`
(:46) — which itself resolves discovery for `/` and `/articles` and
then **for every content record on the site** (`discovery.ts:3448ff`,
`Promise.all` over all docs) — and then the page calls
`resolveDiscoveryDocument('/articles')` **a second time** (:58) for
JSON-LD. The archive paginates in memory from the full indexable set
(page size 12, `articles/page.tsx:38-53`).

Per **public-home** request: metadata resolves discovery for `/`
(`page.tsx:47`); the page resolves it again (:73) and re-runs the
layout's publications find (:94).

Per **product** request: metadata resolves discovery by slug (:28);
the page re-finds the product, then resolves discovery again with the
record in hand (:58).

### 3.2 Measured shape multiplicities (why this is not theoretical)

`pg_stat_statements` top shapes, PERF-05 after-state bench,
all-modules, per 11 requests (1 cold + 10 warm) — full tables in
`../PERF-05/BENCH.md`, raw JSON alongside it:

| Route           | Shape                                   | Calls/11 | Per req       |
| --------------- | --------------------------------------- | -------- | ------------- |
| public-article  | `sites` select                          | 88       | **8.0**       |
| public-article  | users select (author/member resolution) | 88       | **8.0**       |
| public-article  | `publications` select                   | 77       | **7.0**       |
| public-article  | taxonomy/section selects (two shapes)   | 77 + 77  | **7.0 + 7.0** |
| public-article  | member-profile select                   | 66       | **6.0**       |
| public-articles | `public-redirects` select               | 55       | **5.0**       |
| public-articles | `sites` select                          | 55       | **5.0**       |
| public-home     | site-settings global select             | 33       | **3.0**       |
| public-home     | `public-redirects` selects (two shapes) | 33 + 33  | **3.0 + 3.0** |

Read: even the already-`cache()`d settings loader still executes
**3×/request** (proxy scope + the two `includeTheme` keys / separate
passes — §3), while the uncached loaders execute **5–8×/request**.
The repetition is structural (phases × inline copies × discovery's
internal re-resolution), not a single missed wrapper.

## 4. Request waterfalls (sequential awaits of independent reads)

Public article path, `[...path]/page.tsx` page component — a strictly
sequential probe chain; each step awaits before the next is tried:

`:142` site → `:150` site-access → `:158` publications find →
`:175` redirect resolution → `:222` form probe (`findIfRegistered`) →
`:254` layout find → `:280` `loadPublishedArticleByPath` →
`:349` archive probe → `:373` book probe → `:407` portfolio lookup →
`:426` hierarchy → `:501` topic probe → `:567` chapter probe →
`:613` generic candidate loop over 8 collections (`candidates`,
:53-62). For an article, every probe before :280 is pure overhead
paid serially, and several probes re-run inside discovery too.

Inside the article branch: `:307` settings → `:308` discovery →
`:318` hierarchy trail → `:336` SSR comments — sequential, mutually
independent once the article is loaded.

Root layout (`layout.tsx`): `:59` settings → `:72` host → `:84`
publications → `:105` site `findByID` (fallback branch) → `:115`
`requestTheme` → `:123` regions find — a 6-deep serial chain executed
for **every** `(frontend)` request, public or authenticated.

Home page: `:53` settings → `:59` host → `:65` access → `:73`
discovery → `:94` publications → homepage-mode loads
(`loadPublishedArticleByPath` / layout `findByID` + hydrate) →
recent-articles find — serial throughout.

`resolveRedirectForSite` (`discovery.ts:693ff`): regex candidates are
loaded first, then per hop a targeted load, awaited hop-by-hop
(inherent to chaining, but the _candidate loads_ repeat identically
on every one of the ≥3 resolutions per request).

Positive examples already in tree: store page `Promise.all` over
list/categories/count (`store/page.tsx:48`); product page
`Promise.all([relatedProducts, policies])` (`store/[slug]/page.tsx:67`);
`buildContentDiscoveryDocument`'s `Promise.all([redirects, targets])`.

## 5. Cache keys / headers today

- **No public HTML response sets any `Cache-Control`.** No
  `CDN-Cache-Control`, `Vercel-CDN-Cache-Control` or `Surrogate-*`
  header exists anywhere in `src/` or `next.config.ts` (grep: zero).
  Public pages inherit Next's dynamic-response default
  (`private, no-cache`-family behavior for `force-dynamic` HTML).
- 149 `Cache-Control` occurrences in `src/`: ~100 are
  `private, no-store` on admin/authenticated/commerce API handlers
  (correct per plan §9). The only `public` values are on machine
  feeds/documents, all ETag- or revalidation-based:
  `feed.xml`/`feed.json`/`feeds/[scope]/[slug]` —
  `public, no-cache, must-revalidate` + SHA-256 ETag with 304 support
  (`src/modules/public/crawler.ts:137ff`, `conditionalXml`);
  podcast feed — `public, max-age=300, stale-while-revalidate=600` +
  ETag (`podcasts/[slug]/feed.xml/route.ts:190`); podcast
  chapters/transcripts — `public, max-age=300` + ETag;
  `api/oembed` — `public, max-age=3600`; `api/renegade-id/keys` —
  `public, max-age=300`; video captions —
  `public, max-age=0, must-revalidate`.
- Proxy sets `Cache-Control: private, no-store` on preview paths and
  `no-store` on redirect-error 404s (`src/proxy.ts`, §6).
- `next.config.ts` `headers()` sets only `X-Robots-Tag: noindex`
  rules for private surfaces — no caching headers.
- **Next fetch cache:** zero `next: { revalidate | tags }` options in
  the codebase; zero `cache: 'force-cache'`; `cache: 'no-store'`
  appears only on client-side fetches from client components/admin
  panels and two server pages (`messages`, `notifications`). Public
  data loading is Payload Local API, not `fetch`, so Next's fetch
  cache/memoization does not apply to it at all.
- **Invalidation plumbing that already exists:**
  `revalidateDiscoveryOutputs()` (`src/modules/public/revalidation.ts`)
  calls `revalidatePath` for `/`, `/sitemap.xml`, `/feed.xml`,
  `/feed.json`, `/search` + caller paths — a no-op in effect while
  every target is `force-dynamic`, and it swallows errors outside a
  Next request context by design. Scattered `revalidatePath` calls in
  admin catalog/navigation/starters routes. No `revalidateTag` use.

## 6. Proxy (`src/proxy.ts`, 93 lines — Next 16 proxy convention; no `middleware.ts`)

Matcher: `/((?!_next/static|_next/image|favicon.ico).*)` (:93) — runs
on essentially every request including public HTML.

Per request it:

1. **Security check (must not be bypassed):**
   `trustedAdminMutationOrigin(method, headers, APP_URL)`
   (`src/modules/operations/request-origin`, statically imported —
   the only static import). On rejection: 403, plus a best-effort
   audit insert that **dynamically imports `payload` +
   `@payload-config` and initializes Payload inside the proxy**
   (`recordOriginRejection`, :12-33).
2. Preview paths: stamps `X-Robots-Tag: noindex, nofollow`,
   `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`.
3. Health paths exempted from site resolution (RC3-06 rationale in
   comment).
4. For non-`/api|admin|_next|health` paths without a static-file
   extension: dynamically imports `payload`, `@payload-config`,
   `site-scope`, `discovery`; `getPayload({ config })`;
   `publicSiteForHost(host)`; then `resolveRedirectForSite(...)` —
   i.e. **a full site resolution + full redirect resolution (≥2
   `public-redirects` finds) in the proxy, before the render repeats
   both**. Exact 301/302/307/308 semantics come from here
   (`NextResponse.redirect` with the rule's `statusCode`).

Initialization-cost candidates: the dynamic imports + `getPayload`
on every non-API page request (module init is process-cached after
first load; the per-request cost is the DB work, not the import),
and the audit-write Payload init on the rejection path only.

## 7. Streaming / loading boundaries

None on public routes: no `loading.tsx`, no `<Suspense>` in any
public page (Suspense exists only in enroll/login/messages/subscribe
surfaces). Public HTML is single-shot after the full serial loader
chain completes — relevant to PERF-06's "evaluate streaming"
task, secondary to the call-count problem.
