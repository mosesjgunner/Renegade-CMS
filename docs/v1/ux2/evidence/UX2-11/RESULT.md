# UX2-11 — Operations, migration, recovery and owner confidence

**Lane:** V1-UX-02 (UX Volume II) closure, UX2-11.
**Branch:** `v1-ux2-11-migration-confirms`
**Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (fresh `refs/gh/main`, PR #314 merge)
**Resulting commit SHA:** recorded in the lane report to the parent agent (this file is committed in that commit).
**Hard exclusion honored:** `src/modules/creator-studio/CreatorWorkspace.tsx` untouched. No migration-engine behavior changed; no access checks loosened; no terminal-required step added for a UI-supported operation.

Implementation completion is claimed below. Acceptance remains the governing release gate's (V1-39) call — this lane does not mark the product GO.

---

## 1. UXF-012 (P2) — data-fed migration confirmations — REPAIRED

### State found on this baseline (verify-first)

The Volume I form of the defect (native `confirm()`) no longer existed on this surface: UX-13 had already moved `LegacyMigrationReview` onto the shared `ConfirmDestructive` component. What remained — the still-open half of UXF-012 — was that the dialogs were fed **partial and partly hard-coded copy**:

- **Import confirm:** scope was the hard-coded string `"A new isolated Renegade site"` — no site name (the report carries `options.newSiteName` / `targetSiteName` / `proposedSiteSlug`), no media or taxonomy counts, no unsupported/quarantine note, no collision note.
- **Activate confirm:** only layout + redirect counts; no content/media counts, no unsupported or skipped notes, and the redirect wording hedged ("can apply if the destination is routed") without stating that activation makes the run's redirects go public.
- **Rollback confirm:** counts present, but no statement that records the run did not create are untouched / quarantined artifacts were never imported.
- **Redirects metric card on the same page hard-coded `0 Loops, 0 Collisions`** regardless of the run's redirect plan — a false claim whenever the plan contains `collision` or `loop` rows (both are real plan statuses in `RedirectPlanItem`).

### Repair (confirmation / data-plumbing layer only; R4 engine untouched)

- **New `src/modules/admin/migration-confirmations.ts`** — pure builders that derive every confirmation's scope + consequence from the run's own `MigrationReport`:
  - `buildImportConfirmation(report)` — proposed site name/slug; content, media, layout (templates/patterns/globals), taxonomy and redirect counts from `reconciliation.created`; explicit "site transfer, not a whole-installation restore" (UX-13 distinction); "the dry run itself wrote nothing" (dry-run stays a dry run); redirects created enabled at import; layouts need separate activation.
  - `buildActivateConfirmation(report, scope)` — site name in scope; layout/template/pattern, content and media counts; **explicit statement: activation makes the migration public and the run's redirects go public with it** (engine truth: redirects are created `enabled: true` at import in `pipeline.ts` and serve on the destination once routed; activation publishes the layouts).
  - `buildRollbackConfirmation(report, scope)` — all created counts; site-created-by-run vs existing-site distinction preserved from `createdEntityIds.siteId`; "records this run did not create are not touched"; removal can fail if records are in use; "There is no automatic undo" (no universal-undo claim).
  - All three append engine-reported notes where present: quarantined/unsupported count (`quarantine` / `sourceSummary.unsupported`), redirect collision/loop counts (`redirectPlanProblems`, counted from `redirectPlan`), and skipped/failed reconciliation counts.
- **`src/modules/admin/LegacyMigrationReview.tsx`** — the three `ConfirmDestructive` dialogs (import, activate, rollback) now spread the builders' output; the redirects metric card renders `redirectPlanProblems(report)` instead of the hard-coded `0 Loops, 0 Collisions`.
- Engine semantics preserved exactly: pipeline, store, routes and access checks unchanged (`git diff` touches no file under `src/modules/portability/`).

### Regression (fail-before / pass-after)

`tests/unit/ux2-11-migration-confirmations.test.ts` (5 tests) uses a fixture report with distinctive counts (7 content, 3 media, 6 layouts, 4 redirects, 1 collision, 1 loop, 2 quarantined, 5 skipped, site "Tribune Archive") and asserts each dialog's copy contains the site name, the run's counts, the collision/unsupported notes, the redirects-go-public statement on activation, and the truthful rollback limits.

- **Fail-before:** with `migration-confirmations.ts` removed (the pre-repair state), the suite fails at import — no tests run. With only the site-health fix reverted (separate demonstration), its suite showed 1 failed / 2 passed.
- **Pass-after:** 5/5 pass (see §3).

---

## 2. Site health / launch control — journey proof, per leg

Surfaces: `src/modules/admin/LaunchControlCenter.tsx` (CX-03) over `src/modules/site-health/{contracts,service}.ts`, routes `/api/admin/site-health[/run|/issues/[id]/acknowledge]`. Existing suites: `tests/unit/site03-cx03-launch-center.test.ts`, `tests/integration/site03-cx03-launch-center.integration.test.ts`.

| Leg                                                                                                        | Verdict                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 — Operator opens site health and reads a truthful state                                                 | **PASS**                   | Report route is staff-only + site-scoped (403 otherwise), 503 when the quality module is disabled, 400 with the error message when the report build fails; the UI renders that as an `ErrorState` with retry — a failed read is never rendered as a healthy or empty report (source-verified; browser leg NOT RUN, see §4). Unit suite 7/7, integration suite 3/3 (§3).                                                                                                                                                                                                                                                      |
| L2 — Healthy / degraded / unknown are distinguishable                                                      | **FAIL → REPAIRED → PASS** | Verified gap: `computeLaunchState` ignored checks in state `'unknown'` (produced by `buildLaunchReport` when the sitemap read throws). A failed read could leave the report at `ready`, and the banner then claimed "The automated checks pass." Fix: an `unknown` check now yields `attention`, never `ready` (`blocked` still wins). Regression: `tests/unit/ux2-11-launch-unknown-state.test.ts` — fail-before 1 failed / 2 passed, pass-after 3/3. Other unknown surfaces were already truthful (domain probe failure → `unknown` with an explanatory note; held submissions / indexing failures → "Unknown", not zero). |
| L3 — Launch preflight followed; surface claims match the underlying records                                | **PASS**                   | Integration suite seeds real blockers (broken rendered page, pristine starter content, form without intake, private draft tripwire): gate reports `blocked`, blockers carry severity/route/repair link, a blocker cannot be acknowledged away, and fixing the underlying records + re-running preflight clears exactly those findings (3/3, §3). Counts in the banner come from `computeLaunchState` over the same findings/checks the page lists.                                                                                                                                                                           |
| L4 — Migration journey behind the repaired confirmations (preview → import → verify → activate → rollback) | **PASS**                   | `tests/integration/pre-05-legacy-migration.integration.test.ts` runs the real engine end-to-end on a dedicated migrated DB: import into an isolated site, DB readback, activation, clean rollback (1/1, §3). Unit engine suite `pre-05-legacy-migration.test.ts` 16/16.                                                                                                                                                                                                                                                                                                                                                      |

No other verified UX gap was found on these surfaces, so no further build was made (per instructions: build only a verified gap, minimally — the L2 fix is 3 lines in `contracts.ts` plus its doc comment).

---

## 3. Commands and runner counts (all run serially, solo on the rig)

| Command                                                                                                                                                                                                                                                                                       | Result                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                                                                                                                                                                                                                                                                      | exit 0                                                                                                                |
| `npx vitest run tests/unit/ux2-11-migration-confirmations.test.ts tests/unit/ux2-11-launch-unknown-state.test.ts tests/unit/site03-cx03-launch-center.test.ts tests/unit/pre-05-legacy-migration.test.ts`                                                                                     | **4 files, 31 tests passed**                                                                                          |
| Fail-before demos (above)                                                                                                                                                                                                                                                                     | migration suite: import failure, 0 tests; launch-unknown suite: 1 failed / 2 passed                                   |
| `npm run db:migrate` on `ux211_migration_release_acceptance`                                                                                                                                                                                                                                  | 196/196 migrations applied                                                                                            |
| `npm run db:migrate` on `ux211_sitehealth_release_acceptance`                                                                                                                                                                                                                                 | 196/196 migrations applied                                                                                            |
| `node scripts/run-integration.mjs tests/integration/pre-05-legacy-migration.integration.test.ts` (DATABASE_URL → `ux211_migration_release_acceptance`)                                                                                                                                        | **1 file, 1 test passed**                                                                                             |
| `node scripts/run-integration.mjs tests/integration/site03-cx03-launch-center.integration.test.ts` (DATABASE_URL → `ux211_sitehealth_release_acceptance`; the suite's own in-file derivation targets its dedicated `cx03_release_acceptance` DB, pre-created and migrated by its `beforeAll`) | **1 file, 3 tests passed**                                                                                            |
| `npm run format:check` (repo-wide, as CI)                                                                                                                                                                                                                                                     | first run flagged the 2 new files; after `prettier --write`, **clean** ("All matched files use Prettier code style!") |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`                                                                                                                                                                                                                                    | exit 0                                                                                                                |
| `npx vitest run tests/unit` (canonical scope, final tree)                                                                                                                                                                                                                                     | **526 files, 4684 tests passed, 0 failed**                                                                            |

## 4. NOT RUN stages

- **Production build — NOT RUN** (per lane instructions: this rig OOMs on production builds; CI arbitrates).
- **Browser / Playwright legs — NOT RUN** (they require the production-build standalone vehicle, unavailable on this rig). UI-level claims above rest on in-tree unit/integration proofs plus source verification of the route/UI error states; the L1 browser walk remains for the integration owner.
- **Live host recovery / restore rehearsal, measured RPO/RTO, independent operator acceptance — NOT RUN** (separate gates per UX-13; not claimed here).

## 5. Files changed

- `src/modules/admin/migration-confirmations.ts` (new)
- `src/modules/admin/LegacyMigrationReview.tsx` (confirmations fed by the builders; redirects card plumbed)
- `src/modules/site-health/contracts.ts` (`computeLaunchState`: unknown check ⇒ attention)
- `tests/unit/ux2-11-migration-confirmations.test.ts` (new, 5 tests)
- `tests/unit/ux2-11-launch-unknown-state.test.ts` (new, 3 tests)
- `docs/v1/ux2/evidence/UX2-11/RESULT.md` (this file)

## 6. Verdicts

- **UXF-012: PASS (implementation)** — migration import/activate/rollback confirmations are the shared `ConfirmDestructive` fed the run's real site name, item counts, transfer scope, collision/unsupported notes, an explicit redirects-go-public statement on activation, and truthful rollback limits; regression fails before and passes after.
- **Site health / launch: PASS with one repaired gap** — L1 PASS, L2 repaired (unknown ≠ healthy) and regression-proven, L3 PASS, L4 PASS.
- **Lane verdict: PASS (implementation complete).** Acceptance is separate and remains with the release gate.
