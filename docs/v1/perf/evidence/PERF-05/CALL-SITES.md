# PERF-05 — Call-Site Re-Verification (Step 1)

Worker A, V1-PERF-05 lane. Base: GitHub main `3c95155` (branch
`v1-perf-05-fanout`). PERF-00's FANOUT-ANALYSIS.md was written against
`19a799f`; since then PERF-01/02/04 and the HARD lanes merged, so every
line number below was re-read from the current tree. Verdicts:
**CONFIRMED** = claim holds at (nearly) the cited location;
**MOVED** = same code, new line numbers; **CHANGED** = code differs
materially from the PERF-00 description; **GONE** = no longer exists.

Summary: 0 sites GONE. Every PERF-00 structural claim still holds; most
line numbers moved by small deltas. Two additions since PERF-00 are
noted (schedule-health POST handler; `checkOperatorRecordAccess` /
`preserveRecordRelationshipsAccess` in operator-grants.ts). One
PERF-00 imprecision corrected: the second req-less grant call
(form-access.ts:53) lives in the `guardFormWrite` beforeChange hook,
not in `formAccess` itself.

## (a) `src/modules/operations/operator-grants.ts` (446 lines)

| PERF-00 claim (at 19a799f)                                  | Current location                                                                | Verdict             | Current code (brief)                                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveOperatorGrantContext` entry at :201                 | :207                                                                            | MOVED               | `export function resolveOperatorGrantContext(payload, user, req?)`                                                                                                           |
| In-flight WeakMap dedupe at :199-225                        | WeakMap decl :205; wrapper body :207-235                                        | MOVED               | `const grantContextByRequest = new WeakMap<object, Map<string, Promise<OperatorGrantContext>>>()`; key = `asId(user.id)\|role\|asId(member)\|email`                          |
| Evict-on-settle `pending.then(evict, evict)` at :225        | :233                                                                            | MOVED               | `pending.then(evict, evict)` — unchanged semantics                                                                                                                           |
| Comment re `payload.auth()` permissions pass at :186-199    | :186-199                                                                        | CONFIRMED           | "Payload evaluates collection/field access for EVERY collection when a route calls `payload.auth()` … one admin auth cost ~1,100 SQL statements (measured in RC2-H-06/H-07)" |
| Uncached resolver at :235                                   | `resolveOperatorGrantContextUncached` :244                                      | MOVED               | same structure                                                                                                                                                               |
| Scoped-path member-site-roles find at :327 (block ~325-334) | :335-343                                                                        | MOVED               | `payload.find({ collection: 'member-site-roles', where: { member: { equals: memberId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })`                    |
| Scoped-path all-sites find at :357 (block ~355-364)         | :366-373                                                                        | MOVED               | `payload.find({ collection: 'sites', depth: 0, limit: 0, pagination: false, overrideAccess: true })` — decides `isAllSites` → `isGlobalOwner`                                |
| Global-owner sites find at :274                             | :283-291                                                                        | MOVED               | same find shape, early-return branch                                                                                                                                         |
| Member-by-email lookup at :309                              | :318-326                                                                        | MOVED               | `payload.find({ collection: 'members', where: { email: { equals: email } }, limit: 1, … })`                                                                                  |
| Legacy-owner sites find at :399                             | :408-415                                                                        | MOVED               | same find shape                                                                                                                                                              |
| `operatorMemberScopeAccess` at :61; extra roles find at :70 | fn :67; `scope` :68-84; extra find :76-83                                       | MOVED               | `payload.find({ collection: 'member-site-roles', where: { site: { in: grant.authorizedSiteIds } }, … })` on top of the grant resolution — unchanged                          |
| `operatorRelatedSiteAccess` at :32                          | :33 (read :36-40)                                                               | MOVED               | read/canReference/update all call `resolveOperatorGrantContext(req.payload, req.user, req)` — req already threaded                                                           |
| `operatorSiteReadAccess` at :101                            | :102-106                                                                        | MOVED               | passes `req`                                                                                                                                                                 |
| `operatorAllSitesAccess` at :103; sites count at :108-110   | :111-121; count :116-120                                                        | MOVED               | `req.payload.count({ collection: 'sites', where: { id: { not_in: grant.authorizedSiteIds } } })`                                                                             |
| `operatorSiteCreateAccess` at :147                          | :144-148                                                                        | MOVED               | passes `req` (via `checkOperatorSiteAccess(…, req)`)                                                                                                                         |
| `operatorSiteUpdateAccess` at :154                          | :151-159                                                                        | MOVED               | passes `req`; delegates to `operatorSiteReadAccess({ req })`                                                                                                                 |
| — (not in PERF-00)                                          | `preserveRecordRelationshipsAccess` :4-29; `checkOperatorRecordAccess` :124-142 | CHANGED (additions) | New helpers added since 19a799f; both thread `req`/`req?` into grant resolution. No fan-out impact.                                                                          |

## (b) `src/modules/audience/form-access.ts` (115 lines)

| PERF-00 claim                                                           | Current location                           | Verdict                                                 | Notes                                                                                                                        |
| ----------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `resolveOperatorGrantContext(req.payload, req.user)` WITHOUT req at :19 | :19, inside `formAccess` (:14-31)          | CONFIRMED                                               | Still req-less. A repo-wide grep for req-less grant calls returns exactly these two sites in all of `src/`.                  |
| Same at :53                                                             | :53, inside `guardFormWrite` (:33-115)     | CONFIRMED (precisely: in the hook, not in `formAccess`) | Still req-less. `guardFormWrite` is a `CollectionBeforeChangeHook` and receives `req`, so threading is possible identically. |
| `formAccess` also resolves the host site                                | :17 (`formAccess`), :52 (`guardFormWrite`) | CONFIRMED                                               | `publicSiteForHost(req.payload, req.headers.get('host'))` — host only, no req threaded (fix part 2 target).                  |
| Collections served                                                      | `src/collections/Audience.ts`              | CONFIRMED                                               | See slot recount in (g).                                                                                                     |

## (c) `src/modules/public/site-scope.ts` (113 lines) — `publicSiteForHost`

| PERF-00 claim                                                               | Current location                                                    | Verdict              | Notes                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicSiteForHost` at :12, React `cache()` wrapper                         | :12 — the exported const IS the `cache(async (payload, host) => …)` | CONFIRMED            | Signature `(payload: Payload, hostValue: string \| null)`. No separate inner/outer split exists yet — fix part 2 creates it.                                                                                                                                                                                                                                            |
| Settings read at :15 → `findGlobal` at site-settings.ts:84                  | :15; `findGlobal` still at site-settings.ts:84                      | CONFIRMED            | `resolveSiteSettings(payload, { includeTheme: false })`                                                                                                                                                                                                                                                                                                                 |
| Fallback sites find at :35 (block ~34-41), `limit: 2`, emits select + count | :42-49                                                              | CHANGED (by PERF-04) | Now `limit: 2, pagination: false` — **no count query**. Docs read: `docs[0]`, `docs.length` only.                                                                                                                                                                                                                                                                       |
| Per-evaluation cost = 3 queries                                             | —                                                                   | CHANGED (by PERF-04) | Common fallback path now **2 queries**: `findGlobal` + fallback sites find. The primary-site find (:89-97, `limit: 10, pagination: false`, also count-free) adds a 3rd only on the canonical/local + no-origin-match branch; the LOCAL_E2E find (:62-70, `limit: 1, pagination: false`) only in e2e mode. Bundle H per-evaluation cost on current main = **2** (was 3). |
| `resolveSiteSettings` `cache()` note at site-settings.ts:289-295            | Comment :283-295; cached wrapper :297-300; export :302-305          | CONFIRMED            | "route handlers and other non-render calls … resolve fresh exactly as before" — unchanged.                                                                                                                                                                                                                                                                              |

### Callers of `publicSiteForHost` / `catalogSiteForHost`

Full grep (current tree): ~150 call sites. Categories:

- **Access-path callers that already receive a Payload `req` (fix part 2
  threading targets, per PERF-00 §5):**
  - `src/modules/audience/form-access.ts:17` (`formAccess`), `:52` (`guardFormWrite`)
  - `src/modules/events/timeline.ts:14` (`timelineAccess`), `:52` (`guardTimelineWrite`)
  - `src/collections/Commerce.ts:30` (`publishedProductRead`)
  - Also with `req` in hand but NOT named in PERF-00 §5 (left unchanged
    by this lane): `src/modules/commerce/cart-access.ts:34`.
- **`catalogSiteForHost`** (`src/modules/commerce/site-scope.ts:7-11`)
  merely delegates: `publicSiteForHost(payload, host)`, no finds of its
  own (CONFIRMED vs PERF-04 RESULT). Its callers are route handlers and
  RSC pages passing only `(payload, host)` — none receives a Payload
  access `req`; route handlers hold a `NextRequest`/`Request`, which is
  a different object from the Payload req the access pass sees, so
  threading it would not join the access-pass dedupe. Out of §5 scope.
- **Render-path / route-handler callers (payload + host only):** the
  `(frontend)` layout/pages, `src/proxy.ts:73`, ~40 community routes,
  commerce routes, feeds, sitemap, analytics routes, etc. These keep
  today's behavior exactly (React `cache()` on the render path;
  fresh resolution in route handlers).

## (d) `src/modules/events/timeline.ts` (106 lines) — `timelineAccess`

| PERF-00 claim                                               | Current location                        | Verdict   | Notes                                                                                                                                                              |
| ----------------------------------------------------------- | --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `timelineAccess` at :14 calls `publicSiteForHost` host-only | fn :11-27; call :14                     | CONFIRMED | `publicSiteForHost(req.payload, req.headers.get('host'))` — `req` is in scope and currently unused for site resolution. `guardTimelineWrite` does the same at :52. |
| Slots: timelines + timeline-memberships r/u/d               | `Publishing.ts:1999-2001`, `:2091-2093` | CONFIRMED | 6 slots — see (g).                                                                                                                                                 |

## (e) `src/collections/Commerce.ts` — `publishedProductRead`

| PERF-00 claim        | Current location    | Verdict   | Notes                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commerce path at :30 | fn :27-34; call :30 | CONFIRMED | Staff branch delegates to `operatorSiteReadAccess({ req })`; non-staff branch: `publicSiteForHost(req.payload, req.headers.get('host'))` then returns `{ and: [{ site: { equals: siteId } }, { state: { equals: 'published' } }] }` or `false`. Wired as products read access at :116. `req` in scope — threading target. |

## (f) Schedule-health route — `src/app/(frontend)/api/admin/schedule-health/route.ts` (180 lines)

| PERF-00 claim                      | Current location                                                          | Verdict            | Notes                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET` at :20 does `payload.auth()` | `GET` :17; `payload.auth({ headers: req.headers })` :20                   | CONFIRMED          | Role gate owner/administrator/staff at :21-22.                                                                                                       |
| One find at :29-37                 | :29-36                                                                    | CONFIRMED          | `payload.find({ collection: 'scheduled-publish-jobs', limit, sort: '-scheduledFor', overrideAccess: false, user })`; remainder is in-memory mapping. |
| — (not in PERF-00)                 | `POST` handler :95-180, own `payload.auth` :100 + `samePublicOrigin` gate | CHANGED (addition) | Added since 19a799f; does not alter the GET fan-out model.                                                                                           |

## (g) Operation-slot recount (current main)

**formAccess — 13 slots** (`src/collections/Audience.ts`):

| Collection       | Line     | Slots                                   |
| ---------------- | -------- | --------------------------------------- |
| form-definitions | :62      | read, update, delete (3)                |
| form-schemas     | :112-113 | read, update via `formAccess(true)` (2) |
| form-submissions | :169     | read, update (2)                        |
| contacts         | :215     | read, update, delete (3)                |
| workflow-items   | :342     | read, update, delete (3)                |

**timelineAccess — 6 slots** (`src/collections/Publishing.ts`):
timelines read/update/delete (:1999-2001, `timelineAccess(false)`) +
timeline-memberships read/update/delete (:2091-2093, `timelineAccess(true)`).

**Total 13 + 6 = 19 — CONFIRMED**, exactly PERF-00's count. (Note:
`submission-attachments` at Audience.ts:201 does NOT use formAccess;
PERF-00's five-collection list matches today's wiring exactly.)

## Net effect on the PERF-00 §4 model

- Bundle G unchanged: 2 queries per surviving grant resolution
  (roles find :335 + all-sites find :366), plus
  `operatorMemberScopeAccess`'s extra roles find (:76).
- Bundle H: per-evaluation cost drops 3 → **2** queries after PERF-04
  (count term gone). §5's expected saving becomes −2·(H−1) ≈ −36
  calls/req at H=19 instead of −51…−54; the fix itself is unchanged.
- Fix plan (§5) applies as written: (1) thread `req` at
  form-access.ts:19 and :53; (2) in-flight (req, host) dedupe for
  `publicSiteForHost`, threading `req` from `formAccess`,
  `guardFormWrite`, `timelineAccess`, `guardTimelineWrite`, and
  `publishedProductRead`. No call site is GONE; no deviation needed.

## Step 3 outcome

Implemented exactly as PERF-00 §5 prescribes, against the current
locations above — no deviations:

1. `form-access.ts:19` and `:53` now pass `req` as the third argument
   to `resolveOperatorGrantContext`.
2. `site-scope.ts`: the resolver body became
   `resolvePublicSiteForHostUncached`; `publicSiteForHost` keeps its
   exact prior behaviour as the React `cache()` wrapper over it; new
   `publicSiteForHostInRequest(payload, host, req?)` adds the
   (req, host) WeakMap in-flight dedupe (evict on settle), delegating
   to `publicSiteForHost` when no req is passed. Threaded callers:
   `formAccess`/`guardFormWrite` (form-access.ts:17, :52),
   `timelineAccess`/`guardTimelineWrite` (timeline.ts:14, :52),
   `publishedProductRead` (Commerce.ts:30).
