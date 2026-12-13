# UX2-05 (PARTIAL) — Studio navigation, V1-16 INV-02 roster/controls leg, UXF-055 studio scope

- **Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (fresh `refs/gh/main`, fetched this run)
- **Branch:** `v1-ux2-05-studio-nav`
- **Resulting commit:** recorded in the lane report to the parent agent (this file is committed in it).
- **Scope note:** PARTIAL lane. Everything dependent on `src/modules/creator-studio/CreatorWorkspace.tsx` is HELD (see §5) — that file was never edited. Implementation completion is reported separately from acceptance (§7).

## 1. UX2F-003 (P3) — StudioNavigation discoverability + truthful current marker — **PASS** (implementation; browser walk NOT RUN, see §6)

**Reproduction (source, base):** `StudioNavigation.tsx` exposed exactly 3 destinations (`/studio/create`, `/studio`, `/studio/portfolio`) while 12+ studio page routes exist, and its fallback (`?? links[1]`) marked "My Studio" current on every other studio route.

**Repair:** `StudioNavigation.tsx` rewritten around the real route tree (no invented routes). `studioLinks` now lists, task-ordered: My Studio `/studio`, Create `/studio/create`, Record `/studio/record`, Upload `/studio/create/upload`, Go Live `/studio/create/live`, Media Editor `/studio/media-edit`, Submissions `/studio/submissions`, External Videos `/studio/external-video`, Catalog Import `/studio/catalog-import`, Catalog Releases `/studio/catalog-release`, My Portfolio `/studio/portfolio`, Export My Data `/studio/portability`. Current marking is the **longest** matching href (`studioCurrentHref`): `/studio` matches only exactly, so routes with no nav destination (a show's podcast studio at `/studio/<showId>`, portfolio previews resolve to My Portfolio) never falsely mark My Studio. The existing hide-under-`/studio/guest/` behavior is preserved.

**Regression (fail-before / pass-after):** `tests/unit/ux2-05-studio-navigation.test.tsx` (7 tests, happy-dom, mocked `usePathname`).

- Against the base component: **5 failed, 2 passed** (the 2 passes are the preserved behaviors: guest-hide and exact `/studio` current).
- Against the repair: **7 passed**. Covers all five TP-A04 destinations (catalog import, submissions, external video, media-edit, portability) present as nav links from the studio nav, current-marker correctness per route, longest-match (Upload/Go Live beat Create), no-current on `/studio/<showId>`, guest-hide.

TP-A04's literal browser walk is NOT RUN (§6); the discoverability half is proven at component level — every TP-A04 target is one click from the nav rendered on every studio page by `studio/layout.tsx`.

## 2. V1-16 INV-02 — roster/controls leg — **PASS** (controls + roster built and proven; browser journey NOT RUN, §6)

**State on base (verified):** `docs/v1/evidence/V1-16/RESULT.md` records INV-02's 7 PostgreSQL/handler tests passing with "the page controls and authorized roster remain open." Source confirmed it: `listRsvps`/`countRsvpsByStatus` in `src/modules/events/rsvps.ts` had **no production callers**, the RSVP API route (`api/events/[id]/rsvp/route.ts`) had only POST/DELETE, and the public event renderer (`[...path]/page.tsx`) offered only the external `registrationUrl` "Register" link. That is a verified UX gap in the roster/controls surface, so this lane built it:

- **Controls:** `src/modules/events/EventRsvpControls.tsx` — member RSVP/Cancel against the existing route (member CSRF cookie pattern used by other member components), waitlist/confirmed status messaging, and a 401 response renders a real sign-in link (no text-only dead end). Rendered in the event-details section of the public event page alongside the external Register link.
- **Roster route:** GET added to `api/events/[id]/rsvp/route.ts` — the first production caller of `listRsvps`/`countRsvpsByStatus`. It authenticates the **operator** via Payload auth and delegates the grant check to the service (fails closed 403). Anonymous and member-session callers get 401.
- **Roster UI:** `src/modules/events/EventRsvpRoster.tsx` — renders the roster only when the operator GET succeeds; on 401/403 it renders nothing (no client-side leak).

**Proof:**

- Existing suite `tests/integration/rc406-events-rsvp.integration.test.ts` on the migrated dedicated DB: **7 passed** (includes service-level `listRsvps` operator-pass / null-user-reject assertions).
- New `tests/integration/ux2-05-rsvp-roster-route.integration.test.ts`: **1 passed** — anonymous GET → 401 with no roster data; member-session GET → 401 with no roster data. The authenticated-operator 200 path is covered at service level by the rc406 suite; a route-level operator-login test is not possible because operator sign-in is passkey-only by design (`disableLocalStrategy: true` on the users collection — password login is Forbidden, attempted and confirmed this run).
- New `tests/unit/ux2-05-rsvp-controls.test.tsx`: **4 passed** — register flow + cancel offer, 401 → sign-in link, roster render on operator success (cancelled entries excluded), roster renders nothing on 403.

**Not this lane:** INV-10's persisted-policy-edit failure is V1-16's own item — not touched, not fixed here.

## 3. UXF-055 family, studio scope (outside CreatorWorkspace) — **PASS**

Inventory of studio-adjacent/member surfaces rendering a text-only signed-out gate with no sign-in link or next action, and disposition:

| Surface                                                   | Finding                                                                               | Disposition                                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/studio/record` page                                     | Text-only "Sign in with an account…" for both signed-out and signed-in-without-access | **Repaired:** signed-out now renders `StudioSignInLink`; signed-in-without-access gets its own truthful message |
| `/studio/media-edit` page                                 | Same text-only gate                                                                   | **Repaired:** same split as record                                                                              |
| `ExternalVideoWorkspace` (`/studio/external-video`)       | Load failure "Sign in to manage external videos." as bare `role=status` text          | **Repaired:** load-failure state now also renders a sign-in prompt                                              |
| `PortfolioWorkspace` (`/studio/portfolio`)                | Load failure message text-only, no next action                                        | **Repaired:** load-failure state renders a sign-in prompt                                                       |
| `SubmissionWorkspace` (`/studio/submissions`)             | Initial load failure message text-only                                                | **Repaired:** load-failure state renders a sign-in prompt                                                       |
| `/studio/catalog-import` page                             | Access-check failure message text-only                                                | **Repaired:** access-failure state renders a sign-in prompt                                                     |
| `/studio/catalog-release` page                            | Initial load failure `role=alert` text-only                                           | **Repaired:** load-failure state renders a sign-in prompt                                                       |
| `[showId]` `LiveSettingsPanel`                            | Already renders "Sign in again (opens a new tab)" link                                | Reviewed — not diseased, no change                                                                              |
| `[showId]` `HostStage` "Sign in as a broadcast operator…" | Instruction inside an operator surface, not a signed-out gate                         | Reviewed — not a gate, no change                                                                                |

Repairs use a shared on-main primitive, `src/modules/creator-studio/StudioSignInLink.tsx` (a real `next/link` to `/login?reason=signin-required`, the pattern `LiveSettingsPanel` already used). No UX2-02 kit code was duplicated or forked.

**Filed remainder (outside studio scope, named, not chased):** the in-place signed-out states on `/messages`, `/notifications`, `/social-studio`, `/graphics-studio` (per the UX2-00 delta-ledger's unnumbered UXF-055-family row) remain **FILED → UX-14** as the signed-out gating consistency family.

## 4. Verification (final tree, serial)

| Stage                                      | Command                                                                                                                                                                                                                                                                                                                         | Result                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Format                                     | `npm run format:check`                                                                                                                                                                                                                                                                                                          | First run flagged 3 files (media-edit page, 2 new test files); fixed with prettier, rerun **clean (exit 0)** |
| Typecheck                                  | `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`                                                                                                                                                                                                                                                                      | **Exit 0**                                                                                                   |
| New unit tests                             | `npx vitest run tests/unit/ux2-05-studio-navigation.test.tsx tests/unit/ux2-05-rsvp-controls.test.tsx`                                                                                                                                                                                                                          | **11 passed** (2 files)                                                                                      |
| Fail-before                                | same nav test against base `StudioNavigation.tsx` (via `git stash`)                                                                                                                                                                                                                                                             | **5 failed, 2 passed**                                                                                       |
| Full unit                                  | `npx vitest run tests/unit`                                                                                                                                                                                                                                                                                                     | **526 files passed; 4,687 tests passed; exit 0**                                                             |
| Migrations                                 | `npm run db:migrate` on `ux205_rsvp_release_acceptance`                                                                                                                                                                                                                                                                         | **196/196 applied, exit 0**                                                                                  |
| Integration (RSVP)                         | `npm run test:integration -- tests/integration/rc406-events-rsvp.integration.test.ts`                                                                                                                                                                                                                                           | **7 passed**                                                                                                 |
| Integration (roster route + studio suites) | `npm run test:integration -- tests/integration/ux2-05-rsvp-roster-route.integration.test.ts tests/integration/cre01-studio.integration.test.ts tests/integration/cre02-submissions.integration.test.ts tests/integration/cre13-catalog-release.integration.test.ts tests/integration/rc312-creator-catalog.integration.test.ts` | **5 files; 11 passed, 1 skipped; exit 0**                                                                    |
| Browser                                    | TP-A04 walk + studio/event browser specs                                                                                                                                                                                                                                                                                        | **NOT RUN** (§6)                                                                                             |
| Production build                           | —                                                                                                                                                                                                                                                                                                                               | **NOT RUN** (§6)                                                                                             |

Integration DB: dedicated `ux205_rsvp_release_acceptance` (env derived from `~/workspace/18b-mig.env`), migrated fresh this run. All heavy suites were run serially after a `pgrep` check for other lanes' runners.

## 5. HELD (CreatorWorkspace dependency — UX2-03 lane owns that file; not edited, not improvised around)

- **UX2F-004 surface half** — the unsaved-work-loss repair as applied in `CreatorWorkspace.tsx` (pattern lane is UX2-03; the surface adoption is HELD).
- **UX2F-005 CreatorWorkspace adoption** — actionable recovery (retry/sign-in controls) in `CreatorWorkspace.tsx`'s error branches is HELD.
- **UXF-055 studio-gate instance in CreatorWorkspace** — "Please sign in to open your studio." (`CreatorWorkspace.tsx:32`, rendered text-only) is HELD; the rest of the studio-scope family is repaired in §3.
- **TP-A06** — CreatorWorkspace failure drills (401/403/save-failure) are HELD with the items above.

## 6. NOT RUN stages and reasons

- **Browser (TP-A04 walk, affected studio/event specs): NOT RUN.** The Playwright harness (`playwright.config.ts`) serves a standalone **production** artifact; the production build is excluded on this rig (below), so the harness cannot start. TP-A04 is proven at component level (§1) instead. No chrome-error/rig failure was dressed up as a product result.
- **Production build: NOT RUN** — per lane instructions (rig OOMs on production builds; CI arbitrates).

## 7. Composition-deferred kit adoptions

- **UX2-02 `SurfaceStatePanel` kit:** exists only on UX2-02's unmerged branch, not on this base. No adoption was faked or forked. The signed-out prompts in §3 were buildable with on-main primitives (`next/link`, the existing LiveSettingsPanel login pattern) and were built that way. Adopting the shared kit for the studio error/empty states (including the HELD CreatorWorkspace error branches, UX2F-005) is **composition-deferred** to the lane that lands after UX2-02 merges.

## 8. Implementation vs acceptance

Implementation is complete for the three in-scope items (§1–§3) with unit + integration proof on the exact final tree. Acceptance that remains open: the TP-A04 **browser** walk (needs the production-artifact harness / CI), the INV-02 browser journey, and every HELD CreatorWorkspace item in §5 (UX2-03 dependency). No verdict above claims those.
