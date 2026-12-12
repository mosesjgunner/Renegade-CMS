# SITE-02 PX-14 — Design: acquisition and guided UX

**Packet:** V1-SITE-02 PX-14 (draft §8: deps 10, 11, 13). Built against
the EXISTING seams at HEAD per the owner brief: PX-11's install
machinery is a named dependency, not composed here; PX-13's catalog
breadth is not this packet's work.
**Base:** fresh GitHub main `75f67e1b` (merge of PR #296).
**Governing folds:** CX-01 → PX-14 (beginner/advanced disclosure,
page finder, hotkey map, visual revision-history list); CX-06 →
PX-14 (site-wide inventory search, global-edit impact preview);
CX-05 catalog/guided pieces → PX-13/PX-14 (provisioning/billing
BLOCKED — honest handoff states only); CX-00 Step 12 (module
discovery as a journey).

## What already existed (survey at HEAD)

- Guided setup page + context API: site resolution, visibility
  control, full-starter plan → confirm → install (with impact
  preview), draft-design install, example removal with edited-content
  protection. The page hardcoded its two full starters.
- Exactly two full `StarterDefinition`s and eight guided recipe
  goals; preview and draft install already shared one recipe id.
- BuilderShell studio tabs (pages/templates/globals/patterns),
  rollback by revision number; `revisionHistory` JSON on every layout
  already records `{revision, blocks, action, savedAt}` per save.
- VisualEditor offered the PX-06 Interactions field to everyone,
  always; the puck-adapter preserves a block's interactions when the
  pseudo-prop is absent from editor data (PX-06 fixture).
- `OPTIONAL_MODULES` manifest with title/summary per module;
  Capability Center at `/admin/capabilities` (Theme Center inside it);
  portable export UI at `/studio/portability`.

## Design decisions

1. **One catalog model** (`guided/catalog.ts`). Full-starter entries
   are built server-side from the real definitions (injected, so the
   client bundle never imports the definitions module) and served by
   the guided-setup API; recipe entries are built from the recipe
   substrate. The page renders both from the model — the hardcoded
   starter list is deleted. An entry's install id is the id its
   preview renders with; fixtures pin resolution against the real
   substrate so the model cannot drift into invented starters.
   Module dependencies are derived from a starter's own data
   (products/donation campaign ⇒ commerce), never from copy.

2. **Checklist = derivation, not storage** (`guided/checklist.ts`).
   Items read `done` only from observed facts (starter status,
   layouts, forms, examples, visibility — gathered by
   `guided/service.ts` from the real collections). Unobservable items
   are `guided`, never fake-checked. Exactly one actionable item is
   promoted to `next`. The handoff item is owner-only.

3. **Suggestions follow signals, sell nothing** (`guided/suggestions.ts`).
   Rules over site facts (live form → analytics; publishing →
   newsletter + social scheduler; publication starter → community;
   campaign starter → CRM), capped at four, over the real manifest.
   Copy states that the Capability Center owns enablement state and
   that module choice depends on plan — the funnel's honesty rule
   (fixed-menu taste vs. choosing on your own server) as information,
   with no prices, no checkout, no forced upgrade.

4. **Handoff kit is assembled, secret-free by construction**
   (`guided/handoff.ts`). Its input type has no field that could
   carry a credential; destinations are routes verified to exist;
   hosted-plan language stays conditional because the surface cannot
   see a billing plan (CX-05's hosted legs remain BLOCKED).

5. **Guided mode = field plan, not a second editor**
   (`guided/guidance.ts` + VisualEditor). `editorFieldPlan('guided')`
   withholds the Interactions field; content fields and Styles stay.
   Data safety rests on the adapter's absence-preserves semantics —
   re-pinned by a PX-14 fixture through the same mechanism PX-06
   proved. Mode persists in localStorage; default is `guided` for a
   first visit because PX-14's subject is the beginner path, and the
   toggle is in the shell's top bar, one click, always visible.

6. **History list = summaries over existing data** (`guided/history.ts`
   - new `GET /api/layouts/[id]/history`). The summarizer never emits
     block payloads (fixture plants a sentinel block id and asserts its
     absence). The route mirrors the rollback route's auth exactly
     (staff role + per-record operator access, read as the user).
     Restore reuses the existing revision-checked rollback flow — the
     list sets the target and opens the same review UI.

7. **Finder = pure filter** (`guided/finder.ts`) over the overview
   lists BuilderShell already loads, with shown/total counts rendered
   beside the input. Ctrl/⌘+K focuses it; Ctrl/⌘+S saves the draft;
   the shortcuts dialog lists exactly the wired shortcuts (shell
   handlers + the canvas editor's platform undo/redo/delete).

8. **Global-edit impact** is answered with the data the shell already
   has: globals are labeled "Shown on every page" per row and in the
   panel copy; templates already show usage counts. No new usage
   instrumentation was invented.

## Explicit non-goals / filed forward

- PX-11's preflight/install deepening (dependency, lands separately).
- PX-13's catalog breadth (50–100 starters/templates; 8 recipe goals
  and 2 full starters is the honest count at HEAD).
- Hosted trial/provisioning/billing (CX-05 BLOCKED, owner-held).
- The novice end-to-end BROWSER journey (chain-wide filed-forward
  gap; this packet's fixtures prove surfaces and derivations, not a
  browser run — labeled NOT RUN in the RESULT).
- Cross-page copy/paste and multi-select (CX-00: DEFER / BLOCKED on
  Puck 0.23 — untouched).
