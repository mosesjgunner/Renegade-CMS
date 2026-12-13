# UX2-03 — Unsaved-work protection for the Studio editor: RESULT

**Lane:** V1-UX-02 / UX2-03 (pattern half) + UX2-05 (surface half),
combined in one delivery per the owner's ruling of Dec 12, 2026:
UX2F-004 is fixed inside UX Volume II.
**Finding repaired:** UX2F-004 (P0) — silent unsaved-work loss in
`src/modules/creator-studio/CreatorWorkspace.tsx`, verified by the
UX2-00 audit (RESULT §0, test plan TP-A05).
**Base:** fresh GitHub main `666103a4` (merge of PR #312), fetched at
lane start; branch `v1-ux2-03-p0-fix`. One local commit; no push —
the push is the owner's tap.
**Verdict: PASS** — the P0 is repaired and proven fail-before /
pass-after by the TP-A05 browser regression, which stays in the repo
as a permanent spec. All locally runnable checks are green; the
production build is NOT RUN locally (see §4).

---

## 1. What was built (all inside CreatorWorkspace.tsx)

No second engine was invented: the repair reuses the module's and the
codebase's established patterns throughout.

- **Dirty tracking (pattern half).** The editor now keeps a snapshot
  of the last loaded-or-saved `{draftId, title, text}`. Anything that
  differs from the snapshot is unsaved work. This mirrors
  MediaEditWorkspace's snapshot comparison (`recipe !== project.recipe`)
  in the same module.
- **Visible save state.** The editor form shows the module's existing
  vocabulary — `Saving…` while a save is in flight, `Unsaved changes`
  while dirty, `All changes saved` when clean — the same words
  MediaEditWorkspace presents (`:813`, `:485`).
- **Guarded destructive actions.** "New draft" and opening another
  draft now pass through `confirmContextSwitch()` from the shared
  `useUnsavedWorkGuard` hook (`src/hooks/useUnsavedWorkGuard.ts`,
  the UXI-07 pattern already used by guided setup and the setup
  form): while dirty, the switch asks first, and only an explicit
  confirmation proceeds. Dismissing the confirmation leaves the
  editor exactly as it was.
- **beforeunload while dirty.** The same hook arms the browser's
  beforeunload prompt whenever the editor is dirty — the guard the
  sibling workspaces (MediaEditWorkspace `:523`, RecorderWorkspace
  `:157`) already had and CreatorWorkspace lacked.
- **Local recovery (surface half).** While dirty, title/text are
  mirrored to `localStorage` under
  `renegade-studio-recovery:<spaceId>:<draftId|'new'>`. When the
  writer arrives at a draft (page load, "New draft", opening a
  draft) whose saved state does not already contain those words,
  the editor offers them back with **Restore unsaved work** /
  **Discard recovered work** controls. The stash is cleared
  explicitly — on a successful save, on discard, or when it turns
  out to match the saved state — never implicitly, so arriving at a
  draft cannot delete its own recovery before it is offered.
- **No regressions by construction.** Saved-draft behavior is
  unchanged (same API, same payloads); a failed save still preserves
  the input and now also leaves the editor dirty with its stash
  intact. The `?draft=` auto-open is ref-guarded so callback
  identity changes can never re-open a draft mid-edit.

## 2. TP-A05 — fail-before / pass-after (the acceptance test)

Spec: `tests/browser/ux2-03-unsaved-work.spec.ts` — the REAL
CreatorWorkspace on a seeded creator site (site + member + profile +
creator role + space seeded through Payload; the saved draft created
through the real `saveCreatorDraft` service; sign-in through the real
magic-link flow; origin bound with the existing
`bindPresentationSite` fixture — no fixtures forked).

Vehicle (honesty note, CE-04 pattern): dev server
(`E2E_WEB_SERVER_COMMAND='npx next dev --webpack -p 3110 -H localhost'`)
against the dedicated `ux203_browser` database (196/196 migrations),
because the production build is not run on this rig (§4). The
`--webpack` flag replaces the default Turbopack dev server, which in
this tree fails to resolve `@vercel/turbopack-next` font internals
and cannot compile the frontend layout; nothing the spec asserts is
a bundler property. First-hit route compilation on the cold dev
server is why three assertions carry widened timeouts, and why the
spec warms the magic-link completion route with a bogus token before
issuing the real one (a cold compile can outlast the verify fetch;
the link itself is single-use with a 15-minute TTL).

**Fail-before (unmodified component, fix stashed):**

1. The acceptance spec reached the editor, typed the unsaved title
   and text, and failed at the first protection assertion —
   `locator('p[role="status"]').filter({ hasText: 'Unsaved changes' })`
   not found (spec line 154): the unmodified editor has no save
   state at all.
2. A throwaway probe spec (run only for this evidence, not shipped)
   recorded the loss itself on the unmodified code: after typing
   `Words that must not vanish.` and clicking **New draft**, the
   editor text read back as `""` — destroyed by one click, no
   dialog, no recovery.
3. The same probe's failure snapshot after opening **Existing
   Draft B** shows the editor holding only B's saved body
   (`Body of draft B.`); the second batch of unsaved words typed
   before the click appears nowhere — the openDraft loss path.

**Pass-after (repaired component): 1 passed (59.1s).** The single
spec walks the whole contract: dirty indicator appears; dismissing
the New-draft confirmation keeps the words; accepting it clears the
editor and the set-aside words are offered back and restored;
saving shows `All changes saved` and leaves zero
`renegade-studio-recovery:` keys in localStorage; opening another
draft is guarded identically (dismiss keeps, accept switches, the
draft's own stash is offered on return and restores the unsaved
additions); a reload while dirty fires a real `beforeunload`
dialog, and after the reload the stash is still offered for the
draft and restores the unsaved text.

## 3. Checks run on the final tree

| Check                                                                                                                                              | Result                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| TP-A05 browser regression (`tests/browser/ux2-03-unsaved-work.spec.ts`)                                                                            | **1 passed** (fail-before recorded in §2)                                                                             |
| Integration — `tests/integration/cre01-studio.integration.test.ts` (save round-trip), dedicated `ux203_release_acceptance` DB (196/196 migrations) | **1 file passed, 2 tests passed**                                                                                     |
| Unit — canonical `npm run test` (`vitest run tests/unit`)                                                                                          | **524 files passed, 4,676 tests passed**                                                                              |
| Typecheck — `npm run typecheck` with `NODE_OPTIONS=--max-old-space-size=4096`                                                                      | **Clean, exit 0**                                                                                                     |
| Format — repo-wide `npm run format:check` (`prettier --check .`, exactly as CI)                                                                    | **Clean** on the final tree (one warning on the new spec was fixed with `prettier --write` and the full check re-run) |
| ESLint — scoped to the two shipped files (extra, beyond the lane's list)                                                                           | **Clean, exit 0**                                                                                                     |

Dev-server side effects on generated files (`importMap.js`,
`next-env.d.ts`) were reverted; the delivery diff is exactly the
two files in §5.

## 4. NOT RUN, with reasons

- **Production build — NOT RUN locally.** This rig OOMs production
  builds (standing rig practice; next-build RSS ~4.4 GB against the
  shared VM). CI is the arbiter, as with the SITE lanes.
- **Full browser gate / other browser specs — NOT RUN.** The lane's
  acceptance is TP-A05 plus the cre01 integration suite; the full
  `test:browser:gate` runs against the production standalone build
  and belongs to the frozen-candidate gate, not this lane.
- **UX2F-004 row update in the UX2-00 delta ledger — PENDING.**
  `docs/v1/ux2/evidence/UX2-00/delta-ledger.csv` does not exist on
  this base (the UX2-00 audit lives on the unmerged
  `v1-ux2-00-audit` branch). When that branch lands, the UX2F-004
  row should flip to CLOSED with this RESULT as its receipt; the
  file was not imported here.

## 5. Files in this delivery

- `src/modules/creator-studio/CreatorWorkspace.tsx` — the repair
  (snapshot dirty tracking, save-state line, confirm guards via
  `useUnsavedWorkGuard`, beforeunload, local recovery stash +
  restore/discard offer).
- `tests/browser/ux2-03-unsaved-work.spec.ts` — the permanent
  TP-A05 regression spec.
- `docs/v1/ux2/evidence/UX2-03/RESULT.md` — this file.
