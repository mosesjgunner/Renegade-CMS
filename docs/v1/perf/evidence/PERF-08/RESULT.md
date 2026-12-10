# PERF-08 — React rendering and responsiveness — RESULT

Lane: PERF-08 of the adopted V1-PERF-01 plan ("React rendering
and responsiveness"). Base: fresh GitHub main `bb9ccab` (includes
PERF-06 via #240 and PERF-07 via #250). One local commit on
`v1-perf-08-react-responsiveness`, parked unpushed.

Pre-flight: PERF-05's `publicSiteForHostInRequest`
(`site-scope.ts`), PERF-06's `loadPublicPublication` cache
wrapper, and PERF-07's extended bundle gate
(`scripts/verify-presentation-bundles.mjs` +
`scripts/presentation-bundle-budgets.json`) all confirmed intact
in the base. No anomalies.

Scope check against the plan: PERF-07's filed-forward
budget-population + CI gate wiring is **not** assigned to PERF-08
by the plan and was not touched; PERF-06's data-layer residuals
(depth-2 presentation bundle, serial candidate-probe chain) are
not PERF-08 scope and were not touched. Budgets remain
PROVISIONAL (owner has not ratified) — this lane measures and
reports; it claims no budget PASS.

## Audit

Two parallel read-only audits covered the plan's Pattern 1–8
checklist across the admin command centers (Worker A) and the
creator/community surfaces (Worker B), plus coordinator checks.
Headline verdicts:

- **Zero confirmed editor/admin-only library leakage onto public
  routes** was PERF-07's finding; PERF-08's surface is runtime
  render cost, and the audits found it concentrated in the admin
  command centers and two creator surfaces: unmemoized render-body
  computation on every keystroke, unbounded list rendering, fetch
  fan-out with out-of-order races, and one guaranteed double-fetch.
- Clean (verified, no action): no polling in any audited admin
  file; no `createContext` anywhere in `src/` (no provider
  fan-out); every `createObjectURL` has a matching revoke;
  MediaPicker's search was already the exemplary pattern
  (server-side, 180 ms debounce, AbortController) and
  EmailComposer already had a sequence-ref guard — PERF-08 reused
  those idioms rather than inventing new ones.

## What changed

New shared helpers (all unit-tested, semantics-preserving):

- `src/modules/calendar/day-keys.ts` — per-time-zone cached
  `Intl.DateTimeFormat`s and a one-pass day-bucket builder.
- `src/modules/admin/request-sequencer.ts` — framework-free
  latest-wins request tokens.
- `src/modules/admin/draft-autosave-signature.ts` — shallow
  identity change signature for the Payload form (replaces
  whole-document `JSON.stringify` per render).
- `src/modules/media/asset-filter.ts` — pre-lowercased search
  index for the media library filter, per-field substring
  semantics exactly preserved.
- `src/modules/admin/social-queue-lookups.ts` — indexed queue-row
  lookups preserving `Array.find` first-match semantics exactly.
- `src/hooks/useProgressiveReveal.ts` — bounded initial DOM with
  in-place "Show more" reveal.

Component fixes:

- **CalendarCenter** (A-F3): grid cells read a memoized day-bucket
  map. Per render: 8,400 `Intl` constructions → 0 (cached), ~0.9 s
  → ~0.6 ms at 200 entries.
- **MediaCommandCenter** (A-F2, A-F4): filter memoized over a
  pre-lowercased index; table progressively revealed (100 rows);
  tab switches no longer refetch the library (the effect depended
  on `tab`, which the fetch never used).
- **MediaPicker**: result list progressively revealed (60 rows);
  at the 5,000-item endpoint cap the initial render drops from
  ~100 ms / 593 KB of DOM to ~1 ms / 7 KB.
- **DraftAutosave**: identity signature replaces render-body
  `JSON.stringify` of the entire form on every keystroke —
  5.7 ms → 0.02 ms per render on a 1.26 MB document.
- **AudienceCommandCenter** (A-F1): CRM search debounced 250 ms
  with AbortController + latest-wins sequencing; the
  fetch-per-keystroke out-of-order race is closed.
- **TelemetryCommandCenter** (A-F5, A-F9): loader parameterized —
  first load now fetches exactly once (was a guaranteed double);
  sequencer + abort guard; the always-rendered definitions
  section no longer `JSON.stringify`s whole payload objects per
  render.
- **SocialCommandCenter** (A-F7): per-row O(n) `find` scans
  replaced by the indexed lookups (0.34 ms → 0.04 ms per render).
- **ReleaseCenter** (A-F8, A-F10): search filter memoized; the
  release-detail fetch is sequence-guarded against stale
  overwrites.
- **EditorialWorkflowCenter** (A-F6, partial): summary counts
  memoized on the loaded data. The unbounded queue lists
  themselves are filed forward (below) — bounding them is a
  server-route design change, out of this lane.
- **MediaEditWorkspace** (B-F8, folded in from Worker B):
  `recipeSchema.safeParse` now runs once per recipe change and is
  shared by the render body and the autosave gate (was ≥ 2 full
  parses per keystroke); source lookups replaced by an id map;
  timeline derivations memoized.

All fixes are semantics-preserving: unit characterization tests
pin equivalence against the pre-PERF-08 algorithms copied verbatim
(calendar day keys/buckets across five zones incl. DST edges,
asset filter across 11 filter combinations, queue lookups incl.
duplicate/cross-key first-match cases, autosave change detection,
reveal windowing and order).

## Filed forward

From Worker B's audit (verified, not fixed in this lane — each is
its own change with its own proof burden):

- B-F1/F2 RecorderWorkspace: mic-meter and journal state lift
  whole-workspace re-renders at 100 ms / per-chunk cadence.
- B-F3 MediaEditWorkspace: ClipPreview `onTimeUpdate` lifts
  playhead state into the workspace on every video `timeupdate`.
- B-F4/F17 MediaEditWorkspace export poll: 3 s state replacement
  with no change check, visibility pause, or in-flight guard.
- B-F5 RoomView: three independent 4 s polls replacing state
  unconditionally; B-F10 GuestLobbyPanel 5 s poll, same shape.
- B-F6 CaptureDevicePanel: 1 s interval re-render, guaranteed,
  forever.
- B-F7 StudioWorkspace: unguarded PATCH per mixer-fader change
  event with whole-desk re-render per response.
- B-F9 ForumThreadView/CommentSection: per-post child components
  fetch on mount (2 extra GETs per post).
- B-F11 discussion tree build + per-row lookups/formatting in the
  render body of ForumThreadView/CommentSection/RoomView — the
  same memoization pattern as this lane's fixes; a natural
  PERF-09 candidate.
- B-F12 PortfolioWorkspace: zero memoization; per-keystroke
  O(blocks × library) scans.
- B-F13 HostStage canvas program: 24 fps draw loop ignores
  visibility.
- B-F14 CommentSection: unconditional refetch on mount despite
  server-supplied initial comments.
- B-F15 CartView: per-keystroke `Intl.DisplayNames` re-derivation
  over ~250-entry country selects. B-F16 StudioWorkspace session
  log: unbounded reversed copy per render.
- EditorialWorkflowCenter's server-unlimited queue lists
  (`limit: 0, pagination: false`): bounding them needs a
  server-route pagination design, not a render fix.

From Worker A, not fixed: A-F10's EditorialWorkflowCenter
audit-trail fetch guard (the ReleaseCenter instance is fixed;
the editorial one rides on the same sequencer helper and is a
small follow-up), and the A-F8 observation that the audited
centers use no `React.memo` anywhere — memoizing row components
only pays once the per-render computations above are bounded,
which this lane did first.

## Gauntlet

- format:check (repo-wide, pinned Prettier 3.6.2): PASS
- lint (`eslint . --max-warnings=0`): PASS (one rules-of-hooks
  error in the first run — the EditorialWorkflowCenter counts
  memo initially sat below a loading early return — fixed by
  hoisting the memo above it; re-run clean)
- typecheck: PASS
- unit suite: PASS — 460 files, 3,796 tests (includes this lane's
  26 new characterization tests). Two earlier attempts are
  discarded, not counted: one used the wrong command (all
  projects incl. env-less integration), and one multi-worker run
  was starved/abandoned under cross-lane box contention (load
  ~24 on 1.5 CPUs, a second suite running concurrently); the
  passing run is a clean single-worker run.
- targeted integration: NOT RUN — the lane touches no API route,
  server action, or data contract; the touched surfaces are
  client components whose behavior is pinned by the unit
  characterization tests above. No integration fixture exercises
  these components' render paths.
- ratchets (privileged-call, boundaries, import-cycles): PASS,
  all three exit 0 (the lane adds no privileged calls and no
  cross-domain imports; the new helpers live inside the admin,
  calendar, media and hooks surfaces that already import them)
- production build: NOT RUN — local builds on this rig are
  OOM-killed at "Creating an optimized production build" (the
  standing PERF-07 result); CI is the build arbiter, as in
  PERF-07. No build-derived measurement is claimed anywhere in
  this lane's evidence: every number comes from the component
  bench in BENCH.md.
- browser gate: NOT RUN locally (requires the production build);
  CI arbitrates. The browser specs that touch these surfaces
  (med-01 media picker, the PUB-06 journey) rely on testids and
  counts this lane preserved: the picker's `media-card-*` testids
  are unchanged and med-01 does not count cards; the
  command-center testids (`media-results-status`,
  `audience-contacts-table`, queue rows) are preserved, and the
  new "Showing X of Y" status lines are additive.
