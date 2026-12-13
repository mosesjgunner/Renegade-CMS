# CI-FIX-319 — PR #319 browser-gate failures: diagnosis, fixes, verification

**Scope.** PR #319 (V1-UX-02, UX Volume II delivery) failed CI run
`49095540048` at step 8, "Run canonical clean-clone release verification",
inside the browser-journeys stage (`verify:release:checks` →
`test:browser:gate`). Migrations, seed, format, lint, typecheck, ratchets,
unit, integration and the production build all passed before that stage.
Four failed specs were visible in the browser-gate compact summary; this
lane reproduced and fixed all four. **All four failures are OURS — none is
inherited from main** (see the inheritance test below).

**Fix commits (local only — nothing pushed):**

- Pushed tree (`~/workspace/ux2-pushed-check-tree`, branch
  `v1-ux2-319-ci-fix`, on top of the pushed snapshot `a082088d`):
  `f04b613c` — 5 files, +28/−7.
- Delivery tree (`~/workspace/ux2-delivery-tree`, branch
  `v1-ux2-volume-ii-delivery`, on top of `13cfbe8e`): `e87b1881`
  (cherry-pick of the same change). All five changed files verified
  byte-identical between the two trees.

**Vehicle.** Local runs used the dev-server vehicle the UX2 lanes used
(`E2E_WEB_SERVER_COMMAND='npx next dev --webpack -p 3110 -H localhost'`,
dedicated `*_browser_release_acceptance` databases prepared with fresh
migrations + the fixture seed), all runs solo/serialized (never concurrent
with the UX2 follow-up lane). The production build was **not** run locally
(this rig OOMs on it); CI arbitrates it after the fix push.

**Main-CI context (from a page Matthew saved).** Main's own CI run for the
#316 merge commit `39cecd5658651588f43353ba7348e92fdbc92a44` (workflow run
#1528, job `151021578280`) ALSO failed at step 8, duration 36m 5s — close
to #319's ~38m step-8 duration. The saved page contains no log body, so
which stage/spec failed on main is not visible from it. Via the API, main
`39cecd56` carries one failed and one successful `verify` check-run.
Inheritance was therefore treated as a live hypothesis and decided by
local main-only runs of the same specs under the same vehicle (below).

---

## 1. `tests/browser/v1-ux01-navigation.spec.ts` — test (e) TP-A02

**CI failure.** `nav[aria-label="Operator"] a[href="/admin/interviews"]` —
Expected count 0, Received 1, on the "staff" leg of the role × module
matrix.

**Fail-before (reproduced byte-identically).** On the unmodified pushed
tree, running `ai-proposal-workflows.spec.ts` first (gate order) and then
test (e) reproduced the exact CI error at spec line 867: Expected 0,
Received 1.

**Root cause — test-design defect in the new test, not a product defect.**
The product nav is correct: `OperatorNav.tsx` renders Interviews only
when `showInterviews` is set, and the layout sets it only for
owner/administrator. The defect is fixture pollution across specs:
`ai-proposal-workflows.spec.ts` promotes the shared seeded operator
`river@example.test` — the only seeded user — from `staff` to `owner`
(its lines ~71 and ~363) and never restores the role. Test (e)'s staff
leg reused that user's session via `staffContext()`, so in full-gate
order the "staff" leg was silently an owner and correctly saw
Interviews. Verified directly: after an AI-spec run,
`SELECT role FROM users WHERE email='river@example.test'` returned
`owner`. **Control:** with river reset to `staff`, test (e) PASSED on the
unmodified pushed tree — the nav behavior was right; the fixture was not
role-stable.

**Verdict: OURS** (the test was added by this delivery; it does not exist
in this form on main).

**Fix.** `contextForRole` in test (e) now creates/finds a **dedicated
user for every role**; the `staff → staffContext()` shortcut was removed,
with a comment explaining the gate-order pollution. No product change.

**Pass-after.** PASS (1 passed) — run deliberately under gate-order
pollution conditions (river's role verified `owner` in the database at
run start). The dedicated staff user makes the matrix gate-order-proof.

## 2. `tests/browser/ai-proposal-workflows.spec.ts` — 'Site' label collision

**CI failure.** `locator.selectOption` strict-mode violation at spec
line 156: `getByLabel('Site')` resolved to 2 elements.

**Fail-before (reproduced exactly).** On the unmodified pushed tree the
spec failed at line 156 with the same violation: element (1)
`<div role="group" aria-label="Site">` — the new grouped OperatorNav
landmark — and element (2) the AiStudio `<select>`.

**Root cause — OURS.** UX2-01's grouped operator nav introduced a
landmark group named "Site" (Menus, Guided setup) on every operator
page, colliding with the AI Studio form control's accessible name
"Site". Two elements answering to one accessible name is an
accessibility defect in the product, not just a test problem. Note:
Playwright's label matching is substring-based for non-exact queries, so
any replacement label containing "site" would still collide.

**Inheritance test.** On unmodified main (flat nav, no group) the spec
passed line 156 in all three local runs. **Not inherited.**

**Fix.** The nav group is renamed **`Site` → `Setup`** in
`src/modules/admin/OperatorNav.tsx` (with an explanatory comment);
"Setup" contains no "site" substring and truthfully names both links
(Menus, Guided setup). Expectations updated in
`tests/unit/ux2-01-operator-nav.test.tsx` and in
`tests/browser/v1-ux01-navigation.spec.ts` (`GROUP_LABELS`).

**Pass-after.** The CI defect is verified gone: `getByLabel('Site')`
resolves to exactly one element (the select), and the journey proceeds
through connection save and the first proposal to the apply step. A full
local pass was not achieved on the dev vehicle: runs on a fresh database
stopped at line 197 (`Proposal applied` status not found inside the
spec's 5s window, action still in flight) — the **identical failure
point and shape as unmodified main's run 2** under this vehicle. That is
dev-server API latency against the spec's 5s status windows, not the CI
failure and not a product defect; the full journey is arbitrated by CI
on the production vehicle after the fix push.

## 3. `tests/browser/pre-05-legacy-migration.spec.ts` — stale copy expectation

**CI failure.** `expect(locator).toContainText(expected)` failed at
line 189.

**Fail-before (reproduced).** Expected substring `public redirect(s)`;
the rendered activation dialog instead says "…the 3 redirects created by
this run go public with it — they were created enabled at import and
serve on the destination once it is routed…".

**Root cause — OURS, intended product change; the spec expectation is
stale.** UX2-11 (UXF-012) deliberately replaced the old hard-coded
activation copy with copy fed by the run's real counts
(`src/modules/admin/migration-confirmations.ts`,
`buildActivateConfirmation`); UX2-11's own RESULT.md documents the
intended behavior: activation makes the migration public and the run's
redirects go public with it. Main's old copy contained the literal
`public redirect(s)`; the spec expectation predates UXF-012.

**Inheritance test.** pre-05 **PASSED on unmodified main** under the same
vehicle. **Not inherited.**

**Fix.** The expectation now asserts `created by this run go public` — a
count-independent substring of the intended UX2-11 copy — with a
justifying comment in the spec.

**Pass-after.** PASS (1 passed) on the fixed tree.

## 4. `tests/browser/pre-06-presentation-pass-gate.spec.ts` — same stale expectation

**CI failure.** `toContainText` failed; the spec's only such assertion is
the identical migration-activation check at line 557, expecting
`public redirect(s)`.

**Root cause / verdict: OURS** — the same stale expectation as pre-05,
predating UX2-11's intended copy. Same fix applied
(`created by this run go public`, with comment).

**Local vehicle limitation (both trees, identical).** On the dev vehicle
this spec cannot reliably reach step 12 (migration): fail-before runs on
the pushed tree stalled at step 3 (`/builder/<id>` stuck on "Loading
draft canvas…", 20s visibility window missed), and the main-only run
failed at the **identical step-3 point** (180s test timeout). The
post-fix pushed-tree run got past the builder step and died at step ~5
(`page.goto('/campaign-2026')` → `ERR_EMPTY_RESPONSE`, 180s timeout) —
dev-server fragility under this spec's long journey, present on both
trees. The changed assertion itself is proven by pre-05's full local
pass (identical dialog, identical builder copy) plus the UX2-11 unit
tests; the full pre-06 spec is arbitrated by CI after the fix push.

---

## Regression guard

- **TP-A05** (`tests/browser/ux2-03-unsaved-work.spec.ts`, the UX2F-004
  P0 regression spec): **PASS** on the fixed tree. (A first attempt
  stalled on the draft-list read under cold dev caches — a vehicle
  artifact; the fixes touch nothing in the studio path, and the solo
  rerun passed.)

## Canonical checks on the fixed tree (pushed tree, solo)

- Unit suite (`npm run test`): **531 files / 4,731 tests — all passed**,
  exit code 0.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`):
  **PASS**, exit code 0.
- Repo-wide Prettier exactly as CI (`npm run format:check`): **PASS** —
  "All matched files use Prettier code style!"

## Stages not run locally, and why

- **Production build** — not run: this rig OOMs on production builds;
  CI arbitrates after the fix push (it passed in run `49095540048`
  before the browser stage, and the only product-code change here is a
  nav group label string).
- **Full local browser gate** — not run: only the four CI-failed specs
  plus TP-A05 were run locally (plus main-only inheritance runs of the
  AI and pre-06 specs and a main-only pre-05 pass). Any further failures
  above the visible CI summary will surface on the fix-push CI run.
- **Integration suite** — not re-run locally (outside this lane's brief;
  the fixes touch one nav label string and three spec files, and the
  full unit suite covers the nav component).

## Inherited failures

**None.** All four CI failures trace to this delivery: a fixture-design
defect in the new TP-A02 test (§1), an accessible-name collision
introduced by UX2-01's grouped nav (§2), and two spec expectations left
stale by UX2-11's intended copy change (§3, §4). Main-only runs under
the same vehicle passed the decisive points (AI spec line 156 in 3/3
runs; pre-05 full pass). The timing stalls seen locally on main (AI
line 197; pre-06 step 3) reproduce identically on the fixed tree and are
dev-vehicle artifacts, not the CI failures.

## Rig incidents

Two VM replacements during this lane (each wiped `/tmp` and the local
PostgreSQL install) interrupted runs; affected runs were re-established
and re-run solo. Every result above is from a solo run on the final
fixed tree.

## Push state

**Nothing was pushed.** The fix push to PR #319 awaits Matthew's tap.
