# SOI-03 — Public engagement adapters, tranche one

Status: built, locally verified, recomposed onto fresh main —
one local commit on `soi-03-tranche-one-main`. Push and merge
remain the owner's.
Lane provenance: the first SOI-03 lane stopped at the
explicit-word checkout gate on this worktree with nothing
written; the owner gave the word ("Proceed", Dec 17, 17:46 CT)
and this re-fired lane built from the preserved, untouched base.
Original base: `23c68869` (Merge PR #355, SOI-02), tree
`9b8e35af` — the SOI-02 post-merge union tree, byte-identical to
main at lane start (SOI-02's post-merge verification was
completed before this lane: main's tree equals the delivered
union tree exactly).

Recomposition (Dec 18): the first delivery attempt stopped
before pushing — fresh main had moved to `71f5879f` (Merge PR
#356) under five dots loyalty PRs (#351–#354, #356), and exactly
one file overlapped: `src/migrations/index.ts`, where both sides
appended at the identical anchor. Pushing the stale file would
have made the merge drop the loyalty stack's three migration
registrations (the DEBT-23 failure mode). The owner cleared the
recomposition with a second "Proceed" (Dec 18, 04:32 CT) and
gave the push word ("Push SOI-03", Dec 18, 04:24 CT). This
delivery is the fresh-branch recomposition: SOI-03's 24
non-registry files unchanged, and `src/migrations/index.ts` as
the verified union — SOI-03's entry
(`20261217_180000_soi03_action_execute_slug`) inserted in
timestamp order before the loyalty entries
(`20261217_220000_loyalty_point_ledger`,
`20261217_230000_loyalty_point_reversals`,
`20261218_000000_loyalty_checkout_earnings`), its import added
alongside theirs, nothing of main's content dropped (proven by
diffing the resolved file against both parents: against main it
adds only SOI-03's lines; against the SOI-03 source it adds only
the loyalty lines). Verification was re-run in full on the
recomposed tree; the numbers in the Verification section are
from that tree.

SOI-03 turns SOI-02's durable inbound runtime into two-way public
engagement for the first network tranche: per-network normalizers
and poll sources feed the SOI-02 projection, and the durable
approved action-intent machinery (§5 of the charter) can now
actually send public replies and moderation actions — with the
lease, rights re-evaluation, idempotency, reconciliation, manual
handoff and unknown-outcome quarantine the charter demands.
Private conversations, reactions and the remaining networks stay
SOI-04; the inbox UI stays SOI-05. Nothing here claims live
provider proof: every provider interaction is exercised against
documented shapes in harness; the owner-gated smoke procedure
below is the live leg.

## What was built

### Shared engagement seam — `src/modules/social/engagement.ts`

One adapter contract for every network: `replyPublic`,
`moderate` (hide/delete), `reconcileReply`, resolved per account
from the encrypted credential envelope through SOI-02's
`credentialsForSocialAccount` (accounts without a usable envelope
fail honestly as `credential-missing`). Send outcomes are a closed
taxonomy: `confirmed` only with a genuine provider identifier,
`failed` only on a definitive provider refusal, `unknown` for any
dispatch whose result cannot be proven (quarantined, never
blind-retried), `unsupported` with a recorded reason. A registry
(`registerEngagementAdapter`) mirrors SOI-02's poll-source and
normalizer registries; `engagement-register.ts` registers all five
adapters, both new poll sources per network family and the Meta
normalizers, imported by the tasks module and the admin route.

### Per-network adapters (charter priority order)

- **Bluesky** (`engagement-bluesky.ts`): poll sources
  `notifications` (reply/mention/quote notifications; own posts and
  non-post reasons skipped) and `comments` (the account's own post
  threads flattened via `getPostThread`; the thread key is the own
  post URI — the same identity CSI publishing uses). Replies are
  `com.atproto.repo.createRecord` writes with a deterministic rkey
  derived from the action key, pre-checked with `getRecord`, so a
  retried or reconciled send converges on one record.
  Reconciliation re-reads that record; absence is **not** treated
  as failure (the CSI-03 precedent — replication lag is real).
  Hide is honestly `unsupported` (no documented per-reply hide
  endpoint); delete removes only the account's own records, with
  the author check before any session is opened.
- **Mastodon** (`engagement-mastodon.ts`): poll sources
  `notifications` (mentions) and `comments` (own statuses' context
  descendants; edits converge through the edited-at version).
  Replies POST `/api/v1/statuses` with the charter's
  `Idempotency-Key: <actionKey>` header. Reconciliation accepts
  exactly one exact-content own reply in the target's context —
  zero or ambiguous stays `unknown`. Hide `unsupported`; delete
  own statuses only.
- **YouTube** (`engagement-youtube.ts`): poll source `comments` —
  an opaque-cursor state machine (own channel → uploads playlist →
  video queue → comment threads, replies filled via `comments.list`
  when the inline page is short); own-channel comments excluded.
  Quota 403s surface as a poll failure carrying `retryAfterSeconds`
  to the next UTC midnight instead of burning the sweep. Replies
  use `comments.insert` (or `commentThreads.insert` for
  video-level targets); YouTube offers no idempotency key, so
  reconciliation is an exact-content lookup on the parent thread.
  Moderation maps hide → `heldForReview`, delete → `rejected` via
  `setModerationStatus`. Access token comes from the envelope,
  else a refresh through the existing creator-studio YouTube
  configuration with the allowed-channels check.
  **Documented limitation: the YouTube API does not surface
  comment deletions in list responses, so polling produces no
  delete tombstones for YouTube comments.**
- **Facebook Pages + Instagram** (`engagement-meta.ts`): webhook
  normalizers registered into SOI-02's registry — Facebook `feed`
  changes with `item: comment` only (add/edit/remove verbs map to
  create/edit/delete; the parent post stays distinct from the
  post), Instagram `comments` changes and `mentions` changes (a
  mention lands identity-only with an honestly empty body; its
  content is filled by polling, never invented). Poll sources
  `comments` for both networks walk posts/media → comments → one
  level of replies behind JSON cursors, excluding the account's
  own comments. Sends: Facebook `POST /{comment-id}/comments`,
  Instagram `POST /{comment-id}/replies`; moderation hide is
  `POST {hidden: true}`, delete is `DELETE`; reconciliation is an
  exact-content match on the root thread, then the target's reply
  list. Meta cells stay review-gated in the capability snapshot —
  the Q3 hybrid posture is unchanged (polling is the sovereign
  baseline, webhooks where the install's own app is natural, the
  Renegade relay is not built).

### The action-intent executor — `action-intents.ts`

The §5 state machine over SOI-02's `social-action-intents`
record, tranche-one operations only (`reply-public`,
`moderate-hide`, `moderate-delete`; `reply-private`, DM and react
intents are refused as SOI-04 scope):

- **Create** derives a deterministic action key from
  operation + target + content — the same intent created twice
  returns the existing record — and records a capability preflight
  (state, blocking reasons, expiry) on the intent.
- **Approve** binds the conversation version current at approval
  and the approving actor. **Queue** moves to the
  `social-action-execute` job (below).
- **Execute** is built so a duplicate job or double click can
  never double-send: terminal states and `unknown` are no-ops;
  the claim moves the intent to `sending` with the lease recorded
  in the append-only attempts log (the record has no lease
  columns); a live lease skips; an **expired lease settles the
  intent `unknown` and quarantines it — the send is never
  repeated on suspicion**. Before dispatch, the capability
  snapshot is re-evaluated at send time (a cell blocked since
  approval fails the intent with the snapshot's safe reason and
  sends nothing), the conversation version must still match the
  approved version (a mismatch returns the intent to `draft` for
  re-approval — recorded decision: new content in the thread
  deserves fresh eyes), and an expired policy fails closed.
  A confirmed send writes the provider-confirmed receipt and
  projects the outbound item through the canonical-key dedupe;
  a confirmed moderation settles the item (`restricted` for hide;
  `removed` + deleted + tombstone for delete).
- **Reconcile** is read-only and settles `unknown` intents to
  confirmed (with the found provider id) or leaves them unknown.
- **Handoff / complete-manually**: manual completion keeps the
  state `manual-handoff` with `completionKind:
operator-reported` and an operator-reported receipt — never
  dressed up as provider-confirmed (A10). An operator-supplied
  remote id projects the outbound item with that honest receipt.

The job task (`action-intent-tasks.ts`, slug
`social-action-execute`) runs with **retries: 0** —
infrastructure must never blind-retry a send — and a per-intent
concurrency key. The slug ships with its additive enum migration
(`20261217_180000_soi03_action_execute_slug`, both jobs enums;
the down migration is a deliberate no-op, enum values are
additive-only — the CSI-05A precedent), and the slug is claimed
by the social module in the module registry (the registration
golden moves 261/2/57 → 261/2/58, all-modules only; Lean
unchanged at 86/1/30).

The staff admin route (`/api/admin/social/inbound`) gains the
intent action family — create, approve, queue, execute,
reconcile, handoff, complete-intent-manual, cancel-intent — with
the actor taken from the signed-in staff user and operator
access checked against the intent's account. The SOI-05 inbox
UI will call the same service module; no UI ships here.

## Acceptance gates (charter §12)

- **A09 — public replies on open networks: PASS in harness.**
  Mastodon mention → poll → projection → approved intent →
  provider send → provider-confirmed receipt with exactly one
  outbound item, proven end-to-end on the migrations-built
  database (integration) and per-adapter in unit contract tests
  (Bluesky deterministic-rkey convergence, Mastodon
  idempotency-key header, YouTube parent-thread reply +
  moderation mapping, Meta reply/hide/delete/reconcile).
- **A10 — approved action state machine: PASS.** Duplicate
  execution is a terminal no-op; a transport-lost send settles
  `unknown`, quarantines, and reconciles read-only; an expired
  lease quarantines instead of resending; rights are
  re-evaluated at send; manual completion is operator-reported,
  never provider-confirmed. Unit (8) + integration (3) coverage.
- **A11 — public engagement tranche one: PASS for the tranche.**
  Bluesky, Mastodon, YouTube, Facebook Pages and Instagram all
  carry normalizer + poll + reply + documented moderation +
  reconcile. Meta webhook comments now project (the SOI-02
  `normalizer-not-registered` gap is closed; SOI-02's
  integration expectation was updated in-delivery to the new
  truth — an empty feed change projects zero items honestly).
- **A12 — publishing regression: PASS.** The publish path is
  untouched; CSI-03/CSI-04 integration suites and the full unit
  suite stay green (numbers below).

## Verification

Original build (stacked tree, base `23c68869`): unit 5,129
passed (SOI-03 files 30/30 — normalizers 6, poll sources 6,
sends 10, action intents 8; the only 2 initial failures were
the RC4-14 privileged-call ratchet flagging this pass's own new
surfaces, resolved in-delivery with hand-justified baseline
entries, below); integration SOI-03 3/3, SOI-02 12/12,
neighbours 23/23; migrations fresh + upgrade PASS.

Recomposed tree (this delivery, base `71f5879f`) — full
re-verification, all stages re-run on this exact tree:

- Unit: full suite **5,132 passed (571 files)**, zero failures —
  the count grew over the stacked run because fresh main carries
  the loyalty stack's own tests; the registry-sensitive suites
  (module-registry, payload-domains) pass 16/16 with the golden
  at 261/2/58.
- Integration on the migrations-built `soi03_release_acceptance`
  database: **38/38** — SOI-03 3/3, SOI-02 12/12 (one expectation
  updated, above), CSI-03 7/7 + CSI-04 4/4 + ACQ-01F 4/4 +
  SOI-13A 8/8 (neighbours 23/23).
- Migrations: `test:migrations:fresh` PASS — 215 migrations,
  the SOI-03 slug migration and all three loyalty migrations in
  one chain; `test:migrations:upgrade` PASS
  (rc4-01 baseline → current, zero data loss). SOI-03 adds no
  collections and no baseline-era columns, so no upgrade
  sentinels changed.
- Typecheck PASS (`NODE_OPTIONS=--max-old-space-size=4096`),
  ESLint PASS (repo-wide, `--max-warnings=0`), repo-wide
  `format:check` PASS. Ratchets: boundaries, import-cycles,
  privileged-calls and regression PASS (presentation bundles
  SKIP locally — no `.next` tree; production build + browser
  gate remain CI's job). The privileged-call baseline carries
  exactly two hand-justified changes from this pass — the new
  `action-intents.ts` entry (overrideAccess ×9, server-side
  executor behind the operator-gated route / retries-0 job) and
  the inbound route count 2 → 3 (the intent lookup, same gates).
- Browser specs: no Playwright/browser spec references the
  inbound admin route or the Command Center panel (grepped);
  SOI-03 changes no rendered surface, so no spec updates were
  needed. Production build remains CI's job.

## Owner-gated smoke procedure (live leg — owner's hands only)

Per network, on disposable content, after deploying this build:

1. Connect (or re-verify) the account in Social → Command Center;
   run **Verify account** — the capability snapshot must show
   `read` / `replyPublic` (and `moderate` where offered) as
   available, not review-gated surprises.
2. From a second account, comment on / mention the connected
   account's own post. Run **Poll now** for the account; confirm
   the comment lands in `social-interaction-items` under the
   right conversation.
3. Create a reply intent for that item (admin route action
   `create-intent`), approve it, queue it, execute it. Confirm
   the reply appears natively on the network and the intent
   settles `confirmed` with the provider's id.
4. Where moderation is documented (YouTube, Facebook,
   Instagram): hide the disposable comment via a `moderate-hide`
   intent; confirm natively; delete the disposable content
   afterwards.
5. Clean up: delete the disposable post/comment natively and
   record the outcome here. A failed step is a finding, not a
   retry loop — unknown outcomes stay quarantined for
   reconciliation.

## Honest gaps

- **No live provider proof.** All sends were exercised against
  stubbed documented shapes. The smoke above is the live leg and
  belongs to the owner.
- **Meta stays review-gated** in the capability snapshot; sends
  work only where the install's own app approval and the
  account's grants allow — the hybrid posture from SOI-02 is
  unchanged, and no relay exists.
- **YouTube comment deletions are invisible to polling** (API
  limitation, documented above); webhook coverage does not exist
  for YouTube.
- **Instagram mention bodies arrive via poll**, not the webhook
  (the webhook change carries identity only).
- **Bluesky/Mastodon hide is unsupported** — no documented
  per-reply hide endpoint; delete is own-content only.
- **SOI-04 scope untouched**: private conversations/DMs,
  reactions as intents, remaining networks (X, TikTok, LinkedIn,
  Pinterest, Reddit, Discord, Telegram, WhatsApp, federation).
  **SOI-05 scope untouched**: no inbox UI.
