# CSI-02 — Community Announcements into the Existing Scheduler

**Program:** CSI — Community Sovereignty & Universal Distribution (CSI-00)
**Deliverable:** CSI-00 charter §9 pass CSI-02; acceptance CSI-00 §10 A01, A04 (local half), A05, A06, A07 (joined path)
**Scope of this document:** The complete execution prompt for the CSI-02 pass, written to match
what was built. CSI-02 creates the community announcement object, the durable community→
distribution bridge, and the community producer that joins announcements to CSI-01's enqueue
service. Provider promotion and assisted-sharing presentation are CSI-03; additional source
adapters (public discussions, polls, digests) are CSI-04. Neither is in this pass.

## Baseline record

| Field           | Value                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                              |
| Base commit     | `0b907e84` — CSI-01 (branch `csi-01-enqueue-contract`) on `d793c70a` (refs/gh/main at lane start)                                                                         |
| Branch          | `csi-02-announcements` (local only; pushes/merges are the owner's)                                                                                                        |
| Founding docs   | CSI-00 charter (adopted by the owner 2026-12-14, "Start building"); CSI-00 baseline audit `00-BASELINE-AND-GAP-AUDIT.md` (§4.1, §8 join point, §9 reuse map, C-3/C-5/C-6) |
| Dependency gate | CSI-01 complete and committed locally (`0b907e84`): the source-adapter registry and `enqueueSocialDistribution()`. CSI-02 consumes both; it changes neither's contract.   |

## Prerequisites

- CSI-01's registry, eligibility evaluator and enqueue service are in place. The distribution
  core downstream of the draft (approval hash, queue, worker, receipts, manual handoff) is
  reused unchanged — this pass adds no scheduler, queue, or worker code.
- Owner rulings in force: standing enforcement stays OFF (audit C-3 — no join-to-post or
  standing-gated assumption anywhere in this pass); Renegade ID is out of scope; federation
  (CSI-10) remains gated on the owner's undecided charter call #5.

## Design decisions (the audit's open questions, answered)

### The announcement object — reused, not invented (audit §4.1, C-5)

The audit found no announcement entity in any form and named the moderator-pinned forum
thread as the nearest analogue. CSI-02's announcement **is** that thread, designated:

- An announcement is a `discussions` row of kind `'thread'` carrying the new `announcement`
  checkbox (migration `20261214_150000_csi02_announcement_flag`, one additive boolean,
  mirroring the RC1 discussion-pins migration). Publication pins it (`pinned: true`).
- Everything the distribution contract needs already lives on the discussion: author
  (`owner`), visibility, moderation state, status, retention fields, and the canonical
  public URL (`canonicalPath` → `/forums/{forumSlug}/{topicSlug}`, the public route the
  forum page resolves). The first post (lowest `displayOrder`) carries the body and the
  approved media attachments. No parallel announcement store, no duplicate content record.
- Written against code semantics (C-5): a Space is a member's per-site profile home, not a
  venue, and plays no part here. Group posts are a different substrate (raw-SQL groups) and
  are a follow-on adapter decision for CSI-04, not silently folded into this object.

### Approval lives on the social draft (audit C-6)

Native community content has no pre-publication hold, and this pass invents none: an
announcement is born published under the community module's existing policy/sanction
checks, and its distribution intent stops at a social draft with `requiresReview: true`.
Approval, scheduling and dispatch are the existing operator flow on the draft side. The
operator journey is: publish announcement (with the explicit _share externally_ choice) →
draft appears in the existing social queue/calendar → approve/schedule there (A01).

### The bridge (audit §8) — durable event + producer

- **Event.** Publication writes a durable `outbox_events` row,
  `community.announcement.published.v1`, with the unique idempotency key
  `community.announcement.published.v1:<discussionId>` — the pattern proven by
  `comment.created.v1` / `moderation.action.v1`. Thread creation before this pass emitted
  only the in-memory `community.reply_created` realtime hint and no durable row; the
  announcement path writes the durable row in the comment-composer discipline (if the
  event write fails, the designation is rolled back — an announcement without its event
  must not exist, because the event is the producer's only trigger record).
- **Producer.** `distributeCommunityAnnouncement()` (in
  `src/modules/community/announcements.ts`, the podcast-promotion pattern) refuses to run
  without the event, then calls CSI-01's `enqueueSocialDistribution()` with the
  `community-announcement` adapter registered in `src/modules/social/source-adapters.ts`.
  `drainCommunityAnnouncementOutbox()` replays a site's events through the producer;
  enqueue idempotency (CSI-01's deterministic intent keys) makes replay a no-op (A07).
  Publication accepts an explicit `distribute` option — the operator's share-externally
  choice; absent it, nothing is enqueued (charter §4: default external distribution OFF).

### The adapter (registry entry `community-announcement`)

- Resolves the discussion + first post; site from the discussion itself (the enqueue
  service checks the claimed site against it, TA-P1-1 as in CSI-01).
- **Designation is eligibility**: an unflagged thread resolves as not published. Community
  content is distributable only because an operator designated it — never by default, and
  never for attached discussions.
- Projection: title + first-post body excerpt (whitespace-collapsed, truncated) + canonical
  link; attachments are the first post's media. Nothing else leaves the site (A05).
- Revision is **pinned**: a digest of exactly the distributable content (title + body +
  canonical path). Editing the announcement is a new intent; unrelated record changes (a
  reply, a pin toggle) are not.
- Effective state folds in the first post: a removed or non-public first post makes the
  announcement ineligible even if the discussion row still reads clear/public; archived
  status and tombstone/manual-burn retention also refuse.

### Withdrawal — how post-enqueue changes are honored (A06)

The executor's execution-time recheck binds delivery to the queue item and draft state
(cancelled queue items are skipped at entry; a cancelled draft fails the authorization
check before any provider call). CSI-02 keeps that recheck truthful: when an announcement
stops being eligible, `withdrawCommunityAnnouncementDistribution()` cancels its unsent
distribution — scheduled/paused/failed queue items, draft/review/approved/scheduled
variants, and the draft itself (stamped `provenance.distributionWithdrawn`). It is wired
from both places announcement state can change:

- the Discussions `afterChange` hook (Payload-mediated updates: visibility narrowing,
  moderation holds set through the service/admin paths, archiving), and
- `applyModerationAction` (moderation writes by raw SQL and never passes through the
  hook): a remove/quarantine of the discussion, or of its first post, withdraws.

Boundaries, stated honestly: already-published variants are receipts and are never
rewritten; a manual-handoff item is left for the operator (only they know whether the
hand-post happened — it can be completed or left, never silently retracted); an item
already leased `publishing` is in flight and cannot be recalled — withdrawal lands before
dispatch or not at all, which is why eligibility is also rechecked at enqueue and why
approval remains a human gate on the draft side.

## What the pass builds

1. `discussions.announcement` flag + migration + regenerated types
   (`src/collections/Community.ts`, `src/migrations/20261214_150000_csi02_announcement_flag.ts`).
2. The `community-announcement` source adapter, registered beside the article adapter
   (`src/modules/social/source-adapters.ts`).
3. The announcement service + producer + drain
   (`src/modules/community/announcements.ts`): `publishCommunityAnnouncement()`,
   `distributeCommunityAnnouncement()`, `drainCommunityAnnouncementOutbox()`. The
   withdrawal lives in its own module (`src/modules/community/announcement-withdrawal.ts`)
   on purpose: the moderation path triggers it after raw-SQL writes, and it must not pull
   the publisher's dependency graph into that path (the import-cycle ratchet forbids the
   loop); the shared source-type constant sits in the leaf module
   `announcement-source.ts` for the same reason.
4. Withdrawal wiring: Discussions `afterChange` hook (`src/collections/Community.ts`) and
   the post-commit check in `applyModerationAction`
   (`src/modules/community/moderation-actions.ts`). Both are best-effort by design — a
   withdrawal failure never fails the content update or the moderation action.
5. Privileged-call baseline: hand-justified entries (new files
   `announcements.ts` ×2 and `announcement-withdrawal.ts` ×7,
   `moderation-actions.ts` ×1, `source-adapters.ts` count 1→3) in
   `docs/rc4/privileged-call-baseline.json` — added by hand, never by wholesale
   regeneration.

## Non-goals

- No new scheduler, queue, worker, or approval surface; no change to CSI-01's contracts.
- No pre-publication hold or approval queue for native community content (C-6).
- No standing-enforcement change; standing remains advisory (C-3).
- No provider promotion, OAuth, reconciliation, or assisted-sharing presentation (CSI-03).
  Slice destinations are the ones that already work: Bluesky (fixture-proven) and manual
  handoff (X in the acceptance journey).
- No group-post, poll, digest or event source adapters (CSI-04); no announcement-creation
  notifications (the audit's missing item 5 — a CSI-02 companion, not this slice); no
  Renegade ID or federation work.
- The known adjacent gap is deliberately untouched: the `social_accounts` DB enum at this
  base lacks mastodon/pinterest/telegram/discord, so those accounts cannot persist on a
  migration-built database. That promotion belongs to CSI-03; acceptance uses Bluesky + X.

## Security and migration implications

- Eligibility is evaluated twice from canonical state: at enqueue (adapter + CSI-01's
  evaluator — published, exactly public, moderation-clear, stable link, non-empty
  projection) and by withdrawal + the executor's recheck after any later change. Private /
  member-only content, unauthorized member content, removed content and cross-site
  references are refused with zero rows and no snippet or media leakage (A05): the
  projection is built only from the announcement's own public fields, and the adapter
  never reads replies, member lists, votes, or moderation records.
- Tenant binding is inherited from CSI-01 (source site equality + per-account site check).
- The migration is additive and reversible (one boolean column, default false); rollback
  is dropping the column. No data migration, no backfill: every existing thread is
  `announcement = false`, i.e. not distributable, which is the safe default.

## Acceptance tests

- Unit (`tests/unit/csi02-announcement-source.test.ts`, in-memory store): adapter
  registration and capabilities; resolution/projection shape; pinned-revision stability
  vs. edit; the eligibility matrix (undesignated, members-only, held, archived,
  removed/non-public first post, tombstoned); enqueue through CSI-01 with announcement
  provenance and duplicate-enqueue no-op; ineligible enqueue refused with zero rows;
  withdrawal cancelling unsent variants/queue/draft, sparing published receipts and
  manual-handoff items, idempotent on replay, and ignoring other sources' drafts.
  (CSI-01's registry test was updated for the grown registry.)
- Integration (`tests/integration/csi02-announcement-distribution.integration.test.ts`,
  real Payload/PostgreSQL on a disposable `*_release_acceptance` database, AT-protocol
  fixture on 127.0.0.1:13162): A01 (publish with distribute → exactly one draft in the
  queue surface, born draft/requiresReview, one variant per account; approve + schedule
  through the drafts-route write shape; Bluesky delivered once with an external-posts
  receipt; X parked as manual handoff carrying the approved copy, no fabricated receipt);
  A04 local half (canonical route resolves for an anonymous visitor: page lookup shape,
  policy read allowed, posts page returns the announcement body); A07 (producer replay +
  drain create nothing; delivered-item replay sends nothing twice); A05 (members-only,
  removed-first-post, moderation-held refusals with zero drafts; cross-site mismatch;
  ordinary thread has no event and cannot be produced); A06 twice (visibility narrowing
  via Payload update, and moderation removal via `applyModerationAction`'s raw-SQL path —
  both withdraw the scheduled intent and the executor delivers nothing).
- Gates: format, lint, typecheck, full unit suite, the integration file, the
  privileged-call ratchet, import-cycle and boundary checks green on the final tree.
  Production build is CI's job and is not run locally.

## Stop conditions

- Stop and report if CSI-01's enqueue contract or the drafts-route persistence shape has
  changed since CSI-01 landed (the parity assertions are the tripwire), if a third
  announcement-like object is found in the code the audit missed, or if honoring A06 ever
  appears to require changing the social executor — the withdrawal design exists precisely
  so it does not.
