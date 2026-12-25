# SOI-01 — Provider Capability Matrix (skeleton)

**Date:** 2026-12-15 · **Base:** `5f1efb5d` · **Status:** manifest skeleton
frozen by SOI-01; refreshed with exact endpoint/version/scope evidence at
SOI-02 entry and again before any adapter tranche claims readiness.

## Reading rules

- **Publish** proof levels inherit the CSI-03 capability record
  (`docs/research/community-sovereignty/01-PROVIDER-CAPABILITY-RECORD.md`):
  every coded publish path is _documented + code-proven against stubbed
  fetch_. **Nothing in this matrix is live-verified.** No real credentials
  exist in this environment.
- **Inbound actions** (read-inbound, reply, moderate, DM, listen) are
  _documented candidates_ from official provider documentation (charter
  §15 sources, checked 2026-12-15 at the level of the charter's research)
  — a documented API is not an entitlement in any particular account.
  Inbound scopes are always separate grants from publishing scopes; a
  publishing connection is never an inbox permission.
- Codes: **C** coded in tree · **C₀** coded but returns hard-zero stubs ·
  **D** documented candidate, not coded · **R** review/entitlement gate
  applies before live use · **U** unknown — refresh required · **—** no
  documented general API / not applicable.

## Matrix

| Network                                      | Publish                                                | Read own post                                                         | Reply (public)                                                                                 | Moderate                                                                          | DM                                                             | Listen (bounded)                                                     | Analytics               |
| -------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------- |
| Bluesky                                      | C                                                      | C                                                                     | D                                                                                              | D                                                                                 | U (chat separate service)                                      | D (notifications, replies, scoped search)                            | C₀                      |
| Mastodon                                     | C                                                      | C                                                                     | D                                                                                              | D                                                                                 | D (conversations; direct-visibility posts)                     | D (notifications, search; instance-dependent)                        | C₀                      |
| YouTube                                      | C (owner-gated, BASELINE #40)                          | — (no `fetchPost`)                                                    | D (comments API)                                                                               | D (comments API)                                                                  | —                                                              | —                                                                    | — (no `fetchAnalytics`) |
| Facebook Pages                               | C                                                      | C                                                                     | D **R**                                                                                        | D **R**                                                                           | D **R** (Messenger, Page-scoped; harness, SOI-04)              | —                                                                    | C                       |
| Instagram (professional)                     | C (media-first)                                        | C                                                                     | D **R**                                                                                        | D **R**                                                                           | D **R** (eligible business DMs, window rules; harness, SOI-04) | D **R** (mentions)                                                   | C                       |
| Threads                                      | C                                                      | C                                                                     | D (harness, SOI-04)                                                                            | D (harness — hide only, SOI-04)                                                   | — (no assumed DM transport)                                    | U (keyword search under investigation)                               | C                       |
| LinkedIn                                     | C                                                      | C                                                                     | D **R** (Community Management tier; harness, SOI-04)                                           | D **R** (own-author delete only; org moderation unclaimed, SOI-04)                | — (no assumed member DM read)                                  | —                                                                    | C                       |
| X                                            | C                                                      | —                                                                     | D **R** (pay-per-use)                                                                          | U                                                                                 | D **R** (pay-per-use)                                          | D **R** (pay-per-use; budget ledger is a precondition, BASELINE #36) | —                       |
| TikTok                                       | C (media-first)                                        | —                                                                     | U (Business API, partner entitlement)                                                          | U                                                                                 | U (Business Messaging, entitlement separate)                   | —                                                                    | —                       |
| Pinterest                                    | C                                                      | C                                                                     | U (no documented general comment API promised; SOI-04 registers an honest unsupported adapter) | —                                                                                 | —                                                              | —                                                                    | C                       |
| Discord                                      | C (webhook or bot)                                     | C                                                                     | D (bot-visible channels only; harness, SOI-04)                                                 | D (bot permissions; harness, SOI-04)                                              | D (bot conversations only; never user tokens; harness, SOI-04) | —                                                                    | C₀                      |
| Telegram                                     | C                                                      | C                                                                     | D (bot updates; harness, SOI-04)                                                               | D (bot group rights; harness, SOI-04)                                             | D (bot chats; harness, SOI-04)                                 | —                                                                    | C₀                      |
| ActivityPub                                  | — (resolver returns `unavailable`; no remote dispatch) | n/a                                                                   | C (federation replies via `remoteReply`, federation peers only)                                | —                                                                                 | —                                                              | C (federation inbox, followed actors only)                           | —                       |
| Google Business Profile _(extended channel)_ | —                                                      | D (review list; harness, SOI-04)                                      | D (review reply; harness, SOI-04) **R** (verified location)                                    | — (a business cannot hide/delete a customer review)                               | —                                                              | —                                                                    | D (review summary)      |
| WhatsApp Business _(extended channel)_       | —                                                      | D **R** (WABA + verification; webhook-only, harness — WhatsApp slice) | D **R** (window replies + approved templates; harness — WhatsApp slice)                        | — (no documented hide/delete of customer messages; adapter settles `unsupported`) | D **R** (24h window; harness — WhatsApp slice)                 | —                                                                    | U                       |

## Per-network gates and notes

- **Meta (Facebook / Instagram / Threads):** one developer app, three
  surfaces. Publishing review is the CSI-03 owner leg; **inbound adds its
  own review surface** (Page/IG messaging and engagement permissions,
  webhook subscriptions, Page-scoped tokens). Groups are assisted-only in
  all cases (CSI-00 audit C-7) and are never inbox targets. Exact scope
  strings and current send-window policy are SOI-02 refresh items
  (charter R10/R11).
- **YouTube:** comments are the only inbound surface; polling under Data
  API quota; thread lists may omit replies (paginate separately);
  deletion/refresh storage policy applies (charter R12). No DMs exist.
- **LinkedIn:** organization actions require the Community Management
  product tier and org roles; member-profile capabilities are not assumed
  (charter R13).
- **X:** every read/search/DM action is a budget event. No X inbound work
  starts before the spend ledger contract (`CONTRACTS.md` §9) is
  implemented and the owner sets a cap (`OWNER-APPROVALS.md` Q2).
- **Bluesky:** notifications/replies/search are documented AT Protocol
  surfaces (charter R14); chat is a separate service with separate
  routing and is **U** until inspected. No exhaustive-index promise.
- **Mastodon:** capability varies by instance version and granted scopes
  (charter R15); direct-visibility is not end-to-end encryption.
- **TikTok:** Content Posting entitlement (CSI-03) does **not** imply
  comment or messaging entitlement; both are separate Business API
  partner gates. Until verified, TikTok inbound is assisted-only.
- **Pinterest:** no comment/DM promise is made anywhere in SOI; the
  honest surface is metrics + source-link/manual workflow.
- **Discord / Telegram:** bot contexts only. Discord requires Gateway
  intent review (message-content intent is restricted); Telegram bot
  privacy mode and reply windows apply (charter R19).
- **Google Business Profile:** do not bind core to the alpha Reviews
  API; evaluate v4.9 vs v1alpha at SOI-04/11 entry (charter R16).
- **WhatsApp:** separate WABA/phone binding, business verification,
  template + opt-in policy, per-message charges (charter R17). Optional
  track; priority is an owner question (`OWNER-APPROVALS.md` Q4).

## SOI-04 refresh (2026-12-18) — tranche two + private conversations

Proof level achieved for every cell marked `harness`: coded
against documented shapes, exercised end-to-end in harness
(unit contracts + migrations-built integration). Nothing here
is live-verified; no real credentials exist in this
environment. Endpoint evidence recorded per the refresh
protocol:

- **Telegram** (Bot API, bot token): `POST /bot<token>/getUpdates`
  (offset checkpoint, `message`/`edited_message`), webhook
  updates via the SOI-02 secret-token verifier; sends
  `sendMessage` (`reply_parameters` threading), `deleteMessage`,
  `setMessageReaction`. No scopes beyond the bot token; group
  moderation needs bot admin rights. Bots cannot re-read chat
  history — reconciliation stays `unknown` by design.
- **Discord** (API v10, bot token): `GET /channels/{id}/messages`
  (operator-configured `channelIds`), `GET /users/@me/channels`
  for bot DM channels; sends `POST /channels/{id}/messages`
  (`message_reference`), `PUT /channels/{id}/messages/{id}/reactions/{emoji}/@me`,
  `DELETE /channels/{id}/messages/{id}` (MANAGE_MESSAGES).
  Message-content intent remains the install's own Discord
  review leg.
- **Threads** (graph.threads.net v1.0, user access token;
  grants `threads_basic`, `threads_content_publish`,
  `threads_manage_replies`): `GET /{user-id}/threads`,
  `GET /{thread-id}/conversation`; reply = `POST /{user-id}/threads`
  (`reply_to_id`) + `POST /{user-id}/threads_publish`; hide =
  `POST /{reply-id}?hide=true`. Delete of another person's
  reply is not documented and stays disabled; no DM surface is
  assumed; keyword search stays U.
- **LinkedIn** (REST, `Linkedin-Version: 202401` header;
  Community Management tier + organization roles, review-gated):
  `GET /rest/posts?author={orgUrn}`, `GET /rest/socialActions/{urn}/comments`,
  reply = `POST /rest/socialActions/{urn}/comments`
  (`parentComment` for comment targets; created id in the
  `x-restli-id` header). Comment deletion is documented only
  for the comment's own author — organization moderation of
  others' comments is unclaimed and the adapter returns
  `unsupported`.
- **Facebook Pages / Instagram private messaging** (Graph
  v20.0, Page access token; review-gated `pages_messaging` /
  Instagram messaging grants): webhook `messaging` events +
  `GET /{id}/conversations?platform=messenger|instagram`,
  `GET /{conversation-id}/messages`; send =
  `POST /{id}/messages` (`messaging_type: RESPONSE`, recipient
  = participant PSID/IGSID). Conversations key on the
  participant scoped id on both transports.
- **Google Business Profile** (My Business v4, OAuth bearer;
  verified location): `GET /v4/{location}/reviews`,
  reply = `PUT /v4/{review}/reply`, reconcile = `GET /v4/{review}`.
  The `google-business` network value ships in this pass's
  additive migration. A business cannot hide or delete a
  customer review — moderation is honestly unsupported.
- **Pinterest**: no documented general comment/messaging API;
  SOI-04 registers an adapter whose every operation settles
  `unsupported` with the reason, so intents fail honestly
  instead of on `adapter-not-registered`.
- **Not built, by ruling**: WhatsApp (Q4 split → SOI-11
  optional track), TikTok inbound (Q5 assisted-only until
  Business API entitlement), X inbound (Q2 — off until the
  owner-set hard cap and the §9 spend ledger exist; SOI-13A
  assisted transport carries X meanwhile).

## WhatsApp slice refresh (2026-12-20) — extended channel, private conversations

Pulled out of SOI-11 into its own slice by the 2026-12-18
adoption; defaults from the pre-clear adopted 2026-12-19.
Proof level achieved: `harness` — coded against documented
shapes, exercised end-to-end in harness (unit contracts +
migrations-built integration). Nothing here is live-verified;
the owner legs (business verification, display name, template
approval on a real number) gate any live claim.

- **WhatsApp Business** (Cloud API, Graph v20.0, the owner's
  own WABA + access token; `externalAccountId` = phone-number
  id): inbound = signed webhooks only (`messages` changes;
  Meta HMAC-SHA256 + hub challenge shared with Meta's
  verifier; units bind on `metadata.phone_number_id`) — the
  Cloud API documents no message-history read, so there is no
  poll source and nothing pretends otherwise. Send =
  `POST /{phone-number-id}/messages`; free-form text inside
  the 24-hour service window opened by the customer's last
  message; approved templates (`type: template`, utility /
  authentication only — marketing is refused at sync and never
  stored) outside it. Confirmation requires a genuine `wamid`
  (`messages[0].id`); error 131047 names the closed window
  plainly. Reconciliation stays `unknown`: no message re-read
  exists, so an unproven send quarantines for reviewed
  disposition (delivery-status webhooks are never projected
  and never promote an unknown intent).
- **Money posture (pre-clear #5):** the owner brings their own
  account and pays Meta directly; Renegade never fronts
  per-message charges. Every paid send reserves against the
  CONTRACTS §9 ledger (`social-api-spend`) under the intent's
  action key before dispatch and settles on the outcome
  (confirmed → settled at the estimate, definitive failure →
  waived, unknown → charged at the estimate). A hard monthly
  cap (`transportBudget.monthlyCapUsd`) must be recorded
  before any paid send activates; service replies are free
  inside Meta's 1,000/month free tier and billable past it.
  Estimates use the North America rate checked 2026-12-19
  ($0.0034/message), owner-overridable per account.
- **Consent posture (pre-clear #6):** a template send requires
  a recorded opt-in (`social-whatsapp-opt-ins`); STOP-class
  keywords flip the record at projection time and every later
  send is refused; blocked contacts refuse all sends. No bulk
  send path exists. Phone numbers are masked everywhere
  outside the operator thread state (pre-clear #9).
- **Not built, honestly:** app+API coexistence on one number
  (requires Meta Solution Partner / Tech Provider status —
  hosted-layer future; assisted fallback carries it), publish
  surface (WhatsApp Channels/Status are not a business
  messaging surface), reactions as an outbound action.

## Refresh protocol (binding on later passes)

Before an adapter tranche (SOI-03/04) claims an action: record the exact
official endpoint + API version, required scopes/grants, account types,
rate limits and costs, persistence/export terms, the review artifact
status, and a dated doc link in this file; then mark the cell with the
proof level actually achieved (`harness`, `live verified`, `assisted`,
`blocked`). A cell may never move from **D** to a live claim without a
receipt from a real account journey (charter A43).

## SOI-12 refresh (2026-12-25)

The release pass re-derived this matrix from the in-tree
reference data (`NETWORK_REFERENCE` + `INBOUND_DOCUMENTED` in
`src/modules/social/contracts.ts`) — the same source the new
in-product matrix renders from, so the two cannot drift apart.

- **States, in charter §14 vocabulary:** every coded network row
  is `implemented-harness`; the WhatsApp row is
  `implemented-harness` (inbound slice; owner-BYO, reply-first,
  utility/auth templates only); Google Business reviews are
  `implemented-harness`; X is `implemented-harness` behind an
  owner-set hard cap (no cap = no spend); TikTok/YouTube manual
  lanes are `assisted`; **Ads is `blocked`** (SOI-11 OFF by owner
  ruling — held, never faked).
- **Live-tested dates: none.** No cell in this matrix carries a
  live-verified claim. A43 (one owner-approved account per
  priority network, full journey per network) remains **blocked
  on owner-supplied provider accounts/credentials** as of this
  refresh; when it runs, its dated receipts are appended here
  and the in-product matrix picks them up from the same record.
- **Known limitations carried forward:** inbound coverage is
  documented-candidate level per network (see the table above);
  several networks' DMs are unavailable or assisted-only;
  provider app review is the owner's chore per network and is
  stated as such in the onboarding wizard.
