# SOI-01 — Owner Approvals and External Gates

**Date:** 2026-12-15 · **Base:** `5f1efb5d`
**Purpose:** everything SOI needs that code cannot supply — provider
reviews, accounts, spend decisions, and product-boundary calls. Nothing
here is attempted in SOI-01. Items are grouped: (A) per-provider gates,
(B) the callback/relay problem, (C) open owner questions recorded by
this audit.

## A. Per-provider external gates (inbound actions)

Publishing gates are already recorded in the CSI-03 capability record
and are not repeated; these are the **additional** gates inbound work
adds. Exact scope strings, API versions, and current policy windows are
refreshed at SOI-02 entry (charter §15 sources) — this list names the
gate, not a promise that a named permission exists today.

| Network                 | Inbound gate beyond publishing                                                                                      | Owner supplies                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Facebook Pages          | Meta app review for Page engagement/messaging permissions; webhook subscription approval; Page-scoped tokens        | Meta developer app, a Page, review artifacts                                            |
| Instagram               | Meta app review for IG messaging/mention permissions; professional account required; reply-window policy acceptance | IG professional account linked to the app                                               |
| Threads                 | Permissions for replies/mentions/search still maturing — verify at SOI-03 entry; no DM assumption                   | Threads account; tolerance for a smaller verified set                                   |
| YouTube                 | Data API quota allocation for comment polling; comments are the only inbound surface                                | Google Cloud project (the installation YouTube gate, BASELINE #40, covers the app side) |
| LinkedIn                | Community Management product approval (organization actions); org admin roles                                       | LinkedIn developer app + a Company Page the owner administers                           |
| X                       | Developer account in good standing **plus a pay-per-use budget** — every read/search/DM is a cost event             | X developer account, credits, and a hard cap decision (Q2)                              |
| TikTok                  | Business API / partner entitlement for comments and messaging — separate from the Content Posting audit             | TikTok business account; acceptance that inbound may stay assisted-only                 |
| Bluesky                 | None (open protocol); an account + app password/token suffices                                                      | Bluesky account                                                                         |
| Mastodon                | None beyond instance account + scopes granted at authorization                                                      | Account on the target instance                                                          |
| Discord                 | Bot application; Gateway intent approvals (message-content intent is restricted)                                    | Discord application + a server to install it in                                         |
| Telegram                | None beyond bot creation; business-account connection is user-initiated                                             | BotFather bot                                                                           |
| Pinterest               | None known for metrics; comment actions unverified — no owner action until SOI-04 verifies a documented grant       | Pinterest business account (metrics only)                                               |
| Google Business Profile | Business verification + API access approval; verified location ownership                                            | A verified GBP location                                                                 |
| WhatsApp                | WABA creation, business verification, phone-number binding, template approvals; per-message charges                 | WhatsApp Business account + a phone number                                              |

## B. The callback/relay problem (ADR placeholder — no design adopted)

Charter §7 (SOI-01) requires this documented, not solved:

- **Problem.** Webhook providers (Meta above all) require a publicly
  reachable HTTPS callback URL registered against a developer app.
  Renegade's model is per-customer self-hosted installs: each install
  has its own domain when it is a public site, but (a) the developer app
  that owns the webhook is registered by _someone_ — a single
  Renegade-operated app concentrates review, quota, and outage risk and
  implies a routing/relay function; (b) per-install developer apps push
  app-review burden onto every customer; (c) staging/dev installs and
  installs behind non-public hosts cannot receive callbacks at all and
  must rely on polling (which the contracts already support,
  `CONTRACTS.md` §6).
- **Options on the table (undecided):** (1) per-install apps + polling
  fallback — sovereign, heavy per-customer setup; (2) one
  Renegade-operated app per provider with signed tenant routing,
  minimal retention, and outage isolation — the charter permits writing
  this ADR later and forbids introducing the relay now; (3) hybrid —
  polling as the universal baseline, webhooks only where the install's
  own app registration makes them natural.
- **Status:** ADR placeholder only. The decision is owner question Q3
  and gates SOI-02's callback design; SOI-02's polling path is
  designable without it.

## C. Open owner questions

| #   | Question                                                                                                                                                                                                                         | Gates                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Q1  | Licensed listening data: confirm **contract-only** for SOI-07 v1 (no vendor selected or purchased; bounded open-protocol listening only, per the adoption boundary)?                                                             | SOI-07 scope                     |
| Q2  | X API posture: what hard monthly cap (and per-action budget split) authorizes X read/search/DM work? No X inbound starts before the spend ledger exists **and** this is answered.                                                | SOI-03/04 (X), `CONTRACTS.md` §9 |
| Q3  | Meta app strategy: per-install apps, one Renegade-operated app (future relay ADR), or hybrid (§B)?                                                                                                                               | SOI-02 callback design           |
| Q4  | WhatsApp + Google Business Profile: build in the SOI-04 wave, or hold both to the SOI-11 optional track?                                                                                                                         | SOI-04 scope                     |
| Q5  | TikTok inbound: accept assisted-only as the shipped state until/unless Business API entitlement is granted (no build against unverified endpoints)?                                                                              | SOI-04 scope                     |
| Q6  | AI posture for private messages (SOI-08): may inbound private content be sent to an external model provider when an operator configures one, or is private-message AI restricted to local/deterministic paths by default policy? | SOI-08                           |
| Q7  | Analytics phasing: do inbox care metrics (SOI-09) land in the first analytics wave, or after ACQ-01F wires social ingestion — one owner for the shared seams either way?                                                         | SOI-09 vs ACQ-01F sequencing     |

## Owner action checklist (when SOI-02+ begins)

1. Answer Q3 (callback strategy) — SOI-02 cannot freeze its receiver
   design without it. Q2/Q4/Q5 can wait for their tranches.
2. Supply tranche-one accounts (Bluesky, Mastodon, YouTube channel,
   Meta app + Page/IG) when SOI-03 asks — not before; no credentials
   are stored anywhere in SOI-01.
3. Expect app-review clocks (Meta, LinkedIn, TikTok) to be the long
   poles; they run in parallel with build waves and never block the
   verified-local inbox (charter §13).
