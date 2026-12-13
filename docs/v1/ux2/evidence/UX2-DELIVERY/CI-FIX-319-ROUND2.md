# CI-FIX-319 ROUND 2 — the one remaining browser-gate failure: 320px overflow on /admin/operations

**Scope.** PR #319's CI-fix push (head `34bdf543`) failed CI again at the
browser-journeys stage — this time with **exactly one** failing test
(gate counts: expected=166, unexpected=1, flaky=0, skipped=2), read from
the signed-in log of run `49124776371`, job `151113958140`, lines
19575–19579:

- `tests/browser/v1-ux01-navigation.spec.ts` — "(e) UX2-01 TP-A02:
  grouped operator nav, role × Interviews matrix, small viewports" ::
  `Error: no page-level horizontal overflow at 320px` — Received **364**
  (document scrollWidth 364px at a 320px viewport; 44px of overflow).

The four round-1 failures are all gone in this run. This defect was
**masked in round 1, not introduced by the round-1 fix**: in round 1,
test (e) failed earlier, at the Interviews-count assertion, so its
small-viewport leg was never reached.

**Fix commits (local only — nothing pushed):**

- Pushed tree (`~/workspace/ux2-pushed-check-tree`, branch
  `v1-ux2-319-ci-fix2`, on top of round 1's `e928c306`): fix + this
  evidence (SHAs in the delivery record).
- Delivery tree (`~/workspace/ux2-delivery-tree`): cherry-picks of the
  same two commits; the changed files verified byte-identical between
  the trees.

**Vehicle.** Local runs used the dev-server vehicle
(`E2E_WEB_SERVER_COMMAND='npx next dev --webpack -p 3110 -H localhost'`,
dedicated `cifix2_browser_release_acceptance` database, fresh
migrations + fixture seed), all runs solo/serialized. The production
build was **not** run locally (this rig OOMs on it); CI arbitrates it
after the fix push. The rig lost PostgreSQL to **two VM replacements**
during this lane; it was rebuilt and the database re-prepared each
time, and any run overlapped by a replacement or an OOM kill was
discarded and re-run solo.

---

## Fail-before (reproduced exactly: scrollWidth 364 at 320px)

**Exact leg:** test (e)'s small-viewport leg — the shared seeded
operator (`river@example.test`) at **320×800** on **`/admin/operations`**,
in the state the gate reaches it: by gate order, `ai-proposal-workflows`
has already promoted river from `staff` to **owner**, so the page renders
the operator view (TaskReadinessPanel + GuidedOperationsPanel), and —
decisively — **the panels have finished loading**. On the production
vehicle the panel APIs answer in milliseconds, so the 750 ms
measurement sees the loaded page. On the dev vehicle the same APIs take
seconds (on-demand route compilation), so every earlier local (e) run
measured the _loading_ page ("Checking task readiness…"), which fits —
that is why this defect survived two rounds of local verification.

Reproduction (probe spec, temporary, deleted after use): river as
owner, 320px viewport, wait for both panels to leave their loading
states, then measure. Result before the fix:

- `document.documentElement.scrollWidth = 364`, `innerWidth = 320` —
  byte-identical to the CI measurement.
- Exactly **one** offending element in the whole document:
  `<button class="border rounded px-3 py-1">Check readiness</button>`
  — left 273, **right 364**, width 91.

**Offending element and root cause.** The button sits in the Update
section of `src/modules/admin/GuidedOperationsPanel.tsx`, in a
non-wrapping flex row with the target-version text input:

```tsx
<span className="flex gap-2 mt-1">
  <input className="border rounded px-2 py-1" … />
  <button className="border rounded px-3 py-1">Check readiness</button>
</span>
```

The row lives in a `surface-card` whose content box at a 320px
viewport is 248px wide (main `px-4` → 288; card `p-5` → 248). The
input has no width constraint, so it takes its intrinsic width
(measured 228px); flex items do not shrink below their content size
by default (`min-width: auto`), so input 228 + gap 8 + button 91 =
327px is forced into the 248px box and the button is pushed to
right-edge 364 — the page's horizontal overflow. It is the **only**
unconstrained input in the panel: every other input in the same file
already uses `block w-full`. UX2-13's 320px sweep did not catch it
because the form only exists after the panel's data loads; a sweep
that measures the loading state sees a page that fits.

(The CI digest's page snapshot beginning with a "Security" heading
does not depict this page: the digest prints the first 40 lines of
_every_ `error-context.md` in the results tree, sorted by path, and
that snapshot belongs to a different context file. The failing
assertion, the failing leg, and the 364 measurement are unambiguous
and are reproduced above.)

## Fix

Two class changes in `src/modules/admin/GuidedOperationsPanel.tsx`
(the Update section's target-version row):

- Row: `flex gap-2 mt-1` → `flex flex-wrap gap-2 mt-1` — the row may
  wrap instead of forcing its width on the page.
- Input: `border rounded px-2 py-1` → `min-w-0 flex-1 border rounded
px-2 py-1` — the input takes the space the button leaves and can
  shrink below its intrinsic width, matching how the panel's other
  inputs already behave (`block w-full`).

No test was changed; the overflow assertion stands as written. No
`overflow-x` clipping was used — the row genuinely fits: at 320px the
input takes 149px and the button stays on the same row.

## Pass-after

- Probe (same loaded-state measurement): **scrollWidth 320** at
  innerWidth 320, **zero** offending elements, panels fully loaded.
  At 375px the row's right edge (364 pre-fix) was already inside the
  viewport, consistent with CI failing only the 320px leg.
- Test (e) TP-A02 on the fixed tree: **PASS** (1 passed).
- Full `v1-ux01-navigation.spec.ts` on the fixed tree, per leg:
  (a) **PASS**, (a2) **PASS**, (c) **PASS**, (e) **PASS**;
  (b) **NOT COMPLETED locally** — the dev server is OOM-killed during
  the 19-route × role matrix on this rig (the same rig limit UX2-01
  recorded for this test; (b) passed CI in both #319 rounds and does
  not assert overflow or render the Update form for its roles);
  (d) **NOT COMPLETED locally** — the webpack dev server fails to
  build parts of the app (`UnhandledSchemeError: Reading from
"node:crypto"`, the dev-mode bundling artifact UX2-01 documented);
  a control run of (d) with the fix stashed failed the same way, so
  the local (d) failure is pre-existing vehicle behavior, not this
  fix. (d) passed CI in both #319 rounds. Both legs are arbitrated
  by CI on the production vehicle after the fix push.
- TP-A05 (`tests/browser/ux2-03-unsaved-work.spec.ts`): **PASS**.
- Unit suite: **531 files / 4,731 tests — all passed** (round 1's
  count was 4,730; the +1 is round 1's own nav test addition).
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **PASS**.
- Repo-wide Prettier exactly as CI (`npm run format:check`): **PASS**.

## Not run

- Production build — rig OOM; CI arbitrates (it passed in both prior
  #319 runs before the browser stage, and this change is two CSS
  class strings in one component).
- Test (b) and (d) to completion locally — dev-vehicle limits
  documented above; CI arbitrates on the production vehicle.
- The rest of the browser gate beyond the navigation spec + TP-A05 —
  round 2's CI summary proves the remaining 165 expected tests pass
  on the pushed head; the fix touches one component used by no other
  gate surface (GuidedOperationsPanel renders only on
  /admin/operations).

**Confirmation: nothing was pushed.** The fix push to PR #319 awaits
Matthew's tap.
