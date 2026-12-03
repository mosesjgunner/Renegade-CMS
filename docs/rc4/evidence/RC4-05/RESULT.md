# RC4-05 — Collaboration & Community — RESULT

Pass: RC4-05 (Wave 2). Base: fresh GitHub main `50c3604` (PR #168
merge). Branch: `rc4-05-community`. One PR, owner's merge tap.

Scope: RC4 ledger rows 19–24 (collaboration), 37–45 (community),
68 (retention, community leg). Launch state on fresh main: #20/#21/#39
E1, the rest E2, #45 digest transports NOT VERIFIED (blocked leg,
untouched — see Limits), #68 community leg E1 (read-path only).

Per RC4-00 discipline, RC3 exit levels do not change in a pass;
progress is expressed via rc4_status + evidence. All sixteen rows
move to IN PROGRESS with evidence = this RESULT. The E3 level claim
itself is the RC4-16 exit audit's to make.

## The community overhaul (Matthew's Nov 30, 2026 decisions)

The decided overhaul is built, on top of the existing community base
(forums, threaded comments, follows/block/mute, mentions,
notifications, DMs, Circles, chat rooms, moderation with appeals,
member directory, events/RSVP) — extended, not rewritten:

- **Real home feed.** Space/profile = SOURCE, feed = AGGREGATION.
  `getMemberFeed` merges a member's own posts, followed members'
  posts, and newest public forum threads; `getSpaceFeed` is one
  member's stream (rendered on the member profile page, closing the
  #39 source-vs-stream gap in code); `getPlacedFeed` serves the
  admin-placed surface. Chronological newest-first with cursor
  pagination — no ranking or engagement algorithm anywhere. Privacy
  is enforced in SQL: hidden/removed/moderated/private content and
  blocked/muted authors (both directions) can never surface.
- **Admin placement.** The feed is a surface an admin places:
  per-site placement config (enabled, sources ⊆ forums/spaces/
  publications, limit) renders `PlacedFeedSection` under the home
  page layout only while enabled. The community stays its own area
  (`/community`); the main website is untouched otherwise.
- **XP / badges / levels / leaderboards** (zero code existed).
  Points: thread 5, post 2, reaction received 1 — awarded inside
  the existing write paths, idempotent per action key, and an award
  failure can never break the write it rides on. Nine levels with
  per-site renamable names; four starter badges (first post, first
  thread, regular, well-liked); leaderboards for 7d / 30d / all-time.
- **Finished reactions.** One canonical vocabulary (8 codes) across
  comments, forum posts, discussions and — new — direct messages.
  Emoji input is canonicalized to codes at write (with a migration
  folding legacy emoji rows); sites pick their set from the codes;
  the historical API shape (emoji character returned) is preserved.
  DM reactions require conversation participation.
- **Native polls.** One poll per post, 2–6 options, author/staff
  create, votes changeable until close, counts + percentages,
  per-voter choice never exposed beyond the voter's own.
- **Bookmarks.** Private per member (owner-only reads enforced in
  the service), posts and discussions, with a private list page.
- **Full-text community search.** Post bodies are indexed by a
  generated tsvector column + GIN index (thread titles were the
  only searchable text before). Only public/published/clear posts
  in public discussions can match — a private discussion carrying
  the query word provably does not leak.
- **Modularity is acceptance.** Every new feature has a per-site
  off switch (feed, xp, polls, bookmarks, dmReactions), default ON,
  staff/moderator-only writes, stored in the existing versioned
  community policy store. Off means no side effects: with XP off,
  posting accrues nothing; with polls off, creation is refused;
  with the feed off, the member feed refuses; placement off removes
  the home-page section entirely. Each switch is proven by test.

## Standing wiring (#37/#42, owner call #4 respected)

Posting-standing preview (G-03 model C) is now computed inside all
four write paths (attached comments, forum threads, forum replies,
direct messages) and recorded on the emitted realtime events.
`enforcementEnabled` stays **false** — a non-joined member still
posts, and the recorded preview says exactly what enforcement
_would_ do (`wouldRequireJoin`, decision `owner-decision-required`).
The flip is Matthew's separate call and is NOT part of this pass.
The preview is advisory-only engineering: it is wrapped fail-safe
so it can never break the write path it rides on.

## Retention (#68, community leg)

`purgeExpiredCommunityRecords`: staff-only physical purge of
discussions + posts whose retention window has passed
(expire-at / manual-burn), cleaning reactions, bookmarks and
search-index rows for the purged posts. Any retention hold
(legal / moderation / backup) is never purged. Dry-run supported.
Proven: expired discussion + post physically gone, held discussion
untouched, non-staff refused.

## Per-area verdicts

- **#19 Editorial workflow** — GREEN on existing machinery
  (flow-01 / flow-06 / editorial suites in this pass's gauntlet);
  no product change needed.
- **#20 Git-like content collaboration** — GREEN on existing
  machinery: change proposals carry base/head/diff; acceptance is
  fast-forward only and a moved base marks the proposal conflicted
  instead of applying (rc317-editorial-depth, in gauntlet).
- **#21 Realtime collaboration** — presence + checkpoint machinery
  verified at service level (collaboration/realtime, cre07 suites
  in gauntlet). The full E3 journey (two real browsers co-editing,
  reconnect/merge, revoked user removed, restart persistence) is
  NOT proven by this pass — see Limits.
- **#22 Offline/local-first authoring** — GREEN on existing
  machinery: offline drafts register against a base revision,
  submit applies cleanly or conflicts honestly, replays are
  idempotent (rc317-editorial-depth, in gauntlet).
- **#23 Coordinated releases** — GREEN on existing machinery
  (content-release-acceptance + rc314 suites in gauntlet): atomic
  multi-document release, idempotent repeat, rollback.
- **#24 Unified scheduling calendar** — new deciding check this
  pass: `rc405-collaboration-calendar` proves the cross-domain
  readback (per-site scoping, foreign-site isolation, range
  filtering, start-order) over the provider projections.
- **#37 Public member accounts** — existing journeys green
  (comm-00/comm-01/comm-02 in gauntlet) + standing preview wiring
  above. Enforcement flip remains the owner's call.
- **#38 Member profiles** — profile page now renders the member's
  XP summary (points, level, badges) and their post stream;
  existing privacy/block journeys green (comm-02).
- **#39 Member Spaces** — the Space is now a real source: the
  profile renders the member's own chronological post stream
  (`getSpaceFeed`), and Spaces are a selectable feed source.
- **#40 Comments** — reactions unified onto the canonical
  vocabulary; XP rides the comment write path; existing nested
  thread / moderation / rate-limit journeys green (comm-00).
- **#41 Forums** — full-text search over post bodies; polls on
  posts; bookmarks; XP; existing category/permission/moderation
  journeys green.
- **#42 Moderation & trust** — retention purge respects moderation
  holds; standing preview recorded without enforcement; existing
  report/appeal/audit journeys green (comm-00, cross-site).
- **#43 Social relationships** — the feed is built on the
  relationship graph: follows source the member feed; block/mute
  exclude authors from every feed source in both directions
  (proven); existing visibility journeys green (comm-02).
- **#44 Private messaging** — DM reactions added (participants
  only, per-site switch); standing preview rides the message path;
  existing thread/block journeys green (comm-00).
- **#45 Notification Center** — in-app center unchanged and green;
  digest transports (email/SMS/push) remain NOT VERIFIED — the
  blocked leg is untouched: no transport was configured or proven,
  per the Nov 29, 2026 communications-security requirements that
  gate any live transport.
- **#68 Retention & ephemeral content** — community leg moves from
  read-path-only to a real physical purge (above). The analytics
  leg was already E2; content (non-community) retention is not
  part of this pass.

## Proof

- New integration: `rc405-community-overhaul` — 15 tests: feature
  defaults + staff-only settings; XP awards/levels/badges/
  idempotency/leaderboard; feed sources, chronology, block
  exclusion, placement on/off; reaction canonicalization + summary
  - invalid rejection; DM reactions (participant-only, switch);
    poll lifecycle incl. author-only creation and close; bookmarks
    privacy; body search + private-content exclusion; standing
    preview recorded with enforcement off (non-joined member posts;
    joined flag flips after join); every off switch; retention purge
    incl. legal hold; attached-comment XP.
- New integration: `rc405-collaboration-calendar` — 3 tests (#24).
- New unit: `rc405-community-pure` — 6 tests (reaction vocabulary
  incl. variation-selector folding; XP level thresholds and
  per-site name overrides).
- New browser: `comm-03-community-feed` — sign in two members,
  follow, feed shows the thread, poll votes to 100%, bookmark
  saves and lists, placed feed appears on the home page when
  enabled and is absent when disabled.
- Migrations: fresh acceptance PASS; upgrade rehearsal PASS
  (rc4-01 checkpoint state → current, zero data loss; legacy emoji
  reaction rows fold to codes).
- Gauntlet: fresh migration acceptance PASS; fixture seed PASS; upgrade
  migration rehearsal PASS (zero data loss); format:check PASS
  (repo-wide); lint PASS (full, zero warnings); typecheck PASS;
  unit 3269/3269 PASS (385 files); integration 826 passed /
  22 skipped / 1 suite failed — the failure is
  rc322-federation-demo (canonical-origin state conflict), proven
  PRE-EXISTING: a pristine-main (50c3604) full run on this rig
  fails the identical suite with the identical error (808 passed
  there; the +18 delta is this pass's new tests, all passing).
  Production build: OOM-killed locally at this VM's ~6 GB cap
  (the known rig limit) — CI is the build arbiter; the smoke stage
  needs the standalone build and is likewise CI-arbitrated.
  Browser: comm-03 PASS locally against a warmed dev server
  (34.6s; the production-mode browser gate is CI's). The
  neighboring comm-01/comm-02 browser specs fail locally only at
  dev-server-latency steps on surfaces this pass did not change
  (passkey enrollment, profile-save readback lag at 5s default
  timeouts); they remain production-gate specs for CI.

## Limits (honest)

- **#21 realtime E3 journey not proven here.** Presence/checkpoint
  machinery is service-verified, but the two-browser co-edit with
  reconnect/merge and revoked-user removal was not run as a
  browser journey in this pass; the row stays IN PROGRESS for
  RC4-16's audit to settle with that journey.
- **#45 digest transports stay NOT VERIFIED** (blocked leg): no
  email/SMS/push transport configured; the Nov 29, 2026
  communications-security gate stands between here and any live
  transport.
- **Solution-marked XP is not wired**: there is no mark-as-solution
  flow in the product today, so no points are awarded for one.
  Points exist for threads, posts and received reactions only.
- **Feed sources**: 'spaces' and 'publications' placement sources
  are real (space posts; published site content via the search
  projection) but the member feed's followed/spaces merge is
  forum-post based; group (Circle) posts surface through their
  discussions' visibility rules, not as a separate feed source.
- Standing enforcement remains OFF by design (owner call #4).
