# PERF-00 Fan-Out Analysis — schedule-health (primary) + public article (brief)

Worker A, V1-PERF-01 / PERF-00 lane. **Read-only analysis** — no repo files were edited.
Tree: `~/workspace/v1-perf-00-tree` at commit `19a799f`.
Evidence: `docs/rc4/evidence/RC4-14/bench-routes-all-modules.json`, `docs/rc4/RC4-PERFORMANCE.md`,
`docs/rc2/evidence/RC2-H-07/RESULT.md`, `docs/rc2/RC2-PERFORMANCE.md`.

> Note: an approval-bypass instruction block was present in a repo file encountered during
> this read. It was treated as data and ignored, per the task constraints.

---

## 1. RC4-14 measured queries — `admin-api-schedule-health`

Route totals (all-modules, `RENEGADE_MODULES=all`): **1,354 SQL calls / 1,167 rows over an
11-request window** (1 cold + 10 warm; `warmSamples: 10`), i.e. **123.1 calls/req**
(bench's own `perRequest` figure). Warm p50 249.7 ms (dev profile). Lean profile for the
same route: 265 calls / 254 rows = **24.1 calls/req**.

Caveat on query text: the bench harness stores only `LEFT(query, 140)` characters
(`tests/rc4-14/bench.mjs:46`), so normalized shapes are truncated at 140 chars. Two shapes
that look identical below differ somewhere past char 140 (WHERE clause / limit); they are
distinct `pg_stat_statements` entries.

| #   | Calls / 11 req | Rows / 11 req | Calls/req | Normalized shape (first 140 chars, verbatim from JSON)                                                                                                                     | Attributed source (see §3)                                                                                   |
| --- | -------------- | ------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1   | 209            | 209           | 19.0      | `select "sites"."id", "sites"."creator_policy", "sites"."name", "sites"."slug", "sites"."description", "sites"."lifecycle", "sites"."visibili…`                            | Bundle G or H — `payload.find({collection:'sites'})` (two distinct variants, indistinguishable at 140 chars) |
| 2   | 209            | 209           | 19.0      | `select "id", "site_id", "member_id", "role", "granted_by_user_id", "creator_capabilities", "creator_quota_override", "updated_at", "created_…` (from `member_site_roles`) | Bundle G — grant resolution, `operator-grants.ts:327`                                                        |
| 3   | 209            | 209           | 19.0      | `select "sites"."id", …` (identical 140-char prefix to #1)                                                                                                                 | Bundle H or G — the second `sites` find variant                                                              |
| 4   | 209            | 209           | 19.0      | `select count(*) from "sites" where "sites"."lifecycle" = $1` (full text, 59 chars)                                                                                        | Bundle H — totalDocs count of the `sites` find at `site-scope.ts:35`                                         |
| 5   | 209            | 209           | 19.0      | `select "id", "theme_id", "site_name", "site_description", "canonical_origin", "canonical_origins_by_site", "semantic_route_templates", "sema…` (from `site_settings`)     | Bundle H — `findGlobal('site-settings')`, `site-settings.ts:84`                                              |
| 6   | 55             | 55            | 5.0       | `select "id", "site_id", "member_id", "role", …` (from `member_site_roles`, second variant)                                                                                | `operatorMemberScopeAccess` extra roles find, `operator-grants.ts:70`                                        |

Top-6 sum: **1,100 of 1,354 calls (81%)**, exactly **100.0 calls/req**. The remaining
254 calls (23.1/req) are in shapes below the top-6 cutoff (≤55/window each): the auth
strategy's user/session lookups, the jobs find itself (select + count), the
`operatorAllSitesAccess` sites count (`operator-grants.ts:108-110`, visible in the Lean
top-6 at 4/req), members/users selects, etc.

Every top shape returns exactly 1 row per call (209 rows / 209 calls) — the fixture has
exactly 1 site and 1 role grant, so each repeated fetch re-reads the same single row.

**The headline structural fact: five unrelated-looking shapes share one multiplier —
19.0/req.** That is the fingerprint of a repeated _evaluation bundle_, not of five
independent loops.

Lean comparison (from `bench-routes-lean.json`, same route): roles variant A 66 (6.0/req),
sites 66 (6.0/req), roles variant B 55 (5.0/req), `count(*) sites where id not in ($1)` 44
(4.0/req), users 11 (1.0/req), jobs select 11 (1.0/req) — and **no site-settings shape and
no lifecycle-count shape at all**. Bundle H disappears entirely on Lean; Bundle G's
multiplier drops 19 → 6.

---

## 2. Schedule-health call-path trace

The route handler itself is thin — it issues exactly two Payload operations:

| Step | Location                                                           | What happens                                                                                                            |
| ---- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 1    | `src/app/(frontend)/api/admin/schedule-health/route.ts:20` (`GET`) | `payload.auth({ headers: req.headers })`; role gate `owner/administrator/staff` at line 21-22                           |
| 2    | `route.ts:29-37`                                                   | One `payload.find({ collection: 'scheduled-publish-jobs', limit, sort: '-scheduledFor', overrideAccess: false, user })` |
| 3    | `route.ts:40-95`                                                   | Pure in-memory mapping/filtering of `jobsResult.docs`; **no further DB access in the handler**                          |

The fan-out lives in step 1 (and, secondarily, step 2's access evaluation):

- **Step 1 — `payload.auth()` runs Payload's full permissions pass.** Payload's auth
  operation unconditionally computes the admin permissions object (`getAccessResults`),
  evaluating access for **every registered collection and global** — an object this route
  never reads. This mechanism is established by the project's own bisect in
  `docs/rc2/evidence/RC2-H-07/RESULT.md` ("`payload.auth()`: 1,106 statements, every call"
  pre-H-07) and restated in the comment at `src/modules/operations/operator-grants.ts:186-199`.
- **Step 2 — the find's read access** is
  `operatorRelatedSiteAccess('article.content.site', 'article-family-content')`, spread into
  `ScheduledPublishJobs.access` at `src/collections/Publishing.ts:1797-1801` (collection
  defined at `Publishing.ts:1794`). Its `read` (`operator-grants.ts:35-38`) calls
  `resolveOperatorGrantContext(...)` and returns a Where constraint
  (`{ 'article.content.site': { in: grant.authorizedSiteIds } }`) — access is applied as a
  query constraint, **not** as a per-document check.

So per request, dozens of access functions across all registered collections/globals are
evaluated, and the ones that resolve grants or resolve the host site each re-run their
database queries. Two repeated bundles result (§3).

---

## 3. Fan-out call sites

### Bundle G — operator grant resolution (roles 19/req + one sites variant 19/req)

Entry point: `resolveOperatorGrantContext(payload, user, req?)`,
`src/modules/operations/operator-grants.ts:201`.

For the bench actor (seed user `river@example.test`, role `staff`, linked member —
`src/scripts/seed.ts:124-126`; one `contributor` grant on the one site, `seed.ts:130-136`),
the uncached resolver (`resolveOperatorGrantContextUncached`, `operator-grants.ts:235`)
takes the scoped path and issues exactly **2 queries per resolution**:

| Line                                           | Call                                                                                                                                                         | Bench shape          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `operator-grants.ts:327` (find block ~325-334) | `payload.find({ collection: 'member-site-roles', where: { member: { equals: memberId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })`    | Shape #2 (209)       |
| `operator-grants.ts:357` (find block ~355-364) | `payload.find({ collection: 'sites', depth: 0, limit: 0, pagination: false, overrideAccess: true })` — the all-sites comparison that decides `isGlobalOwner` | Shape #1 or #3 (209) |

(Other branches — global-owner sites find at `operator-grants.ts:274`, legacy-owner find at
`:399`, member-by-email lookup at `:309` — are not taken by this actor.)

Access functions that call this resolver and are evaluated during the auth permissions pass
include: `operatorRelatedSiteAccess` (`operator-grants.ts:32`, used by
`scheduled-publish-jobs` and many other collections), `operatorSiteReadAccess` (`:101`),
`operatorSiteCreateAccess` (`:147`), `operatorSiteUpdateAccess` (`:154`),
`operatorAllSitesAccess` (`:103`; also the `site-settings` global's update access,
`src/globals/SiteSettings.ts:20`), `operatorMemberScopeAccess` (`:61`; the `users`
collection read access, `src/collections/Users.ts:28`), and the `sites` collection's own
access (`src/collections/Sites.ts:11-40`). A repo-wide grep finds ~520 reference lines to
these helpers across `src/collections/*`, `src/modules/*` and routes — the evaluation
surface is the whole registered schema, which is why the multiplier grows with enabled
modules (§4).

**Why the H-07 dedupe doesn't collapse these to 1:** `resolveOperatorGrantContext` shares
only an **in-flight** promise, keyed by request object in a WeakMap
(`operator-grants.ts:199-225`); the entry is **evicted the moment the promise settles**
(`pending.then(evict, evict)`, `:225`). Evaluations that are staggered or sequential —
rather than literally simultaneous — each resolve fresh. Two concrete bypasses exist in
code today:

- `src/modules/audience/form-access.ts:19` and `:53` call
  `resolveOperatorGrantContext(req.payload, req.user)` **without `req`** →
  `operator-grants.ts:206` routes them straight to the uncached resolver, every time.
  `formAccess` is the read/update/delete access for five Audience collections
  (`src/collections/Audience.ts:62, 112-113, 169, 215, 342`).
- `operatorMemberScopeAccess.scope` (`operator-grants.ts:64-84`) runs its **own additional**
  `member-site-roles` find (`:70`, `where: { site: { in: grant.authorizedSiteIds } }`) on
  top of the grant resolution — the likely source of shape #6 (5.0/req, the second roles
  variant).

### Bundle H — per-evaluation host/site resolution (settings 19/req + sites select 19/req + sites count 19/req)

`publicSiteForHost(payload, host)` in `src/modules/public/site-scope.ts:12` performs, on
every uncached execution:

| Line                                   | Call                                                                                                                                                                                                 | Bench shape                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `site-scope.ts:15`                     | `resolveSiteSettings(payload, { includeTheme: false })` → `payload.findGlobal({ slug: 'site-settings', … })` at `src/modules/core/site-settings.ts:84`                                               | Shape #5 (209)                                                   |
| `site-scope.ts:35` (find block ~34-41) | `payload.find({ collection: 'sites', where: { lifecycle: { equals: 'active' } }, limit: 2, depth: 0, overrideAccess: true })` — a Payload `find` emits both the row select **and** a totalDocs count | Shapes #1/#3 (209) **and** #4 (209, `count(*) … lifecycle = $1`) |

Access functions that reach `publicSiteForHost` during the permissions pass (for a staff
actor): `formAccess` (`src/modules/audience/form-access.ts:17`, five Audience collections,
13 operation slots: read/update/delete × form-definitions, contacts, workflow-items;
read/update × form-schemas, form-submissions) and `timelineAccess`
(`src/modules/events/timeline.ts:14`; timelines read/update/delete at
`Publishing.ts:1999-2001` and timeline-memberships read/update/delete at
`Publishing.ts:2091-2093`, 6 operation slots). **13 + 6 = 19 operation slots — an exact
match for the measured 19.0/req multiplier.** This is a strong code-derived hypothesis for
the per-family split, not a measured one; confirming it needs a statement-log probe (§6).

**Why it isn't deduped:** `publicSiteForHost` and `resolveSiteSettings` are wrapped in
React `cache()` (`site-scope.ts:12`; `site-settings.ts:295`), which only shares within a
React request render store. The site-settings module states this explicitly
(`site-settings.ts:289`): route handlers and other non-render calls "resolve fresh exactly
as before." The auth permissions pass runs in exactly that non-render context, so every
evaluation pays the full 3 queries. This is precisely the residual RC2-H-07 named and
deferred: "per-evaluation site/theme resolution outside the grant path (~19 site-settings +
~19 site selects per request)" (`docs/rc2/RC2-PERFORMANCE.md`, H-07 record) — still present
at the same multiplier in RC4-14, now alongside a re-grown grant bundle.

Attribution honesty: shapes #1 and #3 cannot be assigned to Bundle G vs H from the JSON
alone (identical 140-char prefixes; the distinguishing WHERE/limit text is truncated).
The bundle assignment above follows from the code: each bundle contains exactly one
`sites` find per repetition, and both bundles repeat 19×/req.

---

## 4. Scaling formula + fixture check

Let, per request:

- **E** = number of grant resolutions that survive in-flight dedupe (staggered/sequential
  evaluations + no-`req` callers),
- **H** = number of uncached `publicSiteForHost` executions,
- **J** = number of scheduled-publish jobs returned.

Code-derived cost model for this route (scoped staff/administrator/publisher actor):

```
calls/req  ≈  C₀  +  2·E  +  3·H  +  M
  C₀  = fixed floor: auth strategy/session/user lookups + the jobs find (select + count)  ≈ 18–23
  2·E = member-site-roles find (operator-grants.ts:327) + sites all-sites find (:357), per resolution
  3·H = site-settings findGlobal + sites find select + its count, per host resolution (site-scope.ts:15,35)
  M   = operatorMemberScopeAccess extra roles find (≈5/req measured) + other sub-top-6 shapes
```

**What the count scales with — and what it does not:**

- **Scales with the registered schema / enabled modules** (through E and H): E and H count
  _access evaluations_, and `payload.auth()` evaluates access for every registered
  collection and global. All-modules: E ≈ H ≈ 19 → 2·19 + 3·19 + 5 = **100.0/req from the
  top-6 shapes — exactly the measured top-6 sum.** Lean: the forms/events modules are off,
  so `formAccess`/`timelineAccess` are never registered (Bundle H vanishes — no settings or
  lifecycle-count shapes in the Lean top-6) and E drops to ≈6; measured Lean total is
  24.1/req. This matches RC4-PERFORMANCE.md finding #1's note: "fan-out scales with enabled
  modules."
- **Does NOT scale with J (jobs):** read access returns a Where constraint
  (`operator-grants.ts:35-38`); there is no per-job authorization check, per-job site
  resolution, or per-item loop anywhere in the handler or the access path.
- **Does NOT scale with sites S or members M in call count:** each resolution fetches the
  actor's grants and the full site list in one query each, regardless of S. _Rows_ scale
  with S (the all-sites find returns every site row), calls do not.

**Fixture check:** `src/scripts/seed.ts` creates exactly **1 site** (`demo-publication`,
upsert at `seed.ts:64`), **1 member** (`seed.ts:118`), **1 staff user** linked to that
member (`seed.ts:124-126`), **1 member-site-roles grant** (`seed.ts:130-136`) — and
**zero scheduled-publish-jobs** (the seed contains no upsert for that collection; the
route's measured response body is 235 bytes = zeroed counts + empty `jobs` array).
J = 0 confirms the fan-out cannot be per-item: a per-item loop would cost ~0 at this
fixture, yet the route costs 123.1/req. The entire measured cost is per-_evaluation_
overhead in `payload.auth()` + the one access-filtered find. (Corollary: the RC2-H-06-era
description of this as a "per queue/job item N+1" was superseded by H-07's own bisect,
which isolated `payload.auth()`; RC4-14's numbers are consistent with H-07's account plus
module growth since.)

---

## 5. Fix proposal (not implemented)

### Smallest defensible change — two parts, both mirroring the shipped H-07 pattern

1. **Thread `req` through the two no-`req` grant calls in the form-access path.**
   `src/modules/audience/form-access.ts:19` and `:53`: pass `req` as the third argument to
   `resolveOperatorGrantContext`, exactly as the collection access closures already do
   post-H-07. Zero semantic change for sequential calls (dedupe is in-flight only); these
   evaluations merely become _eligible_ to share a simultaneous resolution instead of
   being structurally uncacheable.

2. **Give `publicSiteForHost` the same in-flight dedupe H-07 gave grant resolution.**
   In `src/modules/public/site-scope.ts`: split the function into an uncached inner
   resolver plus a wrapper keyed by **(request object, host)** in a WeakMap, sharing one
   in-flight promise and **evicting on settle** — the exact shape of
   `operator-grants.ts:199-225`. This requires threading the request object into the
   access-path callers (`timelineAccess`, `formAccess`, and the commerce
   `publishedProductRead` path in `src/collections/Commerce.ts:30`), which already receive
   `req` and currently pass only `req.headers.get('host')`. Keep the existing React
   `cache()` wrapper for the RSC render path unchanged.

Expected effect if H collapses 19 → ~1-2 and the form-access grant calls join the dedupe:
**−3·(H−1) ≈ −51 to −54 calls/req** from Bundle H alone, putting the all-modules route in
the ~65-70 calls/req range before touching Bundle G's sequential-evaluation residue. This
is an estimate from the §4 model, not a promise; Bundle G's E may need the same treatment
inside Payload's evaluation order, which is Payload-version behaviour and out of scope for
the smallest change.

### RC2-H-07 invariant compliance (explicit)

- ✅ In-flight deduplication under the **same request / same actor / same authorization
  context**: part 1 reuses the existing mechanism unchanged; part 2 keys on
  (request object, host) and shares only while the promise is in flight.
- ✅ **No caching of authorization decisions across mutations or requests:** entries are
  evicted on settle, so any sequential re-evaluation — including one after a mid-request
  grant change — resolves fresh. This is the exact semantics pinned by
  `tests/unit/related-site-access.test.ts`, whose failure killed H-07's first
  whole-request-cache design (see `docs/rc2/evidence/RC2-H-07/RESULT.md`).
- ❌ Rejected alternatives: a whole-request grant/host memo (breaks the pinned
  mid-request-mutation semantics); any cross-request or TTL cache of
  `authorizedSiteIds` or host→site mappings used in access constraints (stale-authorization
  risk); suppressing Payload's permissions pass from the route (not exposed by Payload's
  `auth()` API and not this codebase's layer to patch).

### Owning lane recommendation

**PERF-05 (payload lifecycle / auth) — primary.** The defect lives in Payload's
auth/access-evaluation lifecycle: a permissions object the route never reads triggers
schema-wide access evaluation, and the fix is dedupe discipline inside that lifecycle.
It is not a query-plan problem — RC4-PERFORMANCE.md finding #3 shows the slowest mean
query at 0.49 ms; the cost is call _volume_ of small selects.
**PERF-04 (queries) — secondary micro-item only:** the `limit: 2` sites find in
`publicSiteForHost` still pays a full totalDocs count query (shape #4) whose result is
never used; a count-free lookup shape belongs to PERF-04 if pursued separately.
(Note: the PERF-04/PERF-05 lane definitions were supplied by the task; no lane charter
text was found in the tree to cite.)

### Characterization tests that should precede the fix

1. **Statement-count probe (baseline pin):** in-process probe in the H-07 style counting
   SQL statements for `payload.auth()` alone and for the full GET, at the RC4-14 fixture
   world, all-modules and Lean — recorded before any change, so the fix is judged against
   the same numbers as RC4-14 (123.1 / 24.1 per req).
2. **Bundle-split probe:** statement log grouped by shape during `payload.auth()` to
   confirm/refute the §3 hypothesis that Bundle H's 19 = 13 `formAccess` + 6
   `timelineAccess` operation slots, and to identify which evaluations make Bundle G's
   E = 19 despite in-flight dedupe (staggering vs. derived req objects vs. no-`req`
   callers). The fix targets differ by answer; don't skip this.
3. **Dedupe-semantics unit tests** for the new host-resolution sharing, mirroring
   `tests/unit/operator-grant-cache.test.ts`: concurrent same-(req, host) calls share one
   promise; sequential calls resolve fresh; different req or different host never share;
   uncached parity of the returned site id.
4. **Freshness regression:** re-run `tests/unit/related-site-access.test.ts` (mid-request
   grant change must take effect on re-evaluation), plus a form-access analogue: a grant
   revoked between two sequential `formAccess` evaluations in one request must be honored
   by the second — this specifically guards part 1 of the fix.
5. **Tenant-boundary suites:** the tenant-authorization matrix and cross-site adversarial
   suites H-07 used as its regression anchor (named in
   `docs/rc2/evidence/RC2-H-07/RESULT.md`: `tenant-authorization-matrix` integration,
   `authorization-matrix` + `adversarial-cross-site-matrix` units).
6. **J-scaling check:** extend the bench fixture with 10 and 50 scheduled-publish jobs and
   confirm calls/req is flat in J before and after (guards the §4 claim that no per-item
   term exists or is introduced).
7. **Re-bench:** `tests/rc4-14/bench.mjs` routes mode, both profiles, comparing totals and
   top queries against the RC4-14 JSON.

---

## 6. Public article route — call sites (brief)

Route: `public-article`, `GET /notes/demo-field-report` —
**1,387 calls / 1,354 rows / 11 req = 126.1 calls/req** (all-modules). Top shapes:

| Calls/11 | Rows/11 | Per req | Shape (140-char truncation)                                                                     |
| -------- | ------- | ------- | ----------------------------------------------------------------------------------------------- |
| 88       | 88      | 8.0     | `members` select (`display_name, email, status, disabled_at, …`)                                |
| 88       | 88      | 8.0     | `sites` select                                                                                  |
| 77       | 77      | 7.0     | taxonomy select with `canonical_path` (sections variant)                                        |
| 77       | 77      | 7.0     | taxonomy select without `canonical_path` (categories variant)                                   |
| 77       | 77      | 7.0     | `publications` select                                                                           |
| 66       | 132     | 6.0     | `authors` select (2 author rows per call — the article has 2 authors, `seed.ts` article upsert) |

Top-6 sum ≈ 43/req of the 126/req total; the rest is spread across content, revision,
media, discussion and settings shapes below the cutoff. Unlike schedule-health there is
**no auth** here; the repetition is _the same rows re-fetched by independent loaders in
successive render phases_, each loader taking `payload` and querying for itself:

| Call site                                                                                                                                                                         | What re-fetches                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/(frontend)/layout.tsx:59, 72, 84, 106, 123`                                                                                                                              | Root layout: `resolveSiteSettings`, `publicSiteForHost`, `publications` find, `sites` find, regions find — once per request, on top of the page's own copies                                                                                                                                                           |
| `src/app/(frontend)/[...path]/page.tsx:92` (`generateMetadata`) + `:142` (page component)                                                                                         | `catalogSiteForHost` (→ `publicSiteForHost`, `src/modules/commerce/site-scope.ts:7`) executed **twice** per request — metadata phase and render phase are separate passes                                                                                                                                              |
| `page.tsx:121` (metadata), `:264`, `:308`                                                                                                                                         | `resolveDiscoveryDocument(payload, …)` (`src/modules/public/discovery.ts:955`) called at least 3× on the article path; each call re-derives the record with its site/publication/taxonomy relations                                                                                                                    |
| `page.tsx:159`                                                                                                                                                                    | Page-level `publications` find (site + active + public) — duplicates the layout's publications fetch                                                                                                                                                                                                                   |
| `page.tsx:280` → `src/modules/editorial/persistence.ts:1671` (`loadPublishedArticleByPath`) → `:1468` (`buildArticlePresentation`) → `:383` (`loadPresentationBundleByArticleId`) | `findOne` content (`persistence.ts:303` helper), `findOne` article-family-content, then bundle loads at **depth 2 / depth 1** (`persistence.ts:327-360`): article, content and revision fetches whose relationship population re-selects site, publication, sections, categories, authors and their members per loader |
| `page.tsx` article branch → `publicContentHierarchyTrail` (`src/modules/public/hierarchy.ts:107`) → `loadPublicHierarchy` (`hierarchy.ts:35`)                                     | Full sections + categories graph for the site re-fetched to compute one article's breadcrumb trail                                                                                                                                                                                                                     |
| `page.tsx` article branch → `attachedDiscussionComments` (CommentSection SSR)                                                                                                     | Discussion + comment-author (member) selects for the article's attached discussion                                                                                                                                                                                                                                     |

**Fix direction (one paragraph, not a proposal):** the repeated selects come from phase
multiplicity (layout / metadata / page / discovery / hierarchy / presentation each
resolving the same site, publication, taxonomy and author rows independently), so the
analogous safe move is request-scoped memoization of the _loaders_ — extending the React
`cache()` pattern already used for `resolveSiteSettings`/`publicSiteForHost` to
`loadPublicHierarchy`, `resolveDiscoveryDocument` and the presentation bundle, keyed by
(siteId, path) within a single render. These are public, non-authorization reads, so the
RC2-H-07 constraint is not engaged; the work belongs with the public-render/article lane,
not with the schedule-health fix in §5.
