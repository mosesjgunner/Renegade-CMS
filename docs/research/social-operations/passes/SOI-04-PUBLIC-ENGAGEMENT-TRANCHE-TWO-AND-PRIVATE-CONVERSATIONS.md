# SOI-04 — Public engagement tranche two + private conversations

Status: built, locally verified — one local commit on
`soi-04-tranche-two`. Push and merge remain the owner's.
Base: `556ba310` (Merge PR #363), verified fresh main at lane
start. Lane provenance: the first SOI-04 lane stopped at the
explicit-word checkout gate with nothing written; the owner
gave the word for this checkout ("Proceed mofo" / "Keep
proceeding" / "Dont stop", Dec 18, 15:50 CT) and this lane
verified SOI-03's landing, then built.

## Step 1 — SOI-03 post-merge union verification (owed from #358)

PR #358 merged as `d82edd4a`; its second parent is the delivered
head `3db7c47d` whose tree is exactly the delivered union tree
`215de300`. The merge-vs-#357-parent diff equals SOI-03's
25-file delta exactly, all 25 files are byte-identical in the
merge result, and `src/migrations/index.ts` at the merge
carries SOI-03's `20261217_180000_soi03_action_execute_slug`
entry in timestamp order alongside the loyalty entries
(220000/230000/20261218_000000). Later merges (#359–#363, the
dots' loyalty stack: reward pricing, payment guard, payment
settlement, confirmed failure, offer quotes — plus #357
loyalty-abandoned-release, which landed immediately before
#358) touched none of SOI-03's files except
`src/migrations/index.ts`, where their new registrations append
after SOI-03's intact entry. Current main `556ba310` carries
217 migrations in one chain. **Union verdict: SOI-03 landed
whole; nothing was dropped in either direction.**

## Scope as ruled

Per the SOI charter and the pre-clear the owner ADOPTED on
Dec 18 (Q4/Q5/Q2): public engagement tranche two (Telegram,
Discord, Threads, LinkedIn, Pinterest as documented) plus
private business conversations (Messenger / Instagram DMs);
**Google reviews IN** (Q4 split); **WhatsApp OUT** (SOI-11
optional track — the owner asked about it on Dec 18 but gave no
reversal, so it is not built); **TikTok inbound assisted-only**
(Q5 — no adapter, no poll source; intents settle honestly as
adapter-not-registered); **X inbound OFF** (Q2 — SOI-13A
assisted transport carries it; paid reads stay off until the
owner-set hard cap and the CONTRACTS §9 spend ledger exist).

## What was built

### Executor growth — `action-intents.ts`

The §5 state machine now executes the full reply family under
the same discipline as tranche one (lease, capability
re-evaluation at send, conversation-version CAS, policy window,
unknown quarantine, operator-reported manual completion):

- **`reply-private`** — executes only against `direct`
  conversations; the channel mixups are refused at creation (a
  private reply aimed at a public conversation, a public reply
  aimed at a private one). Confirmed private sends project the
  outbound item with **private visibility** (CONTRACTS §4 —
  previously the projection hardcoded `public`; fixed here).
- **`react`** — carries the provider-shaped reaction value on
  the intent; a confirmed reaction projects no item (a reaction
  is not a message) but records outbound activity on the
  conversation.
- **`direct-message`** cold outreach stays refused at creation:
  intents answer existing conversations, they never open
  unsolicited ones.
- Reconciliation extends to private replies through the
  adapter's optional `reconcilePrivateReply`; moderation and
  reactions settle unknown outcomes only through reviewed
  manual disposition.
- The engagement seam (`engagement.ts`) gains the optional
  `replyPrivate` / `reconcilePrivateReply` / `react` methods —
  tranche-one adapters are untouched.

The admin inbound route passes the new `reaction` field
through to intent creation; no other route changes were
needed.

### Per-network adapters (CAPABILITY-MATRIX refresh in this delivery)

- **Telegram** (`engagement-telegram.ts`): one update mapper
  shared by the SOI-02 webhook normalizer (registered here —
  SOI-02 shipped the verifier, the normalizer was the gap) and
  the `updates` poll source (`getUpdates`, offset checkpoint).
  Private chats project `direct`/private; groups project
  public-comment keyed on chat (+ forum topic). Sends:
  `sendMessage` with `reply_parameters`, private `sendMessage`,
  `deleteMessage`, `setMessageReaction`. Reconciliation
  honestly stays `unknown` — a bot cannot re-read chat history.
- **Discord** (`engagement-discord.ts`): poll sources
  `messages` (operator-configured guild `channelIds`, cursor
  state machine, own messages excluded) and `conversations`
  (bot DM channels via `/users/@me/channels`, `direct`/private).
  Sends: message create with `message_reference`, DM create,
  message delete, `@me` reaction PUT. Reconciliation is an
  exact-content match over recent channel messages.
- **Threads** (`engagement-threads.ts`): `replies` poll source
  walking own threads' conversations (list-cursor machine,
  own replies excluded). Reply is the documented two-step
  container + publish — an unproven publish settles `unknown`,
  never confirmed. Hide via the documented reply-management
  parameter; delete of another person's reply is not
  documented and stays disabled.
- **LinkedIn** (`engagement-linkedin.ts`): `comments` poll
  source over organization posts (`/rest/posts` →
  `/rest/socialActions/{urn}/comments`, one reply level).
  Replies POST a comment (`parentComment` for comment targets)
  and confirm only from the `x-restli-id` header. Moderation
  is honestly `unsupported`: deletion is documented only for a
  comment's own author, and organization moderation of others'
  comments is not claimed. Cells stay review-gated (Community
  Management tier) in the capability snapshot.
- **Pinterest** (`engagement-pinterest.ts`): an adapter whose
  every operation settles `unsupported` with the recorded
  reason — no documented general comment API exists, so
  intents fail honestly instead of on adapter-not-registered.
- **Google Business Profile** (`engagement-google.ts`,
  network `google-business`): `reviews` poll source (My
  Business v4) projecting `review` conversations keyed on the
  location; rating-only reviews project with an empty body —
  never padded with invented text. Replies PUT to
  `/v4/{review}/reply` and reconcile by exact reply body on
  the review resource. Moderation is honestly `unsupported`:
  a business cannot hide or delete a customer review.
- **Meta private conversations** (`engagement-meta.ts`
  extended): webhook `messaging` events for Facebook and
  Instagram project as `direct`/private items (echoes skipped)
  keyed on the participant's scoped id; `conversations` poll
  sources for both networks key on the same participant id, so
  webhook and poll converge on one conversation.
  `replyPrivate` sends via `POST /{id}/messages`
  (`messaging_type: RESPONSE`) and confirms only on a genuine
  `message_id`; private reconciliation resolves the
  conversation from the participant and exact-content matches.

### Capability snapshot + schema

- `INBOUND_DOCUMENTED` refreshed: Threads read/replyPublic/
  moderate documented (search stays unclaimed); Discord
  `replyPrivate` and Telegram `moderate` documented; new
  `google-business` entry (read documented, review reply
  documented + review-gated). X, TikTok and WhatsApp cells are
  unchanged by design.
- `google-business` added to the shared `networks` select list
  with its additive migration
  (`20261218_120000_soi04_google_business_network`, all five
  network enums, down is a deliberate no-op per the additive
  precedent). No new collections, no new job slugs, no
  baseline-era columns — the SOI-02 operation enum already
  carried `reply-private` and `react`, so the executor growth
  needed no further schema change. `payload-types.ts`
  regenerated (exactly the five network unions gain the value).

## Acceptance gates (charter §12)

- **A09/A10 discipline extended, PASS in harness.** Private
  replies and reactions run the same state machine: capability
  re-evaluated at send (a missing `replyPrivate` grant settles
  failed with `capability-blocked` and sends nothing), CAS,
  quarantine, operator-reported manual completion. Unit (8) +
  integration coverage.
- **A11 tranche two, PASS for the tranche.** Telegram,
  Discord, Threads, LinkedIn carry normalizer/poll + reply +
  documented moderation + reconcile as documented per network;
  Pinterest and Google moderation settle honestly unsupported;
  Meta private conversations project through both transports.
- **Privacy, PASS in harness.** DM items and their outbound
  projections carry private visibility end to end; the
  integration slice asserts it on the stored rows.
- **A12 publishing regression:** the publish path is untouched;
  full suites below.

## Verification

Full local gauntlet on this exact tree (production build and
browser gate remain CI's job, as in every SOI pass):

- Unit: full suite **5,171 tests (576 files)** — the first run
  passed 5,170 with the sole failure being the RC4-14
  privileged-call ratchet flagging this pass's own new surface;
  resolved in-delivery with one hand-justified baseline entry
  (`action-intents.ts` overrideAccess 9 → 10, the react
  settlement's conversation touch) and re-verified: ratchet
  suite 5/5. SOI-04's own new unit files are 35/35 (sends 16,
  poll sources 7, normalizers 4, action intents 8); the two
  neighbour expectations that pinned pre-SOI-04 truth were
  updated in-delivery (SOI-03's out-of-tranche refusal now
  targets `direct-message`; SOI-02's undocumented-action test
  now targets Threads search + TikTok). Module-registry
  goldens are unchanged (no new collections or job tasks).
- Integration on the migrations-built
  `soi04_release_acceptance` database: **41/41** — SOI-04 3/3
  (Messenger private slice, Telegram reply + reaction, Google
  review slice), SOI-03 3/3, SOI-02 12/12, CSI-03 7/7,
  CSI-04 4/4, ACQ-01F 4/4, SOI-13A 8/8.
- Migrations: `test:migrations:fresh` PASS — 218 migrations in
  one chain including `20261218_120000_soi04_google_business_network`;
  all five network enums verified carrying `google-business`
  in the built database. `test:migrations:upgrade` PASS
  (rc4-01 baseline → current, zero data loss). SOI-04 adds no
  collections and no baseline-era columns, so no upgrade
  sentinels changed.
- Typecheck PASS (`NODE_OPTIONS=--max-old-space-size=4096`),
  ESLint PASS (repo-wide, `--max-warnings=0`), repo-wide
  `format:check` PASS. Ratchets: boundaries, import-cycles,
  privileged-calls and regression PASS (presentation bundles
  SKIP locally — no `.next` tree; production build + browser
  gate remain CI's job).
- Browser specs: no Playwright/browser spec references the
  inbound admin route or the engagement surfaces (grepped);
  SOI-04 changes no rendered surface, so no spec updates were
  needed.
- Environment note: a VM replacement landed mid-lane and wiped
  `/tmp` and the PostgreSQL install; PG 16 was rebuilt from the
  local package cache and the acceptance databases recreated
  before the migration/integration stages ran. All numbers
  above are from after the rebuild, on this tree.

## Owner-gated smoke procedure (live leg — owner's hands only)

Per network, on disposable content, after deploying this build:

1. Connect (or re-verify) the account in Social → Command
   Center; run **Verify account** — the capability snapshot
   must show the tranche's actions as available where granted
   (Meta/LinkedIn cells stay review-gated until the install's
   own app review lands; that is the platform leg, not a
   defect).
2. Telegram: message the bot privately and reply to a bot
   message in a group; **Poll now** (`updates`); confirm both
   land (private one as `direct`/private). Answer each via a
   `reply-private` / `reply-public` intent; add a `react`
   intent (👍) on the group message; confirm natively.
3. Discord: post in a configured channel and DM the bot; poll
   (`messages`, `conversations`); reply in both via intents;
   react (🔥) to the channel message; delete a disposable
   message via `moderate-delete`.
4. Threads: reply to the account's own thread from a second
   account; poll (`replies`); reply via intent; hide a
   disposable reply via `moderate-hide`; confirm natively.
5. LinkedIn: comment on the organization's post from a member
   account; poll (`comments`); reply via intent; confirm
   natively. (Needs the Community Management tier on the
   install's own app.)
6. Google: leave a review on the verified location from a
   second Google account; poll (`reviews`); reply via intent;
   confirm the reply shows on the public listing.
7. Messenger/IG: DM the Page/IG account; confirm the DM lands
   as `direct`/private (webhook or `conversations` poll);
   answer via `reply-private`; confirm natively and confirm
   the outbound item is private in the record.
8. Clean up disposable content natively and record outcomes
   here. A failed step is a finding, not a retry loop.

## Honest gaps

- **No live provider proof.** All sends were exercised against
  stubbed documented shapes. The smoke above is the live leg
  and belongs to the owner.
- **Mastodon private conversations are documented but not
  built** — the capability cell predates this pass; SOI-04's
  private scope per the adopted pre-clear was Messenger/IG
  DMs (plus Telegram/Discord bot DMs, which are built). No
  Mastodon `direct` conversation can be produced by its poll
  sources today, so no intent path exists to misuse.
- **Telegram reconciliation is impossible by design** (bots
  cannot re-read history): unknown Telegram sends stay
  quarantined for reviewed manual disposition.
- **Meta/LinkedIn stay review-gated** in the capability
  snapshot; sends work only where the install's own app
  approval and the account's grants allow. No relay exists.
- **Discord reads are poll-only** (no Gateway socket is held
  open) and limited to operator-configured channels plus the
  bot's DM channels; the message-content intent is the
  install's own Discord review leg.
- **WhatsApp, TikTok inbound, X inbound: not built, by
  ruling** (see Scope). SOI-05 (inbox UI) is untouched.
