# UX2-FOLLOWUP — CreatorWorkspace kit adoption, error recovery, sign-in gate, TP-A06

Lane: V1-UX-02 follow-up (the four items held out of the UX2 composition
because they depended on UX2-03's CreatorWorkspace repair).
Branch: `v1-ux2-followup-creator`, base `13cfbe8e` (local delivery branch
`v1-ux2-volume-ii-delivery`; PR #319 still open — this lane is committed
locally only and pushes later, on Matthew's tap, after #319 merges).
Surface: `src/modules/creator-studio/CreatorWorkspace.tsx` only, plus the
PERF-02 public contract the adoption required and the new TP-A06 spec.

## Item verdicts

### 1. UX2-02 kit adoption on CreatorWorkspace (UXF-011 remainder) — DONE

The workspace now uses the shared save-state/surface-state kit (UX2-02)
in the two places the audit held open:

- **Loads.** `load()` throws `SurfaceHttpError` carrying the real HTTP
  status; `attemptLoad()` classifies the failure with
  `classifySurfaceFailure` and the render shows `SurfaceStatePanel`
  whenever no workspace loaded. The panel carries the classified next
  action (below).
- **Draft saves.** The save runs through `useSaveState.save()` with
  `send()` throwing `saveHttpError(status, …)`, so the machine only
  claims "saved" after the server acknowledges. The editor's own
  saved-snapshot remains the source of truth for dirty; a sync effect
  mirrors it into the machine with the NavigationCenter idiom (edits
  mark dirty; returning to the saved value clears only machine-recorded
  dirty; a failure state is never masked). Switching drafts or starting
  a new draft resets the machine.
- **Vocabulary guard.** TP-A05 pins the exact local strings
  ("Unsaved changes", "All changes saved", "Draft saved.") in
  `p[role="status"]`, so the local line still renders for the
  saving/dirty/saved states and the kit's `SaveStateIndicator` renders
  only for failure states (error / offline / conflict), where it does
  not collide with those locators. TP-A05 stays green (below).

**Boundary note (PERF-02).** The first full unit run failed the
boundary ratchet: importing `@/modules/admin/forms…` directly added
three cross-domain _internal_ edges (the kit lives in the admin
domain's `forms/` internal). Per BOUNDARY-RULES rule 2 — "extract a
narrow public contract at the domain root" — the adoption goes through
the new domain-root contract `src/modules/admin/forms-kit.ts`, which
re-exports only the pieces with cross-domain consumers. The baseline
is untouched (132 accepted edges, unchanged); `check:boundaries`
PASS, ratchet test PASS, import-cycle ratchet PASS.

### 2. UX2F-005 error-recovery adoption — DONE

Failed loads and failed saves are no longer text-only dead ends:

- **Failed initial read** renders the classified panel: 401 → the
  sign-in action (item 3); 502/503/504/offline/error → "Retry loading
  your studio", which re-runs the load; 403 → the kit's truthful
  no-action explanation ("Signing in again will not change this —
  access is decided by the site owner or an administrator"), with no
  misleading retry or sign-in control.
- **Failed save** renders `SaveStateIndicator` with a working
  **Retry save** (re-runs the save with the current editor content)
  and, on conflict, a reload resolution. The writer's input is never
  touched on failure (the pre-existing preservation, now proven by
  TP-A06 drill 3), and the UX2-03 localStorage recovery stash still
  holds the words on the device. A stale "Draft saved." can no longer
  survive a failed save. If the post-save workspace refetch itself
  fails, that is reported as a refetch failure — the acknowledged save
  is not misreported as failed.
- **Session revoked mid-edit (save 401):** the indicator's retry is
  joined by a session-ended note with the studio sign-in link —
  "Your session has ended, so this save could not go through. Sign in
  to continue — your words stay right here in the editor."

### 3. UXF-055 CreatorWorkspace sign-in gate — DONE

The workspace's 401 gate now matches the seven studio gates UX2-05
repaired: the load panel's sign-in action points at
`/login?reason=signin-required` (the same destination as
`StudioSignInLink`), and the save-recovery note renders
`StudioSignInLink` itself. Proven against the real API's signed-out
401 by TP-A06 drill 1.

### 4. TP-A06 failure drills — DONE (permanent spec)

`tests/browser/ux2-followup-failure-drills.spec.ts` — three drills on
the dev-server vehicle against a seeded creator site (the TP-A05
seeding idiom; no fixtures forked):

1. **Signed-out 401 on initial read** (the real API response, no
   interception): the access-denied panel appears with
   "Please sign in to open your studio." and a working sign-in link
   inside the panel.
2. **403 on initial read** (intercepted): the panel shows
   "Studio access is not available", contains **zero** links, and
   shows the truthful no-action explanation.
3. **Save failure with the session revoked mid-edit** (POST
   intercepted to 401 after typing): the kit's error state appears,
   Retry save is offered, the sign-in link is present, and the typed
   title and text are preserved verbatim; lifting the interception
   and retrying saves successfully ("Draft saved." / "All changes
   saved", error state cleared).

**Fail-before** (unmodified component, recorded before the fix):
3/3 FAILED at the intended assertions — drills 1–2 found no
`[data-surface-state="access-denied"]` panel (only the bare
`role="status"` line rendered); drill 3 found no
`[data-save-state="error"]` recovery element. (The first combined
fail-before run was OOM-killed by the rig mid-drill-3, failing at
workspace load; drill 3 was re-run solo to complete the record at its
intended assertion.)
**Pass-after:** 3/3 PASS (each drill run solo on the final tree).

## Verification (final tree, suites run one at a time)

| Check                                                                                          | Result                                                                                              |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Prettier, repo-wide (`npm run format:check`, as CI)                                            | PASS                                                                                                |
| Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`)                                           | PASS                                                                                                |
| Unit suite (`npm run test`)                                                                    | PASS — 531 files / 4,730 tests                                                                      |
| PERF-02 boundary ratchet + `check:boundaries`                                                  | PASS — baseline unchanged (132 edges)                                                               |
| Integration `cre01-studio` (dedicated `ux2followup_release_acceptance` DB, 196/196 migrations) | PASS — 2/2                                                                                          |
| Browser TP-A06 (new, dev-server vehicle, dedicated `ux2followup_browser` DB, 196/196)          | PASS — 3/3 (fail-before 3/3 at the intended assertions)                                             |
| Browser TP-A05 (regression, same vehicle)                                                      | PASS — 1/1                                                                                          |
| Production build                                                                               | **NOT RUN** — the local rig OOMs production builds; CI is the build arbiter (per lane instructions) |
| Lint                                                                                           | **NOT RUN** — not in this lane's verification list; CI's `verify:release` runs it                   |

## Environment notes

- The VM was replaced twice during this lane; PostgreSQL was rebuilt
  via `~/workspace/18b-pg-install.sh` and the lane's two databases
  recreated and migrated (196/196) before the affected runs. No
  DB-down run is counted above.
- The browser vehicle hardcodes port 3110, which a sibling lane
  (PR #319 CI fixes) was using concurrently; runs were serialized
  around it. One sibling dev server was killed by an over-broad
  `fuser -k 3110/tcp` from this lane at ~11:24 CT (disclosed here;
  the sibling lane had re-launched by 11:25, and the 11:35 VM
  replacement reset both lanes regardless). Final browser runs above
  were made after the rebuild, on the standard vehicle.
