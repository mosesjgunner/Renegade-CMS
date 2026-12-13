# UX2-01 — One coherent operator workspace and navigation: RESULT

**Lane:** V1-UX-02 / UX2-01 (re-fire; the first worker created the branch
and worktree and stopped before any work — this pass continued from that
preserved state).
**Base SHA:** `666103a4d8009cfda88ae8af3396c10b0cc25e6d` (GitHub main,
merge of PR #312). **Branch:** `v1-ux2-01-operator-nav`.
**Resulting commit:** recorded in the delivery report (one local commit;
no push, no PR — the push is the owner's tap).
**Finding closed:** UX2F-001 (P2) — all three defects.

**Implementation verdict: PASS** (all three defects repaired, unit +
integration + targeted browser proof green).
**Acceptance verdict: PARTIAL / NOT RUN in full** — the pre-existing
browser matrix test (b) could not be completed on this rig (dev-server
OOM, §5) and the production build is CI-arbitrated (§6). Nothing here
claims release acceptance; V1-39 remains the governing gate.

---

## 1. What changed (paths / symbols)

| Path                                        | Change                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/admin/OperatorNav.tsx`         | Flat 20-link row replaced with task-oriented groups. New exports: `OPERATOR_NAV_GROUPS` data via `operatorNavGroups(showInterviews)`, `operatorNavItems(showInterviews)`, `operatorNavCurrentHref(pathname, items)`. Groups render as `role="group"` landmarks with visible headings inside the one `nav[aria-label="Operator"]`. |
| `src/modules/admin/ActiveSiteIndicator.tsx` | New presentational `ActiveSiteResolutionNotice` (`role="alert"`, plain language: "Active site unavailable. We could not load the site this workspace acts on… Reload the page; if this keeps happening, contact support.").                                                                                                       |
| `src/app/(frontend)/admin/layout.tsx`       | Active-site resolution `catch` now sets `siteResolutionFailed`; the shell renders `ActiveSiteResolutionNotice` in place of the old silent `<span/>` on failure. Success and no-site paths unchanged; shell (nav + children) always renders. No access checks changed.                                                             |
| `tests/unit/ux2-01-operator-nav.test.tsx`   | NEW — 11 tests: URL preservation, group structure, Interviews position/visibility, current-marker truthfulness (incl. fail-before regressions), layout failure/success rendering with a throwing grant resolver.                                                                                                                  |
| `tests/browser/v1-ux01-navigation.spec.ts`  | New test `(e)` (TP-A02): owner/administrator/staff × Interviews on/off in the real shell, grouped structure, truthful current marker, 320/375px reachability with no page-level horizontal overflow.                                                                                                                              |

`src/modules/creator-studio/CreatorWorkspace.tsx` was NOT touched
(hard exclusion honored). No server-side authorization was changed —
UI visibility only; the layout's Interviews condition (owner/
administrator + collection exists; staff never) is byte-identical logic.

### Grouping (validated against what the links actually are)

Publishing (Dashboard, Posts, Pages, Editorial Workflow, Releases,
Calendar) · Site (Menus, Guided setup) · Media & Creator (Media,
Interviews\*, AI Studio) · Audience & Distribution (Audience, Social
Distribution, Email Composer) · Commerce (Catalog — the products
catalog, Commerce Operations, Earn Center, POD & Fulfillment) ·
Operations (Telemetry & Experiments, Operations, Migration).
\*Interviews only when the existing layout condition enables it, in its
historical position immediately after Media. The pack's proposed
"Community" group was NOT created: the operator shell has no community
link, and an empty group would be decoration, not navigation. All 20
static URLs (21 with Interviews) are preserved verbatim — asserted by
unit test against the legacy href set.

## 2. Reproduction + repair, per defect

1. **Flat nav.** Reproduced by UX2-00 (A02, source-verified) and by the
   fail-before probe in §4: pre-fix render has no `role="group"`.
   Repair: grouped structure above, reusing the existing link styling
   and the PublisherDashboard-era shell — no second nav engine.
2. **False current marker.** Pre-fix fallback `?? items[0]` marked
   Dashboard `aria-current` on every unmatched route. Fail-before probe
   (component-only test run against the stashed pre-fix tree): all 3
   probes failed pre-fix, pass post-fix. Repair:
   `operatorNavCurrentHref` — non-dashboard links match exact/nested;
   Dashboard is current only when the pathname is exactly `/admin`;
   unmatched routes (e.g. `/admin/capabilities`, `/adminx`) claim NO
   current link.
3. **Silent site-resolution failure.** Pre-fix `catch` rendered an
   empty `<span/>`. Repair: visible `ActiveSiteResolutionNotice` in the
   shell; the shell and page content still render (asserted in the unit
   layout test with a throwing grant resolver). Proof level: **unit**
   (rendered layout with mocked Payload/grant) — browser fault
   injection into the server layout's grant resolver is not feasible
   with the current harness (no fault-injection hook exists for
   `resolveOperatorGrantContext`), so the unit leg is the honest proof;
   the browser leg proves the success path renders the indicator in the
   real shell (tests (a)–(e) all render the shell with a resolved site).

## 3. Commands and the runners' own counts

| Command                                                        | Result                                                                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                                       | PASS — 877 packages.                                                                                                          |
| `npx vitest run tests/unit/ux2-01-operator-nav.test.tsx`       | PASS — 1 file, **11 passed (11)**.                                                                                            |
| Fail-before probe (scratch test, pre-fix tree via `git stash`) | **3 failed (3)** pre-fix; the same assertions pass post-fix in the committed unit suite. Scratch file deleted, not committed. |
| `npm run format:check` (repo-wide, as CI)                      | PASS — "All matched files use Prettier code style!"                                                                           |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`     | PASS — exit 0.                                                                                                                |
| `npx vitest run tests/unit` (canonical scope, solo)            | PASS — **525 test files passed (525); 4687 tests passed (4687)**.                                                             |
| Integration (below)                                            | PASS — **2 files, 27 tests passed**.                                                                                          |
| Browser spec (below)                                           | MIXED — see §5.                                                                                                               |
| Production build                                               | **NOT RUN** — rig OOM history; CI arbitrates (§6).                                                                            |

Integration detail: dedicated DB `ux201_release_acceptance` (created
for this lane; template `~/workspace/18b-mig.env`, DB name repointed),
prepared with `npm run test:migrations:fresh`, then
`node scripts/run-integration.mjs tests/integration/canonical-information-architecture.integration.test.ts tests/integration/integrations-admin-api.integration.test.ts`
→ 2 files passed, 27 tests passed. (First attempt without the migration
prep failed on the un-migrated schema — prep is the harness's own
convention, as in `verify-browser.ts`.)

## 4. Browser proof (TP-A02)

Vehicle: Playwright, dev server (`npx next dev --webpack -p 3110`,
the CE-04/UX-01 local pattern) against dedicated DB
`ux201_browser_release_acceptance` (fresh migrations + fixture seed).
The canonical gate vehicle is the production standalone build, which
is NOT RUN locally (§6) — dev-server results below are labeled as such.

| Test                               | Verdict          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) dual-shell experiment          | PASS (57.8s)     | Pre-existing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| (a2) Payload-nav click             | PASS (3.2m)      | Pre-existing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| (b) role × route matrix            | **FAIL — rig**   | Three attempts; each died from rig memory exhaustion (cell `oomKills: 1`): attempt 1 dev server OOM-killed before the matrix; attempt 2 member magic-link verify returned "Community site unavailable" from the cold dev server (the same call against a warm server returns the correct 400 invalid-token — site resolution itself is healthy); attempt 3 ran the full 19.8m matrix and failed only on cells recorded after the server died (`chrome-error://chromewebdata/`, status −1, e.g. signed-out `/admin/ai`). No completed cell showed a product assertion failure. This test's failing legs (member sign-in, signed-out redirects) are untouched by this lane's diff. |
| (c) search negatives               | PASS (17.8s)     | Pre-existing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| (d) post-fix navigation assertions | PARTIAL          | Parts (i)–(iii) PASS — including the OperatorNav presence + `aria-current` assertions on `/admin/operations`. Part (iv) BLOCKED by the vehicle: the webpack dev server fails to build `/members/settings/orders` (`UnhandledSchemeError: Reading from "node:crypto"` via `src/modules/commerce/catalog.ts`) — a dev-mode bundling artifact on a member page this lane does not touch; the production build is the canonical vehicle for that page.                                                                                                                                                                                                                               |
| (e) **UX2-01 TP-A02** (new)        | **PASS (37.9s)** | Owner/administrator see 21 links incl. Interviews; staff sees exactly 20 and no Interviews; all six group landmarks present for every role; on `/admin/operations` exactly one `aria-current="page"` (Operations) and Dashboard does NOT claim current; at 320px and 375px no page-level horizontal overflow (`scrollWidth ≤ innerWidth + 1`) and the Operations link is reachable/visible.                                                                                                                                                                                                                                                                                      |

Lean/full module leg of TP-A02: the browser server runs
`RENEGADE_MODULES=all`; the Interviews-off state is proven at unit
level (`operatorNavItems(false)` = the exact 20 legacy hrefs, no
Interviews; rendered nav omits it) and the staff browser leg proves
the role half against the real shell. A second browser server in lean
mode was not run — recorded here rather than claimed.

Run hygiene: all browser runs were serialized (this lane waited out
the UX2-03 lane's suites before starting; overlapped results were not
used). Spec runs regenerate `docs/v1/ux/evidence/UX-01/raw/*` and
`src/app/(payload)/admin/importMap.js`; those run artifacts were
reverted and are not part of this commit.

## 5. Verdicts per item

| Item                                                                   | Verdict                                                                                                                                         |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Grouped, task-oriented operator nav; URLs/visibility preserved         | PASS                                                                                                                                            |
| Truthful current marker (Dashboard only on `/admin`; unmatched = none) | PASS                                                                                                                                            |
| Visible active-site failure state, shell still renders                 | PASS (unit-level proof; browser fault injection not feasible — §2.3)                                                                            |
| TP-A02 role/module matrix                                              | PASS for the UX2-01 surface (test (e) + unit); full pre-existing matrix (b) FAIL — rig OOM, not a product failure on any completed cell         |
| 320/375px nav reachability, no page-level overflow                     | PASS (test (e))                                                                                                                                 |
| format:check / typecheck / unit / integration                          | PASS                                                                                                                                            |
| Production build                                                       | NOT RUN — rig OOMs on production builds by standing practice; CI arbitrates                                                                     |
| UX2F-001 disposition                                                   | CLOSED by this lane's implementation; acceptance of the full browser matrix on the canonical (production-build) vehicle remains for CI / UX2-16 |

**Implementation completion: complete. Acceptance: partial** — the
remaining acceptance evidence (full (b) matrix and (d)(iv) on the
production vehicle, plus CI build) belongs to the CI gate / UX2-16,
not to this lane's local rig.
