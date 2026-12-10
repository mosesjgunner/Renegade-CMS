# PERF-06 — Scope, verified claims, ranked findings, recommended shape

Plan: `v1-performance-master-plan-adopted-2026-12-05.md`, PERF-06
(§"PERF-06", line 276) + cache policy §9 (line 494). Workflow steps
1–4: inventory (INVENTORY.md) → verify inherited claims → rank →
smallest defensible implementation. Tree `c6a90d3`. Source-only step;
nothing here is measured on this tree yet — measurements are the
lane's A/B protocol in BASELINE.md.

## 1. Lane scope and invariants (from the plan)

**In scope:** route rendering modes, dynamic APIs, server/client
boundaries, request waterfalls, cache keys, proxy behavior, response
headers for public pages and authenticated surfaces; public page
resolution, article rendering, themes, discovery, redirects, SEO
metadata, search and storefront; cache classification + invalidation
contract per §9; publish/unpublish/scheduled-release/rollback/delete/
theme-change/redirect/visibility-change freshness tests; cross-site
verification; streaming/loading-boundary evaluation.

**Invariants (non-negotiable):**

- Zero shared-cache leakage of private data; no stale content after
  a security-sensitive transition beyond the accepted contract.
- Proxy routing/security checks are never bypassed (plan PERF-06
  task 3; INVENTORY §6 — the origin check and DB redirect resolution
  stay in the request path).
- No unsupported global caching switch (plan acceptance; §9: "Do not
  globally enable static caching to achieve a benchmark target").
- §9 classes: authorization/grants = narrow in-flight or
  request-scoped dedupe only, fresh after mutations; drafts/previews/
  private = no shared caching, authorization on every path;
  carts/orders/stock = private authoritative reads; published public
  content = versioned/event-invalidated cache _where proven_.
- Public HTML, links, metadata, redirects, search and release
  behavior intact; status/redirect semantics preserved.

## 2. Inherited claims — verified

| #   | Claim (source)                                                                                                                                                                                                                 | Verdict                                                       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Public-article burns ~124 DB calls/req from render-phase repetition — independent public loaders re-fetching the same rows across layout / generateMetadata / page, no authorization involved (PERF-05 RESULT.md, "Residuals") | **CONFIRMED**                                                 | 124.1/req all-modules, 120.1 Lean, identical before/after PERF-05 (`../PERF-05/BENCH.md` tables). Mechanism verified in source: INVENTORY §3–§4 — `resolveDiscoveryDocument` alone runs in metadata + page (+ internally re-resolves redirects/settings), publications find exists as 3 inline copies, shape multiplicities 5–8×/req (INVENTORY §3.2). No authorization in the duplicated set: the loaders run with `overrideAccess: true` against published/public rows; the only auth-bearing call in the path, `resolvePublicSiteAccess`'s conditional `payload.auth`, fires only for non-public sites                                                                                                                                                                                                           |
| C2  | PERF-05's numbers: public-article 124.1 (all) / 120.1 (Lean); public-articles 78.1; public-home 34.1 (PERF-05 BENCH.md)                                                                                                        | **CONFIRMED, one correction of scope**                        | Exact in `../PERF-05/bench-{before,after}-*.json`. Correction: public-articles **Lean is 62.1/req**, not 78.1 (78.1 is all-modules); public-home is 34.1 in **both** profiles. PERF-00's originals were 126.1 / 80.1 / 36.1 (all-modules) at `19a799f` — the small deltas since are PERF-04's count-query removals, not render work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| C3  | PERF-00 assigned this mechanism to PERF-06 (PERF-05 RESULT.md)                                                                                                                                                                 | **CONFIRMED**                                                 | `../PERF-00/FANOUT-ANALYSIS.md` §"public render" (line ~330-350): names the same call sites (layout :59/:72/:84/:106/:123; metadata+page site resolution; discovery ≥3× on the article path; hierarchy trail; presentation bundle depth-2 loads) and concludes "the work belongs with the public-render/article lane, not with the schedule-health fix" because "RC2-H-07 constraint is not engaged" — these are public, non-authorization reads                                                                                                                                                                                                                                                                                                                                                                    |
| C4  | `publicSiteForHost` is already a React `cache()` export and is the pattern reference (task brief; PERF-05 RESULT.md)                                                                                                           | **CONFIRMED**                                                 | `src/modules/public/site-scope.ts:107-110`; uncached body :8; PERF-05 added only the in-flight WeakMap variant (:133). Two further precedents exist: `resolveSiteSettings` (`src/modules/core/site-settings.ts:295`) and `requestTheme` (`src/modules/presentation/request-theme.ts:10`) — the pattern is established, singular, and well-commented                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| C5  | Plan §9 cache classes are the governing classification                                                                                                                                                                         | **CONFIRMED as governing; CORRECTED as description of today** | §9 is a _target_ contract. Today's reality (INVENTORY §5): no public HTML caching at all, no cache keys/TTL/invalidation contract documented for any class, and the one invalidation helper (`revalidateDiscoveryOutputs`) is inert under universal `force-dynamic`. The lane must _establish_ the classification, not merely tune it                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| C6  | (Implicit in the filed-forward note) React `cache()` on a loader dedupes it per request, full stop                                                                                                                             | **CORRECTED — scope is narrower**                             | Measured: the `cache()`d settings loader still executes 3×/req and host resolution runs in the proxy _and_ the render (INVENTORY §3.2, §6). `cache()` scopes to one render/request store: it does not span the proxy→render boundary, the two `includeTheme` keys are distinct entries by design, and PERF-00 records metadata and render as separate passes for site resolution. **Open mechanism question the implementation must settle first with a counting test:** in Next 16.4.5, does one `cache()` scope span `generateMetadata` ↔ layout/page for the same request? The answer decides whether cross-phase dedupe comes from `cache()` alone or also needs argument-passing (discovery's existing `preloaded*` inputs) / phase restructuring. Do not promise the 124→small number until this is measured |

## 3. Findings, ranked by impact / cost / risk

| Rank | Finding                                                                                                                                                                                                                            | Impact                                                                                                                                                             | Cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Risk                                                                                                                                                                                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | `resolveDiscoveryDocument` is uncached and runs ≥2× per public request (metadata + page), each run re-resolving settings, redirects, record, family/revision, taxonomy, hierarchy, media (INVENTORY §3.1)                          | **Highest** — discovery is the single most expensive loader (19 find sites in its module) and sits on home, article, articles, search, product, catch-all branches | Low–med: wrap in `cache()` keyed by a normalized input (payload identity is constant per process; key on path/slug/collection/siteId/record-id + the `preloaded*` fields). **Caveat:** inputs include mutable `record` objects and a `now` default — the cached wrapper must key on stable scalars and must not cache across differing `record`/`now` semantics; where a caller passes a freshly loaded record, prefer passing it through rather than keying on it                                   | Med: a wrong key serves one path's document for another. Mitigate with characterization tests (metadata == page document) before/after                                                             |
| F2   | Articles archive calls `getAllIndexableDiscoveryDocuments` (resolves discovery for **every** content record on the site) and then re-resolves `/articles` discovery separately; metadata resolves it a third time (INVENTORY §3.1) | High on `/articles` (78.1/req with a **1-article** bench fixture — this grows with corpus size; it is the only public route whose cost is O(corpus) per request)   | Med: cache `getAllIndexable…` per (siteId) request-scope as a first step; a corpus-independent archive query is a larger redesign — flag, don't smuggle in                                                                                                                                                                                                                                                                                                                                           | Low for the request-scoped step                                                                                                                                                                    |
| F3   | `resolveRedirectForSite` executes ≥3×/request (proxy, page, inside each discovery run), each execution ≥2 `public-redirects` finds + per-hop loads (INVENTORY §3.2: redirect shapes 3–5×/req)                                      | High — pure repetition of identical (siteId, path, query) work; also the proxy's copy is on every page request                                                     | Low: `cache()` keyed (siteId, path, query). Redirect _hit-count writes_ in the page stay outside the cached read                                                                                                                                                                                                                                                                                                                                                                                     | Low: reads are of enabled rules; request-scope means an edited rule is fresh next request                                                                                                          |
| F4   | `resolvePublicSiteAccess` uncached: `findByID sites` in metadata + page (+ `payload.auth` when non-public) (INVENTORY §3)                                                                                                          | Med (1–2 calls ×2 phases; more for private sites)                                                                                                                  | Low: `cache()` keyed (siteId, headers-identity). **Authorization-adjacent:** the result embeds a grant decision for non-public sites. §9 permits request-scoped dedupe of authorization work _within one request for one actor_; the key must include the request's headers object identity (same pattern as PERF-05's WeakMap) so two actors never share. If that keying cannot be made airtight, cache only the `getSiteVisibility` half (a public site row read) and leave the auth half uncached | Med — the one finding touching authorization; needs the revocation-freshness test (§5)                                                                                                             |
| F5   | Inline publications find duplicated in layout + home page + catch-all page (same shape, same args)                                                                                                                                 | Med (part of the 7× publications shape)                                                                                                                            | Low: extract one `cache()`d loader `publicPublicationForSite(payload, siteId)` and call it from all three                                                                                                                                                                                                                                                                                                                                                                                            | Low                                                                                                                                                                                                |
| F6   | Sequential candidate-probe waterfall in the catch-all page and the 6-deep serial layout chain (INVENTORY §4)                                                                                                                       | Med on latency (serial round-trips), low on call count (probes are 1 find each, but they gate the article load behind ~6 serial queries)                           | Med: parallelize only where probes are independent and the _precedence order_ is preserved by construction (start all probes, consume in existing priority order). Do **not** reorder semantics; form/layout/article precedence is behavior                                                                                                                                                                                                                                                          | Med: naive `Promise.all` over probes multiplies DB fan-out (plan warns against fan-out storms) — bounded set (≤8 single-row finds), acceptable only with the bench proving total calls do not rise |
| F7   | `loadPublishedArticleByPath` / presentation bundle and `loadPublicHierarchy` uncached; page re-derives via discovery what it already loaded (discovery's `preloaded*` inputs unused by the article branch)                         | Med–high on article route (depth-2 bundle loads are the expensive tail of the 124)                                                                                 | Low–med: pass the loaded article family/revision into the page's discovery call via the existing `preloadedArticleFamily` / `preloadedPublishedRevision` inputs; `cache()` the hierarchy loader keyed (siteId) and the trail keyed (siteId, contentId)                                                                                                                                                                                                                                               | Low: same-request, same rows                                                                                                                                                                       |
| F8   | No cache classification/headers for public HTML; `revalidateDiscoveryOutputs` inert under `force-dynamic` (INVENTORY §5)                                                                                                           | Strategic (this is §9's deliverable) but **not** where the 124 calls go                                                                                            | Med: document the classification (below) and set explicit headers only where the contract justifies them. Removing `force-dynamic` / adding shared caching is a separate, later, evidence-gated step — **not** part of the smallest defensible implementation                                                                                                                                                                                                                                        | High if rushed: stale/leaked HTML is the plan's named failure mode                                                                                                                                 |
| F9   | No streaming/loading boundaries on public routes                                                                                                                                                                                   | Low–med (TTFB is dominated by the serial loader chain; F1–F7 attack the cause)                                                                                     | Defer: evaluate after the dedupe bench; a `loading.tsx` that changes perceived layout risks CLS/accessibility churn for unproven gain                                                                                                                                                                                                                                                                                                                                                                | Low                                                                                                                                                                                                |

## 4. Recommended implementation (smallest defensible)

**Phase 1 — request-scoped deduplication only (the lane's core):**

1. First, a counting characterization test that settles C6 (does
   `cache()` span metadata↔render in 16.4.5?) and pins current
   per-phase loader execution counts for home/article/articles.
2. Wrap in React `cache()`, following the `site-scope.ts:107` /
   `site-settings.ts:295` pattern exactly (uncached body kept,
   cached export, comment stating scope + why fresh-per-request is
   the correctness argument):
   - `resolveDiscoveryDocument` — via a scalar-keyed cached inner
     function (F1 caveat);
   - `resolveRedirectForSite` (siteId, path, query);
   - `getAllIndexableDiscoveryDocuments` (siteId);
   - `getSiteVisibility`, and `resolvePublicSiteAccess` only with
     headers-identity keying (F4 caveat);
   - `loadPublicHierarchy` (siteId) / `publicContentHierarchyTrail`
     (siteId, contentId);
   - one extracted shared publications loader (F5).
3. Pass preloaded article family/revision from the article branch
   into its discovery call (F7) — uses inputs that already exist.
4. Parallelize only the article branch's post-load independent reads
   (settings/discovery/hierarchy/comments) if the bench shows serial
   latency matters after dedupe; leave the probe chain's precedence
   untouched unless F6's bounded-parallel variant benches strictly
   better on calls _and_ latency.

**Phase 2 — documented cache classification for public responses
(plan §9), no behavior change beyond headers where already safe:**

| Class (§9)                         | This lane's contract                                                                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published public content           | Request-scoped dedupe only (Phase 1). No shared/HTML cache introduced; freshness = next request, by construction. Any future shared cache must be versioned/event-invalidated and separately approved |
| Public theme/config                | Request-scoped via existing `requestTheme`/`resolveSiteSettings` `cache()`; theme change is fresh next request                                                                                        |
| Fingerprinted static assets        | Next/`_next/static` defaults (immutable, content-hashed) — unchanged, proxy matcher already excludes them                                                                                             |
| Public search                      | No shared cache; request-scoped dedupe only. §9 permits short-lived scope-aware caching "only when justified" — not justified by current evidence                                                     |
| Authorization/grants               | Request-scoped, actor-keyed only (F4); fresh after any mutation (new request, and sequential in-request re-evaluation where PERF-05's freshness tests pin it)                                         |
| Drafts/previews/private            | No caching added; proxy's `private, no-store` on preview paths unchanged                                                                                                                              |
| Carts/orders/stock                 | Untouched; existing `private, no-store` handlers unchanged                                                                                                                                            |
| Feeds/sitemaps (machine documents) | Existing ETag/`must-revalidate` and podcast `max-age=300, stale-while-revalidate=600` contracts documented as-is; no change                                                                           |

**Explicitly OUT of scope / rejected:**

- No global static-caching switch; no removal of `force-dynamic`
  from public routes in this lane; no ISR/`generateStaticParams`.
- No `cacheComponents` enablement, no `'use cache'`, no
  `unstable_cache` (deprecated in the installed docs; cross-request
  persistence is exactly what §9 forbids without a versioned
  invalidation contract).
- No shared (cross-request) caching of private, draft, preview,
  cart/order, or authorization-bearing results; no whole-request
  memo of access decisions beyond §9's request-scoped allowance
  (RC2-H-07 semantics, reaffirmed by PERF-05).
- No proxy bypass, relocation, or weakening — including the origin
  check and the DB redirect resolution (INVENTORY §6).
- No corpus-scale archive redesign (F2's deeper fix), no bundle work
  (PERF-07), no React rendering work (PERF-08), no DB/query-shape
  work (PERF-04/05 territory) beyond removing duplicate executions
  of identical queries.
- No header changes on authenticated/admin/API responses.

## 5. Acceptance tests the lane will need

Bench gate: BASELINE.md A/B (calls/req per public route, both
profiles) — the claim is call/row counts, with byte-identical HTML
(status, bytes, metadata, JSON-LD, redirect targets) between states.

Correctness/freshness (plan PERF-06 task 5), each as an automated
test or a scripted bench-world check:

1. **Publish** an article → next request serves it; **unpublish** →
   next request 404s / archive drops it; **rollback** → prior
   revision served; **scheduled release** → not served before, served
   after; **delete** → gone. (Request-scoped dedupe makes these
   pass by construction — the tests prove no cross-request residue
   crept in.)
2. **Visibility change** public → coming-soon/private → anonymous
   gets the holding page on the _next_ request, including the
   metadata phase (no leaked discovery metadata — the gate at
   `page.tsx:41-46` / catch-all :94 must stay ahead of discovery).
3. **Grant revocation freshness:** a viewer whose operator grant is
   revoked between requests loses private-site access immediately;
   and within one request, F4's keying never serves one actor's
   access result to another (two header sets, interleaved).
4. **Cross-site isolation:** two sites, interleaved requests by
   Host — no site A's settings/theme/publication/discovery document
   appears in site B's HTML or metadata (cache keys all carry
   siteId; host resolution remains fail-closed on ambiguity,
   `site-scope.ts:6`).
5. **Private-data non-leakage:** draft/preview content, members-only
   article entitlement path (catch-all :291-306), and private media
   never appear in anonymous HTML/metadata/JSON-LD in either state.
6. **Redirect correctness:** exact status codes (301/302/307/308)
   and targets from proxy and page paths unchanged; hit-count
   telemetry still recorded; loop/hop-limit behavior unchanged.
7. **Theme change** → next request renders the new theme
   (`requestTheme` freshness).
8. **Characterization parity:** for the bench fixture set, page
   metadata == the discovery document the page renders (title,
   canonical, robots, JSON-LD) in both states — guards F1 keying.
9. Existing suites: unit + targeted integration as in PERF-05's
   gauntlet, plus the tenant-authorization matrix (F4 insurance).
