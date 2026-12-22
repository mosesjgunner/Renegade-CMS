# SOI-06 — Publishing parity, governance and agency workspace

Built 2026-12-21, stacked on the WhatsApp slice (branch
`soi-whatsapp-main`, commit `144849ba`) pending PR #374's merge;
delivery recomposes onto main. Pre-clear adopted as written by
Matthew on 2026-12-21
(`~/workspace/proactivity/soi06-preclear-2026-12-19/`). Charter:
SOI-00 §8 SOI-06; acceptance A20–A22.

## Audit first — what already existed and was NOT rebuilt

The CSI/ACQ scheduler was already whole on every one of these:
multi-account composer with per-network variants and per-format
adapter validation + preview (Social Command Center); draft →
review → approve → schedule → queue item → Payload-job dispatch;
content-hash approval (edit voids approval; decline records a
reason); idempotent schedule keys; per-item pause/resume
(RC3-16) with the executor skipping paused items; evergreen
recurrence spawn with anchored cadence and deterministic keys;
campaign labels (`social-drafts.campaign`); operator grants
(per-site authorization, global owner); the executor's dispatch
re-verification of approval hash, account and site binding, and
its revoke-to-handoff degradation (never a reroute); source
eligibility on the adapter enqueue path (published + public +
moderation-clear). None of it was touched except where a gap
below names the exact seam.

## Gaps found and filled

1. **Bulk CSV import (A20).** New `bulk-import` route +
   `publishing.ts` parser/services. Header-mapped CSV
   (`account, scheduled_for, timezone, text, link_url,
source_content_id`), RFC-4180 quoting, 500-row cap.
   Preview-first: per-row validation in plain language
   (account resolution, adapter validation, timezone validity,
   future-time check, source-content checks), collision
   warnings, duplicates named; bad rows never block good rows.
   Confirm re-validates server-side, requires owner/administrator
   (the confirm is the review act), and applies each row as
   draft → approved variant → queue item through the same
   shapes the composer uses. Variant keys are a deterministic
   function of file hash + row + account, so re-importing the
   same file reports `already-imported` and creates nothing.
   A row naming source content is refused unless the content is
   published **and public** — members-only material can never
   be scheduled publicly (the manual create-draft path gained
   the same guard; the adapter path already had it).

2. **Evergreen end conditions (A21, pre-clear §4).**
   `social-queue-items` gains `recurrenceStopAt` +
   `recurrenceMaxOccurrences`. The drafts route refuses a
   recurring schedule with neither end condition. The spawn
   decision is a pure function (`evergreenSpawnDecision`) and
   the executor's spawn now honors both ends; the end
   conditions and the approval binding ride every spawned
   occurrence. The Command Center schedule form gained the
   cadence inputs (interval, stop, max repeats).

3. **Collision warnings (A21).** Pure
   `detectScheduleCollisions` (same account, same minute). The
   schedule action returns warnings in its response and the UI
   surfaces them; calendar moves return them too. Warnings,
   never silent blocks or reroutes.

4. **Emergency pause / resume by scope (pre-clear §4).**
   `pauseSocialQueueScope` / `resumeSocialQueueScope` over
   site, account, campaign (via draft campaign), or evergreen
   series — one action holds every pending item in the scope;
   resume re-queues dispatch jobs. UI: site pause/resume in the
   publishing panel, per-item account/series pause/resume on
   calendar rows.

5. **Calendar (A21/A22, solo-first).** New `publishing` route
   `view=calendar`: the site's queue items grouped by local day
   in **each item's own timezone** (Intl DST-correct math shared
   with the SOI-05 SLA module — `inbox-sla.ts` primitives are
   reused, not duplicated). Phone-first day list in the new
   Social Publishing Panel with move controls; a move updates
   the item and queues a fresh dispatch job (the old job, if it
   fires, finds the item not-yet-due and skips — the executor's
   own guard).

6. **Approval binding: hash + target + visibility
   (pre-clear §5).** Variants gain server-only
   `approvedAccountId` / `approvedPlacement` snapshots, set by
   the approve action (and by bulk confirm), cleared when an
   edit voids approval, and carried by evergreen spawns.
   Scheduling and the executor both refuse a variant whose live
   target or placement no longer matches its approval
   ("re-approve before scheduling/dispatch"). The content hash
   itself is unchanged, so every pre-SOI-06 approval and test
   fixture keeps its meaning; variants approved before SOI-06
   carry no snapshot and keep the structural binding that
   already existed (queue/variant account equality at
   dispatch).

7. **Queue slots (charter).** `social-accounts.queueSlots`
   (json: `{ timeZone, slots: [{ weekday, time }] }`).
   `nextQueueSlot` resolves the next free slot DST-correctly in
   the account's timezone, skipping taken minutes. Route action
   `schedule-next-slot` schedules an approved draft's variants
   at their accounts' next slots; the panel exposes it for the
   selected draft.

8. **Account groups (charter).** New `social-account-groups`
   collection (label + hasMany accounts). Panel lists groups,
   creates them, and "Use" selects exactly the group's accounts
   in the composer. Groups store no credentials and grant
   nothing.

9. **Revision comments (charter, team furniture).** New
   `social-review-comments` collection (draft, optional
   variant, author, body). Panel renders the comment thread for
   the selected draft only in team mode.

10. **Agency portfolio (A22, pre-clear §6).** `view=portfolio`:
    for every site the operator holds a verified grant for —
    counts (accounts, upcoming this week, paused, drafts in
    review) and the next five items. Read-first, no cross-site
    content search, no shared tokens; actions still happen per
    site with per-site confirmation, exactly as before. Panel
    renders it only when the active site's team mode
    (`social-inbox-settings.teamFeaturesEnabled`, the SOI-05
    flag) is on.

## Deliberate non-changes

- **No tier gates.** Nothing in this pass reads or writes
  $8/$14 packaging; that stays SOI-12's call.
- **No second scheduler.** Bulk confirm and next-slot share
  `scheduleApprovedVariant`, which mirrors the drafts route's
  schedule semantics (same deterministic queue key formula, so
  the two paths converge on the same item). The drafts route's
  own block was left untouched rather than refactored under
  live traffic; unifying them is a cleanup candidate, not a
  behavior change.
- **Client approval links: held, as the pre-clear allows.**
  The existing security surface has no short-lived scoped
  external-approval primitive; links were not improvised.
  Review comments + the in-install approval chain are the
  shipped governance surface.
- **Per-site templates / brand kit:** not present as a distinct
  surface and not required by A20–A22; the composer + campaign
  labels + saved replies (SOI-05) cover the recorded need.
  Noted as a gap candidate for a later pass, not silently
  dropped.

## Schema and registration

- Migration `20261221_120000_soi06_publishing_parity`
  (221-chain): three additive column sets on baseline
  collections (`social_queue_items`, `social_network_variants`,
  `social_accounts` — all three already seed baseline-only
  columns via raw `insertRow` in the upgrade harness, so no
  sentinel change was needed and the upgrade run proves it),
  two new tables + the groups rels table, FKs/indexes, and
  `payload_locked_documents_rels` columns for both new
  collections.
- Both new collections are claimed by the social module in
  `module-registry.ts` and registered in
  `social/payload-domain.ts`; Lean is unchanged (86/1/30).
  Registration golden amended in the same commit: all-modules
  268 → 270 collections (hand-justified above and in the
  fixture description, per the ratchet rule).
- `src/payload-types.ts` regenerated (`generate:types`).

## Verification (this tree, this commit)

- Fresh migrations: PASS (221-chain, new migration 55ms).
- Upgrade migrations: PASS — "zero data loss" rehearsal from
  the frozen baseline through the new migration.
- Typecheck: PASS. Lint: PASS (repo-wide, 0 warnings).
  Format check: PASS (repo-wide).
- Unit: new `tests/unit/social-publishing.test.ts` 22/22
  (CSV, collisions, evergreen decisions, binding, DST slot
  math incl. the 2027-03-14 Chicago gap); module-registry
  golden test passes at 270. Full unit suite: 5,258/5,259 on
  the first full run — the one failure was
  `payload-domains.test.ts`'s own hardcoded registration list
  missing the two new slugs; the list was updated in this same
  commit and the file re-verified green solo (with the
  privileged-calls ratchet test), so the suite stands at
  5,259/5,259 with that correction.
- Integration: new
  `tests/integration/soi06-publishing-parity.integration.test.ts`
  9/9 on a migrations-built DB — bulk apply + idempotent
  re-import, scope pause/resume isolation, move + collision,
  binding refusal at schedule and at the executor (zero
  attempts recorded), evergreen fields persisted, next-slot
  timezone resolution, groups rels round-trip, comments
  stored. Social neighbor suites re-run green: 16 files,
  88/88 (SOI-02/03/04/05/13A, WhatsApp, RC3-16 journey,
  drafts variant binding, release distribution key, bounded
  reconcile, account tenant, CSI-01/02/03, ACQ-01D, CRE-06).
- Ratchets: `check:regression` PASS — privileged-call
  baseline gained hand-justified SOI-06 entries in this commit
  (publishing service 20, publishing route 25 + adminRoute,
  bulk-import route 4 + adminRoute, drafts route 35 → 36 for
  the collision read); import cycles, architecture boundaries
  and the RC4 ledger all PASS. Presentation-bundles ratchet
  SKIP (no local build tree — CI's gate, as designed).
- Production build + browser gate: NOT run locally (standing
  rule — CI is the build arbiter). Browser specs were grepped
  for every renamed/removed surface this pass touches: no UI
  text or routes were renamed or removed (all UI changes are
  additive testids), so no spec updates were required.

## Honest gaps

- No live provider proof (owner-gated, same as SOI-03/04/05):
  everything above is harness-proven against the real Payload
  schema and the local executor.
- Route-level guards that need an authenticated HTTP session
  (bulk source-content refusal, grant checks on the new views)
  are implemented in the routes and covered by code symmetry
  with the drafts route; the service-level proofs above cover
  the store behavior. The browser gate in CI exercises the
  panel's render paths.
- A bulk apply that dies between a row's draft create and its
  variant create can leave one empty draft behind; the sending
  records (variant + queue item) are exactly-once via the
  deterministic key, and a re-import converges them. Noted,
  not hidden.
