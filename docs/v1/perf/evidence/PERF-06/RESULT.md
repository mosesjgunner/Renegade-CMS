# PERF-06 — Result

Lane: V1-PERF-06 (Next.js rendering, caching and request lifecycle —
Phase 1: request-scoped deduplication). Base candidate: `c6a90d3`
(GitHub main at lane start: merge of PERF-05's PR #236). Uncommitted
change set on `v1-perf-06-rendering-caching`, not pushed; merges are
the owner's. Budgets remain PROVISIONAL — nothing in this lane
ratifies them.

Status: **PASS** — the SCOPE §4 Phase 1 dedupe is implemented exactly
as specified, proven behavior-preserving by characterization +
keying tests and a script-stripped-HTML byte-parity check, and its
effect is **measured**, not estimated: public-article drops from
**124.1 to 112.1 SQL calls/request (−12.0/req, −9.7%)**,
public-home 34.1 → 29.1 (−5.0/req), public-articles 78.1 → 74.1
all-modules / 62.1 → 58.1 Lean (−4.0/req) on the PERF-00 bench, with
every other route's call and row counts unchanged. The C6 mechanism
question is settled by measurement (below). The coordinator gauntlet
then ran on the final tree: format:check, lint, typecheck, the
privileged-call / boundary / import-cycle ratchets, the full unit
suite (439 files / 3,685 tests) and the targeted integration set
(77 passed / 2 skipped) all PASS; the production build is NOT RUN
(solo attempt OOM-killed at "Creating an optimized production
build …", the documented rig ceiling — CI arbitrates).

## Headline measurement (PERF-00 bench method, A/B on this tree)

BEFORE = base tree (fix files stashed); AFTER = this lane's tree.
Same bench world (fresh migrations + seed: 1 site / 1 article /
1 staff / 1 member / 1 media asset), `next dev` vehicle, 1 cold +
10 warm requests per route, `pg_stat_statements` windows on a
disposable cluster. Full tables, shape analysis, parity method and
environment manifest: `BENCH.md` in this directory; raw JSONs and
`metrics.json` alongside it.

| Route / profile       | Before /req | After /req | Δ /req    |
| --------------------- | ----------- | ---------- | --------- |
| public-article, all   | 124.1       | 112.1      | **−12.0** |
| public-article, Lean  | 120.1       | 108.1      | **−12.0** |
| public-home, both     | 34.1        | 29.1       | **−5.0**  |
| public-articles, all  | 78.1        | 74.1       | **−4.0**  |
| public-articles, Lean | 62.1        | 58.1       | **−4.0**  |
| All other routes      | —           | —          | 0         |

- BEFORE on this rig reproduces PERF-05's published numbers exactly
  on every route (article 1,365/11req, home 375, articles 859,
  schedule-health 465) — the A/B delta is measured against the same
  world the lane inherited.
- The C6 answer (SCOPE §2): **React `cache()` in Next 16.4.5 DOES
  span generateMetadata ↔ page within the render for identical
  scalar keys** — on public-home, redirect resolution fell from
  3 executions/req (proxy + metadata + page) to 2 (proxy + one
  shared render-side execution). It does not span the proxy→render
  boundary (the proxy's execution remains, by design), and on the
  article route the page-phase discovery deliberately keys
  differently (F7 preloads), so the two article phases do not share
  that one call. Details and qualifications in BENCH.md.
- One noise item: Lean schedule-health 265 → 269 calls (+4, an
  untouched route; all-modules identical at 465). Recorded, not
  hidden.

## Verdicts per SCOPE finding

| Finding                                                          | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 — `resolveDiscoveryDocument` uncached, ≥2×/req                | **FIXED** — scalar-keyed `cache()` inner (path/slug/collection/id/siteId/query + preloaded ids). Calls carrying a caller-loaded `record` or an explicit `now` bypass the cache entirely: never keyed on a mutable object or a timestamp.                                                                                                                                                                                                                                                                                                 |
| F2 — articles archive re-resolves everything per request         | **PARTIALLY FIXED (the scoped step)** — `getAllIndexableDiscoveryDocuments` is `cache()`d per (siteId); the archive's separate `/articles` discovery now dedupes against the sweep's internal one. The corpus-independent archive redesign stays flagged, not smuggled in (SCOPE §4).                                                                                                                                                                                                                                                    |
| F3 — `resolveRedirectForSite` ≥3×/req                            | **FIXED** — `cache()`d per (siteId, path, query, maxHops). The cached function is the READ only; hit-count writes stay in the page caller, outside the cache, and a unit test pins that the loader never calls `payload.update` while `matchedRules` still carry the hitCount the write needs.                                                                                                                                                                                                                                           |
| F4 — `resolvePublicSiteAccess` uncached (authorization-adjacent) | **FIXED with headers-identity keying** — the cached inner is keyed (payload, siteId, headers) with the Headers object itself as a key argument: React `cache` keys objects by identity, so two actors can never share an access result, while callers holding the identical headers object share one evaluation. Identity keying can under-share (distinct wrapper objects re-evaluate, exactly as before), never over-share. The actor-independent `getSiteVisibility` half is cached per (siteId). Two-actor interleaved test pins it. |
| F5 — publications find duplicated ×3 inline                      | **FIXED** — one shared loader, `loadPublicPublication` (`src/modules/public/publications.ts`), `cache()`d per (siteId), called from the root layout, home page and catch-all page. Depth 1 is the union of what the call sites read; their existing string-or-object site extraction handles the populated shape. Empty siteId returns undefined without a query (the layout's old `id: { exists: false }` where guaranteed the same empty result).                                                                                      |
| F6 — sequential candidate-probe waterfall                        | **NOT TOUCHED, per the lane brief** — the probe chain was not parallelized and its precedence is unchanged. (SCOPE §4 item 4's optional post-load parallelization was not needed to reach the measured result and was left out of the smallest defensible change.)                                                                                                                                                                                                                                                                       |
| F7 — page re-derives via discovery what it already loaded        | **FIXED** — `buildArticlePresentation` now also returns the bundle's already-loaded family/revision records as `EditorialPresentation.discoveryPreloaded` (additive, optional; rendering never reads it), and the catch-all article branch threads them into its discovery call via the existing `preloadedArticleFamily` / `preloadedPublishedRevision` inputs. `loadPublicHierarchy` is `cache()`d per (siteId) and `publicContentHierarchyTrail` per (siteId, contentId).                                                             |
| F8 — no cache classification / headers for public HTML           | **ESTABLISHED AS CONTRACT, no behavior change** — the SCOPE §4 Phase 2 classification table (below) is this lane's established contract. No headers were changed, no `force-dynamic` removed, no shared/HTML cache introduced.                                                                                                                                                                                                                                                                                                           |
| F9 — no streaming/loading boundaries                             | **DEFERRED** — per SCOPE: evaluate after the dedupe bench. The bench shows call count, not TTFB, was the measured problem; a `loading.tsx` risks CLS/accessibility churn for unproven gain. Not part of this change set.                                                                                                                                                                                                                                                                                                                 |

### F8 — cache classification contract (plan §9), established by this lane

| Class (§9)                         | Contract                                                                                                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published public content           | Request-scoped dedupe only (Phase 1). No shared/HTML cache introduced; freshness = next request, by construction. Any future shared cache must be versioned/event-invalidated and separately approved |
| Public theme/config                | Request-scoped via existing `requestTheme`/`resolveSiteSettings` `cache()`; theme change is fresh next request                                                                                        |
| Fingerprinted static assets        | Next/`_next/static` defaults (immutable, content-hashed) — unchanged, proxy matcher already excludes them                                                                                             |
| Public search                      | No shared cache; request-scoped dedupe only. §9 permits short-lived scope-aware caching "only when justified" — not justified by current evidence                                                     |
| Authorization/grants               | Request-scoped, actor-keyed only (F4); fresh after any mutation (new request, and sequential in-request re-evaluation where PERF-05's freshness tests pin it)                                         |
| Drafts/previews/private            | No caching added; proxy's `private, no-store` on preview paths unchanged                                                                                                                              |
| Carts/orders/stock                 | Untouched; existing `private, no-store` handlers unchanged                                                                                                                                            |
| Feeds/sitemaps (machine documents) | Existing ETag/`must-revalidate` and podcast `max-age=300, stale-while-revalidate=600` contracts documented as-is; no change                                                                           |

## What was built

Request-scoped deduplication only, following the established
`site-scope.ts:107` / `site-settings.ts:295` pattern exactly
(uncached body kept, cached export, comment stating scope and the
fresh-per-request correctness argument):

1. **`src/modules/public/discovery.ts`** — `resolveRedirectForSite`
   and `getAllIndexableDiscoveryDocuments` wrapped in `cache()`;
   `resolveDiscoveryDocument` split into the uncached resolver plus a
   scalar-keyed cached inner (see F1).
2. **`src/modules/public/hierarchy.ts`** — `loadPublicHierarchy` and
   `publicContentHierarchyTrail` wrapped in `cache()`.
3. **`src/modules/public/site-visibility.ts`** — `getSiteVisibility`
   wrapped in `cache()`; `resolvePublicSiteAccess` wrapped with
   headers-identity keying (see F4).
4. **`src/modules/public/publications.ts`** (new) — the shared
   `loadPublicPublication` loader (see F5); the root layout, home
   page and catch-all page call it instead of their inline copies.
5. **`src/modules/editorial/persistence.ts`** +
   **`src/app/(frontend)/[...path]/page.tsx`** — F7 preloaded
   threading (see above).

Explicitly not touched, per the brief: `force-dynamic` exports, the
proxy/middleware, `next.config`, response headers, admin/API
surfaces, authorization logic beyond F4's actor-keyed dedupe, the
candidate-probe chain. No cross-request caching of anything; no
`unstable_cache`, no `'use cache'`.

## Characterization proof (behavior unchanged)

- `tests/unit/perf06-characterization.test.ts` — 6/6 PASS in BOTH
  states (file unchanged): per-execution loader counts on the
  article path (one discovery execution = 2 redirect finds + 1
  content find + 1 family find + 1 revision findByID), metadata/page
  discovery parity (deep-equal documents, title, canonical,
  JSON-LD), and the no-store two-phase floor (store-less callers
  resolve fresh per phase, exactly as before the fix).
- `tests/unit/perf06-request-dedupe.test.ts` — 13/13 PASS post-fix:
  cross-site keying (interleaved site-a/site-b calls never share a
  document, hierarchy, publication or indexable set), F4 two-actor
  keying (operator allowed, anonymous denied, interleaved, on a
  private site), record/`now` bypass semantics, redirect
  read-only/hit-count contract, next-request freshness via fresh
  payload objects. Environment note: React `cache()` is a
  passthrough in vitest (probe-verified), so these tests pin keying
  safety and parity — the execution-count dedupe itself is proven
  by the bench, where a real request store exists.
- Targeted existing suites on the final tree, all PASS (39 tests in
  the combined final run): perf05-public-site-dedupe 7/7,
  perf05-public-site-parity 4/4, perf05-form-access-freshness 2/2,
  perf04-public-site-for-host 7/7; plus, run individually during the
  lane: redirect-candidate-resolution 9/9,
  discovery-audit-site-access 9/9, article-route-hierarchy 1/1,
  discovery-contracts 2/2.
- Typecheck (`node scripts/typecheck.mjs`): PASS, exit 0.
- Live parity: statuses identical on all 9 bench routes in both
  profiles; script-stripped HTML byte-identical before/after for
  home/articles/article (BENCH.md "Parity" — raw dev bytes are
  nondeterministic even within one state).

## Gauntlet status (lane runs + coordinator verification on the final tree)

| Leg                                         | Result                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lane unit tests (new + PERF-05 targeted)    | PASS — 39/39 in the combined final run; characterization also 6/6 in the BEFORE tree                                                                                                                                                                                                                             |
| Typecheck                                   | PASS — exit 0                                                                                                                                                                                                                                                                                                    |
| Prettier on touched source/test files       | PASS — formatted with the repo-pinned Prettier 3.6.2                                                                                                                                                                                                                                                             |
| A/B bench (both profiles, 9 routes)         | PASS — BENCH.md; four raw JSONs + metrics.json in this directory                                                                                                                                                                                                                                                 |
| Full unit suite (coordinator, final tree)   | PASS — **439 files / 3,685 tests**, exit 0. (The first coordinator run is discarded as an invalid run: it died of ENOSPC — /tmp is a 512 MB tmpfs and the account quota was tight; ~7 GB of merged lanes' node_modules/caches were freed via the documented pressure valves and the suite re-ran solo to green.) |
| Repo-wide format:check (coordinator)        | PASS — exit 0 on the final tree (Prettier 3.6.2, no path arguments, as CI runs it)                                                                                                                                                                                                                               |
| Lint (coordinator)                          | PASS — `eslint . --max-warnings=0`, exit 0                                                                                                                                                                                                                                                                       |
| Typecheck (coordinator re-run)              | PASS — exit 0                                                                                                                                                                                                                                                                                                    |
| Ratchets (coordinator)                      | PASS — privileged-call scanner (after the baseline relocation delta below), boundary ratchet (130 edges), import-cycle ratchet (8 clusters, no new cycles)                                                                                                                                                       |
| Targeted integration (real DB, coordinator) | PASS — 5 files, **77 passed / 2 skipped** (tenant-authorization-matrix, hard01-tenant-boundaries, rc401-tenant-isolation, community-cross-site-boundaries, perf04-sites-count-free): the F4 insurance is green on the final tree                                                                                 |
| Production build                            | **NOT RUN** — one solo attempt OOM-killed at "Creating an optimized production build …" with no code error (the documented rig ceiling on this VM class); CI arbitrates, as in PERF-03/04/05 and HARD-05                                                                                                         |

SCOPE §5 freshness items 1–2 and 5–7 (publish/unpublish/rollback/
scheduled release/delete against a live world, theme change,
private-data non-leakage) are covered by construction (request-scoped
dedupe has no cross-request residue) and by the existing suites the
coordinator's gauntlet runs; they were not re-run as scripted
bench-world checks in this lane — stated plainly rather than
claimed. Items 3 (revocation/two-actor), 4 (cross-site), 6 (redirect
correctness at the loader level) and 8 (characterization parity)
are pinned by the new unit tests above.

## Residuals, stated plainly

- The article route's remaining 112.1 calls/req are the loaders
  outside this lane's dedupe set: host resolution across proxy +
  render passes (`sites` shape still 8.0/req), the depth-2
  presentation bundle and author/member resolution (users 8.0/req,
  content shapes 7.0/req), and the serial candidate-probe chain
  (F6, untouched per the brief). The dedupe set this lane owned is
  exhausted: every remaining repeated shape belongs to a loader the
  brief or SCOPE placed out of scope (PERF-07 bundle territory,
  probe-chain restructuring, or proxy work).
- The proxy still pays a full site + redirect resolution per
  request in its own scope. `cache()` cannot span proxy→render in
  Next 16.4.5 (measured); removing that execution is a proxy
  restructuring question, not a caching one, and the brief forbids
  proxy changes in this lane.
- `getAllIndexableDiscoveryDocuments` remains O(corpus) per
  execution (F2's deeper fix); this lane only stopped the archive
  request from paying it more than once.

## Files in this lane

- `src/modules/public/discovery.ts`, `src/modules/public/hierarchy.ts`,
  `src/modules/public/site-visibility.ts`,
  `src/modules/public/publications.ts` (new),
  `src/modules/editorial/persistence.ts`,
  `src/app/(frontend)/layout.tsx`, `src/app/(frontend)/page.tsx`,
  `src/app/(frontend)/[...path]/page.tsx` — the fix (8 files).
- `tests/unit/perf06-characterization.test.ts`,
  `tests/unit/perf06-request-dedupe.test.ts` — new tests.
- `docs/rc4/privileged-call-baseline.json` — the F5 extraction moved
  one `overrideAccess` call into `publications.ts` and removed the
  three inline copies (catch-all page 14→13, layout 2→1, home page
  5→4; net 2,544→2,542 occurrences, 589→590 entries). Applied as a
  surgical hand edit preserving the file's existing serialization;
  the scanner's own regeneration was verified semantically identical
  (its only other delta is the known em-dash escaping artifact) and
  the ratchet passes in check mode.
- `docs/v1/perf/evidence/PERF-06/` — INVENTORY.md, SCOPE.md,
  BASELINE.md (Worker A), BENCH.md, RESULT.md, metrics.json, and the
  four bench JSONs (before/after × all-modules/Lean).
