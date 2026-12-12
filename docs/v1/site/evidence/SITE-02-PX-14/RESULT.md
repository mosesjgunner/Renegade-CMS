# SITE-02 PX-14 — Result: acquisition and guided UX

**Base:** fresh GitHub main `75f67e1b` (merge of PR #296).
**Branch:** `v1-site-02-px14-guided-ux` — ONE local commit, parked.
**Commit:** ONE parked local commit (base + PX-14 layer) — see the
lane report for the SHA. No push, no PR.
**Status:** BUILT and proven at fixture/integration level. Production
build NOT RUN locally (rig OOM — CI arbitrates). Novice end-to-end
browser journey NOT RUN (chain-wide filed-forward gap — no harness
covers the guided path; fixtures prove the surfaces and derivations).

## What shipped

- **One catalog model** (`src/modules/guided/catalog.ts`): full
  starters (2 at HEAD) and guided recipe goals (8) in one grouped,
  use-case-browsable model. The guided-setup page's hardcoded starter
  list is deleted; full-starter entries are built server-side from
  the real definitions and served by the API, recipe entries from the
  recipe substrate. Preview and install consume the same entry —
  fixtures pin every entry against the substrate, so the catalog
  cannot drift into invented starters. Module dependencies are
  derived from starter data (campaign-commerce ⇒ commerce).
- **Setup checklist** (`checklist.ts` + `service.ts`): derived from
  observed facts gathered from the real collections (starter status,
  layouts, public forms, example state, visibility) — done only when
  observed, exactly one promoted "next" step, unobservable items
  labeled guidance, handoff item owner-only.
- **Module suggestions** (`suggestions.ts`): signal-driven over the
  real OPTIONAL_MODULES manifest (live form → analytics; publishing →
  newsletter + social scheduler; publication starter → community;
  campaign starter → CRM; no contact path → forms first), capped at
  four, linking to the Capability Center, with honest plan language —
  no prices, no checkout, no claimed enablement state.
- **Handoff kit** (`handoff.ts`): ownership summary, real admin
  destinations, the portable-export path, and a credentials note
  (passkeys/magic links only) — assembled for owner/administrator
  roles only; its input type cannot carry a secret.
- **Builder guided mode** (`guidance.ts`, BuilderShell,
  VisualEditor): a Guided/Advanced toggle persisted per browser. The
  task guide makes the six CX-01 novice tasks discoverable (replace
  hero, change global colors → the real Theme Center location, add a
  section, reorder blocks, fix mobile spacing, restore a deletion —
  the last opens the revision history). Guided mode withholds only
  the PX-06 Interactions field via `editorFieldPlan`; stored
  interactions survive because the adapter's absence path preserves
  them (fixture-proven through the PX-06 mechanism).
- **Revision history, browsable** (`history.ts` + new
  `GET /api/layouts/[id]/history`): summaries (revision, action,
  date, block count, Current/Published) — never block payloads —
  behind the same staff + per-record access gate as the rollback
  route; each row's "Restore as draft" feeds the existing
  revision-checked rollback review.
- **Studio finder + shortcuts + impact notes** (BuilderShell): one
  finder filters pages/templates/globals/patterns with shown/total
  counts (Ctrl/⌘+K focuses it); Ctrl/⌘+S saves the draft; a shortcuts
  dialog lists exactly the wired shortcuts; globals carry the
  "shown on every page" impact label per row.

## Proofs

- PX-14 unit fixtures: 19/19 PASS (`tests/unit/site02-px14-guided-ux.test.ts`)
  — catalog resolution + preview/install identity, checklist
  derivation (exactly-one-next, role filtering), suggestion honesty
  and cap, handoff secret-freedom, history summarizer payload-freedom
  (planted sentinel), finder counts, field plan + adapter
  preservation, facts gatherer over an in-memory Payload.
- Base SITE fixture suites on this tree: 14 files, 288/288 PASS
  (PX-01..PX-09, CX-03, page-builder, pre-03, uxi11, PX-14).
- Integration (dedicated `px14_release_acceptance`, 195/195
  migrations): 3/3 PASS — checklist derived from real records,
  history summarized from a real layout's stored revisionHistory,
  empty site proves no cross-site leakage.
- Full unit suite: 512 files / 4,406 tests PASS.
- Typecheck (4096 MB heap): zero errors (re-verified on the final,
  formatted tree).
- Lint: clean, `--max-warnings=0` (re-verified on the final tree).
- format:check (Prettier 3.6.2, final tree): PASS — all files.
- check:privileged-calls: PASS — baseline 627 → 628 keys (one added
  entry: `src/modules/guided/service.ts` overrideAccess ×2, the
  facts gatherer's two read-only site-scoped finds behind the
  guided-setup route's auth + operator gate; zero drops; main's
  pre-existing campaign-route ratchet-down candidate untouched).
- Production build: NOT RUN locally (rig OOM) — CI arbitrates.
- Browser journeys: NOT RUN — the novice end-to-end browser proof is
  the chain-wide filed-forward gap.

## Filed forward

- **PX-11 seam (dependency):** PX-14 builds against the existing
  starter/theme install seams at HEAD; PX-11's preflight/install
  deepening lands separately and composes without a second
  installer.
- **PX-13:** catalog breadth to the ruled 50–100 starters/templates
  (honest count at HEAD: 2 full starters, 8 guided goals).
- **CX-05 hosted legs:** trial/provisioning/billing remain BLOCKED
  (owner-held); PX-14 shows honest handoff states only.
- **Browser journey:** guided-path novice end-to-end proof when a
  harness covers it (PRE-03 harness exists; the PX-era builder
  journey is the filed-forward gap).
