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

| Network                                      | Publish                                                | Read own post                 | Reply (public)                                                  | Moderate             | DM                                            | Listen (bounded)                                                     | Analytics               |
| -------------------------------------------- | ------------------------------------------------------ | ----------------------------- | --------------------------------------------------------------- | -------------------- | --------------------------------------------- | -------------------------------------------------------------------- | ----------------------- |
| Bluesky                                      | C                                                      | C                             | D                                                               | D                    | U (chat separate service)                     | D (notifications, replies, scoped search)                            | C₀                      |
| Mastodon                                     | C                                                      | C                             | D                                                               | D                    | D (conversations; direct-visibility posts)    | D (notifications, search; instance-dependent)                        | C₀                      |
| YouTube                                      | C (owner-gated, BASELINE #40)                          | — (no `fetchPost`)            | D (comments API)                                                | D (comments API)     | —                                             | —                                                                    | — (no `fetchAnalytics`) |
| Facebook Pages                               | C                                                      | C                             | D **R**                                                         | D **R**              | D **R** (Messenger, Page-scoped)              | —                                                                    | C                       |
| Instagram (professional)                     | C (media-first)                                        | C                             | D **R**                                                         | D **R**              | D **R** (eligible business DMs, window rules) | D **R** (mentions)                                                   | C                       |
| Threads                                      | C                                                      | C                             | U                                                               | U                    | — (no assumed DM transport)                   | U (keyword search under investigation)                               | C                       |
| LinkedIn                                     | C                                                      | C                             | D **R** (Community Management tier)                             | D **R**              | — (no assumed member DM read)                 | —                                                                    | C                       |
| X                                            | C                                                      | —                             | D **R** (pay-per-use)                                           | U                    | D **R** (pay-per-use)                         | D **R** (pay-per-use; budget ledger is a precondition, BASELINE #36) | —                       |
| TikTok                                       | C (media-first)                                        | —                             | U (Business API, partner entitlement)                           | U                    | U (Business Messaging, entitlement separate)  | —                                                                    | —                       |
| Pinterest                                    | C                                                      | C                             | U (no documented general comment API promised)                  | —                    | —                                             | —                                                                    | C                       |
| Discord                                      | C (webhook or bot)                                     | C                             | D (bot-visible channels only)                                   | D (bot permissions)  | D (bot conversations only; never user tokens) | —                                                                    | C₀                      |
| Telegram                                     | C                                                      | C                             | D (bot updates)                                                 | D (bot group rights) | D (bot / connected business account)          | —                                                                    | C₀                      |
| ActivityPub                                  | — (resolver returns `unavailable`; no remote dispatch) | n/a                           | C (federation replies via `remoteReply`, federation peers only) | —                    | —                                             | C (federation inbox, followed actors only)                           | —                       |
| Google Business Profile _(extended channel)_ | —                                                      | D (review list)               | D (review reply) **R** (verified location)                      | —                    | —                                             | —                                                                    | D (review summary)      |
| WhatsApp Business _(extended channel)_       | —                                                      | D **R** (WABA + verification) | D **R** (template/window rules)                                 | —                    | D **R**                                       | —                                                                    | U                       |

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

## Refresh protocol (binding on later passes)

Before an adapter tranche (SOI-03/04) claims an action: record the exact
official endpoint + API version, required scopes/grants, account types,
rate limits and costs, persistence/export terms, the review artifact
status, and a dated doc link in this file; then mark the cell with the
proof level actually achieved (`harness`, `live verified`, `assisted`,
`blocked`). A cell may never move from **D** to a live claim without a
receipt from a real account journey (charter A43).
