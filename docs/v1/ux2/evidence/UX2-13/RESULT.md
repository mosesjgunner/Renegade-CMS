# UX2-13 — Responsive, accessibility and design-consistency sweep: RESULT

**Lane:** V1-UX-02 / UX2-13 (re-fire; continued from a prior worker's preserved
worktree and read-only scoping). **Work locally only — no push, no PR.**
**Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (GitHub main).
**Branch:** `v1-ux2-13-a11y-sweep`. **Resulting commit:** recorded in the lane
report to the parent (this file is committed in that commit; `git log -1`).
**Hard exclusion honored:** `src/modules/creator-studio/CreatorWorkspace.tsx`
not touched. Public theme boundaries preserved (all changes are in
operator/admin components or the frontend admin calendar page).

**No WCAG conformance claim is made.** Evidence is automated axe
(WCAG 2.x A/AA + 2.1/2.2 AA tags) plus reflow/focus sampling in Chromium
against a dev server, per the UX-00 method. UX-14 did not establish
conformance and neither does this lane.

## Vehicle

- Dedicated DB `ux213_release_acceptance` derived from `~/workspace/18b-mig.env`;
  `npm run db:migrate` — **196/196 migrations applied**.
- Scoped spec `tests/browser/v1-ux213-a11y.spec.ts` (new, committed): owner
  passkey enrollment (UX-00 baseline pattern), then per-route measurement at
  320/375/768/1440 CSS px (document `scrollWidth` vs `clientWidth`, offender
  elements with ancestor overflow chain), full axe node detail for
  `color-contrast` and `target-size`, 15-stop keyboard/focus-indicator sample;
  plus a dark-scheme + reduced-motion pass (`emulateMedia`) over
  `/admin/calendar`, `/moderation`, `/admin/audience`.
- Server: `E2E_WEB_SERVER_COMMAND='npx next dev -p 3110 -H localhost'`.
  One initial run failed on a transient Turbopack Google-Font module
  resolution error in the dev overlay (rig, no product assertion); the
  re-run passed. Raw data: `raw/before.json`, `raw/before-dark.json`,
  `raw/after3.json`, `raw/after3-dark.json` in this directory.

## 1. UXF-034 (P3) — 320px operator overflow: FIXED (all filed pages)

Fail-before → pass-after document scrollWidth at 320px (375px in parens;
after = no overflow at 320/375/768/1440 on every page below):

| Page                    | Before                          | After     | Root cause / fix                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | ------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/admin/audience`       | 697 (697)                       | 320 (375) | Stats grids `repeat(5/4, 1fr)` → `repeat(auto-fit, minmax(min(150px,100%),1fr))`; header + title row + search bars + status-filter row `flexWrap`; five `width:100%` tables wrapped in `overflowX:auto` scroll regions; `width:100%` form controls got `boxSizing:'border-box'`; search inputs `minWidth:0`. `AudienceCommandCenter.tsx`   |
| `/admin/email-composer` | 813 (813; also overflow at 768) | 320 (375) | Main grid `1.1fr 1fr` → `minmax(0,1.1fr) minmax(0,1fr)` (+ `minWidth:0` column / preview pane); inner grids → `minmax(0,…)`; header, derive, test-send and preview-toggle rows `flexWrap`; `flex:1` controls `minWidth:0`/`border-box`; recent-campaigns `<table>` wrapped in `overflowX:auto`. `EmailComposer.tsx`                        |
| `/admin/social`         | 409 (409)                       | 320 (375) | Composer grid `7fr 5fr` → `minmax(0,7fr) minmax(0,5fr)`; `1fr 1fr` → `minmax(0,…)`; account-strip grid `minmax(280px,1fr)` → `minmax(min(280px,100%),1fr)`; header/actions/action-bar rows `flexWrap`; preview handle block `minWidth:0` + `overflowWrap:anywhere`; queue `<table>` wrapped in `overflowX:auto`. `SocialCommandCenter.tsx` |
| `/admin/ai`             | 479 (479)                       | 320 (375) | Form controls (`select`/`input`/`textarea`, class `rounded border p-2`) sized by intrinsic option width → `w-full min-w-0 max-w-full`; grid labels `min-w-0`. `AiStudio.tsx`                                                                                                                                                               |
| `/admin/catalog`        | 339 (clean)                     | 320 (375) | Products header flex row (Create / Archive / Export JSON) did not wrap → `flex-wrap`. (Its table was already inside `overflow-x-auto`.) `CatalogCommandCenter.tsx`                                                                                                                                                                         |
| `/admin/migration`      | 352 (clean)                     | 320 (375) | File `<input>`s intrinsic width inside plain labels → labels `display:block; minWidth:0`, inputs `display:block; maxWidth:'100%'`; presentation grid → `minmax(0,1fr) minmax(0,1fr)`. `LegacyMigrationReview.tsx`                                                                                                                          |
| `/moderation`           | clean (filed 367)               | 320 (375) | **Closed with measurement as evidence** — no overflow at any measured width on current code, light or dark; no change made.                                                                                                                                                                                                                |

## 2. UXF-029 residual (P2, PARTIAL) — contrast: residual FIXED on measured surfaces

Filed residual: 5 calendar nodes, 1 moderation node, admin-center slate-hex
palette. Re-measured on current code (empty-fixture owner site):

- **Calendar (`/admin/calendar`) — FIXED.** Light: 1 node before (the filed
  5 had partly closed since filing) — `text-stone-500` eyebrow
  (`.mb-4`, #79716b on #f8f6f0, 4.42:1). Dark: 10 nodes before — the same
  eyebrow (4.06:1), the two inactive view-switcher buttons
  (`text-stone-600` with no dark variant, 2.28:1), and the 7 weekday-header
  cells (`text-stone-600` on `dark:bg-stone-800`, 1.98:1); the day-cell
  meta line (`CalendarCenter.tsx` `text-[10px] text-stone-600`, no dark
  variant) was in the same class. Fixes (smallest token changes, existing
  stone palette): eyebrow → `text-stone-600 dark:text-stone-400`
  (`src/app/(frontend)/admin/calendar/page.tsx`); view buttons →
  `dark:text-stone-300`; weekday header → `dark:text-stone-300`; day-cell
  meta → `dark:text-stone-400` (`CalendarCenter.tsx`).
  **After: 0 color-contrast nodes in light and in dark.**
- **Moderation (`/moderation`) — CLOSED with measurement.** Filed 1 node
  (`.border-transparent` sample) does **not** reproduce: 0 color-contrast
  nodes in light and dark on current code. No change made; instances UX-00
  closed were not re-opened.
- **Admin-center slate-hex palette — FIXED where measured failing.**
  The measured failing instance was `/admin/migration`'s header copy:
  `#64748b` (slate-500) on the paper background, 4.40:1. All 12
  `color:'#64748b'` text usages in `LegacyMigrationReview.tsx` →
  `#475569` (slate-600, same palette). **After: 0 contrast nodes on
  `/admin/migration`.** The other slate-hex center measured clean before
  any change (`/admin/audience`: `#94a3b8` on its dark `#0f172a` canvas,
  0 nodes light/dark) — left untouched.

**Observed but NOT in the UXF-029 residual (not fixed; forwarded to
UX2-16 ledger):** `/admin/email-composer` 2 contrast nodes (green
`#16a34a`: CAN-SPAM/GDPR invariant label 3.14:1; white on `#16a34a`
schedule button 3.29:1) + 1 `link-in-text-block`; `/admin/social`
5 contrast nodes (`#6b7280` intro 4.47:1, white on `#10b981` 2.53:1,
`#9ca3af` ×2 2.53:1, `#059669` 3.76:1) + 1 `label` node. These pages were
in UX2-13 scope for reflow (UXF-034) only; their contrast nodes are
recorded in `raw/before.json` / `raw/after3.json` unchanged.

## 3. UXF-035 (P3) — Payload vendor touch targets: VENDOR OBSERVATION (not fixed)

Current measurement on `/admin` (Payload dashboard): **3 `target-size`
nodes** (filed 8; UX-00 after-fixes also saw 3). Exact nodes (all three
runs, before and after):

- `#drafts > ul > li:nth-child(2) > a` — "Privacy" draft link
- `#drafts > ul > li:nth-child(3) > a` — "Contact" draft link
- `li:nth-child(4) > a` — "About" draft link

These are stock Payload dashboard-widget links. `src/payload.config.ts`
exposes `admin.components` providers/views (the product's
`AdminA11yBridge` provider is registered) but **no theme/CSS override
seam for vendor chrome sizing was identified**; per the filing, vendor UI
is not forked inside a lane. Recorded as a vendor observation with exact
nodes; no product fix attempted.

## 4. Automated sweep (changed/touched surfaces)

Per-surface results are the after3 tables above: 9 routes ×
320/375/768/1440, light, plus dark + reduced-motion on calendar /
moderation / audience. Summary of the final run:

- Reflow: **no page-level horizontal overflow on any route at any width.**
- Axe violations after: audience 0, ai 0, catalog 0, migration 0,
  moderation 0, calendar 0 (light and dark), email-composer
  `color-contrast` 2 + `link-in-text-block` 1 (pre-existing, §2 note),
  social `color-contrast` 5 + `label` 1 (pre-existing, §2 note),
  Payload `/admin` `target-size` 3 (§3).
- Keyboard sample (15 Tab stops/route): focus-indicator misses 0 on every
  route except `/moderation`, which showed 1 miss of 15 in both the
  before and after runs (light; 1 of 9 in the dark run) — pre-existing,
  unchanged by this lane, recorded here.
- Modal focus-return: **NOT RUN** — the fixture calendar contains no
  entries, so the CalendarCenter reschedule/drag-confirm modals could not
  be triggered; no modal surface was otherwise opened by the touched
  components in this sweep. Critical controls on all touched surfaces
  remained reachable at 320px (no overflow; tab sample completed).

## 5. BLOCKED — escalations to UX2-15 (environment; never simulated)

- Real-device testing (physical phones/tablets).
- 200% zoom / text enlargement on real hardware.
- Screen-reader matrix: NVDA/Firefox, VoiceOver/Safari, TalkBack/Chrome.

## 6. Commands and counts (final tree, run serially)

| Command                                                    | Result                                                                                                            |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate` (DB `ux213_release_acceptance`)       | PASS — 196/196 migrations                                                                                         |
| Scoped browser spec `v1-ux213-a11y.spec.ts`, before run    | 1 passed (measurement recorded; first attempt failed on a transient Turbopack font-module dev-overlay error, rig) |
| Same spec, after runs (×3 iterations)                      | 1 passed each; final = `raw/after3.json`                                                                          |
| `npm run format:check`                                     | PASS — all files Prettier-clean                                                                                   |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck` | PASS                                                                                                              |
| `npx vitest run tests/unit`                                | PASS — **524 test files, 4676 tests, all passed**                                                                 |
| Production build                                           | **NOT RUN** — rig OOM history on this VM; CI arbitrates (standing practice)                                       |

## Verdicts

- UXF-034: **PASS** — every filed page re-measured; 6 pages fixed with
  fail-before/pass-after data, moderation closed on measurement.
- UXF-029 residual: **PASS on the measured residual** — calendar fixed
  (light 1→0, dark 10→0), moderation residual not reproduced (0 nodes,
  closed on measurement), slate-hex failing instance (migration) fixed
  (1→0). Non-residual contrast observations on email/social are recorded
  above for UX2-16, not silently dropped.
- UXF-035: **OBSERVATION RECORDED** — 3 vendor nodes, exact targets above;
  no config/theme seam, vendor UI not forked.
- UX2-13 lane overall: **PASS (automated scope)**, with the §5 legs
  BLOCKED and escalated to UX2-15, and modal focus-return NOT RUN (§4).
  No WCAG conformance claim.
