# 01 — Provider Capability Record

**Program:** CSI — Community Sovereignty & Universal Distribution (CSI-00)
**Pass:** CSI-03 — provider capability verification + honest assisted sharing
**Date:** 2026-12-14
**Supersedes:** the provider classification table in the CSI-00 baseline audit
(`00-BASELINE-AND-GAP-AUDIT.md`, audited at main `d793c70a`).

## Reading rules

- **Transport class** is what the production resolver
  (`src/modules/social/provider-runtime.ts`, `socialProviderFor`) actually
  dispatches through today — not what adapter code exists in the tree.
- **Verification route** is the identity check CSI-03 runs before a
  connection may be marked `healthy`
  (`src/modules/social/credential-verification.ts`).
- **Nothing in this record is live-verified.** No real provider
  credentials exist in this environment. Every verification route is
  proven against stubbed fetch in
  `tests/unit/csi03-credential-verification.test.ts`; every reconcile
  claim is proven the same way, and the resolver promotion below is
  proven in `tests/unit/csi03-resolver-promotion.test.ts` plus the
  CSI-03 integration suite. "Documented + code-proven" is the
  strongest claim this record makes. What remains owner-gated is not
  code — it is the platform approvals and accounts listed per network
  under "What flips it live"; those are the owner's legs (Meta app
  review, TikTok Direct Post audit, X developer access).

## The resolver rule (owner scope update, 2026-12-14)

The original CSI-03 brief kept the six coded networks
(Facebook, Instagram, Threads, LinkedIn, X, TikTok) on manual
handoff unconditionally. The owner widened the scope the same day
("Well fix it", 2026-12-14 15:16 CT): a connection that passes
CSI-03 credential verification is now attempted **live** through its
adapter, and manual handoff is strictly the fallback. The resolver
promotes a declared-handoff network to its coded adapter only when
the connection evidence shows both:

- credential health `healthy` (or `expiring` inside its validity
  window) — health that only a passed verification grants, and
- credential material that actually resolves (a decryptable
  envelope; named references resolve only for Bluesky today).

Fallbacks, all honest: no connection, unverified or failed health,
or unresolvable credentials → the item parks as manual handoff
exactly as before. A provider rejection of the credential **at send
time** (HTTP 401/403, surfaced by the adapters as
`authentication`/`reconnect-required`) degrades the item back to
manual handoff in the same settle, corrects the account's health to
`revoked` so later items take the handoff path directly, keeps the
failed attempt on record, and creates no receipt. Content-level
rejections and transient failures keep the ordinary failed/retry
paths — they block honestly rather than dressing up as handoffs.
YouTube is unchanged: its gate is installation-level authorization,
not per-connection promotion. ActivityPub never promotes (no remote
transport exists).

## Health semantics (CSI-03)

A connection's `credentialHealth` is now earned, never assumed:

| Verification outcome | Stored health    | Meaning                                                                                                      |
| -------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `verified`           | `healthy`        | The provider's identity endpoint confirmed the credential. `lastVerifiedAt` is written only here.            |
| `rejected`           | `revoked`        | The provider refused the credential (401/403, refused grant, provider error body).                           |
| `unverifiable`       | `unverified`     | No route exists, the provider was unreachable, or local configuration is missing. The state says so plainly. |
| `not-configured`     | `not-configured` | No usable credential material was supplied.                                                                  |

Before CSI-03, non-Bluesky credentials and resolved references were
marked `healthy` with no provider call at all, and `test` defaulted
to healthy (baseline audit finding). The dispatch gate
(`canConnect`) accepts only `healthy`/`expiring`, so an `unverified`
account cannot dispatch — the honest state is also the safe one.

## Per-network record

| Network     | Transport class (production)                                                                                                                           | Verification route                                                                                                                  | Reconcile                                                                                                   | Handoff behavior                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| bluesky     | Live API — runtime inline adapter (see note B)                                                                                                         | `POST {service}/xrpc/com.atproto.server.createSession`                                                                              | Yes — deterministic record key + `getRecord` pre-check                                                      | —                                                                                         |
| mastodon    | Live API — `adapters/mastodon.ts` via the adapter registry                                                                                             | `GET {instance}/api/v1/accounts/verify_credentials`                                                                                 | Yes — **added in CSI-03** (see note M)                                                                      | —                                                                                         |
| youtube     | Live API — `adapters/youtube.ts`, only when the installation enables YouTube publishing; otherwise manual handoff                                      | Refresh grant `POST oauth2.googleapis.com/token`, then `GET youtube/v3/channels?part=id,snippet&mine=true`                          | Yes — recorded video ID, else exact title+description match among recent uploads inside the schedule window | Parks as manual handoff when publishing is not enabled                                    |
| discord     | Live API — `adapters/discord.ts` via the adapter registry                                                                                              | `GET discord.com/api/v10/users/@me` (Bot authorization)                                                                             | No adapter reconcile; uncertain items quarantine and recovery settles them unknown with resend disabled     | —                                                                                         |
| telegram    | Live API — `adapters/telegram.ts` via the adapter registry                                                                                             | `GET api.telegram.org/bot<token>/getMe`                                                                                             | No adapter reconcile; same quarantine rule as discord                                                       | —                                                                                         |
| pinterest   | Live API — `adapters/pinterest.ts` via the adapter registry                                                                                            | `GET api.pinterest.com/v5/user_account`                                                                                             | No adapter reconcile; same quarantine rule as discord                                                       | —                                                                                         |
| x           | Live API — `adapters/x.ts` **when the connection is verified**; manual handoff otherwise                                                               | `GET api.twitter.com/2/users/me`                                                                                                    | n/a — send-time credential rejection degrades to handoff (see the resolver rule)                            | Fallback only: no/unverified/failed connection, or a send-time credential rejection       |
| threads     | Live API — `adapters/threads.ts` **when the connection is verified**; manual handoff otherwise                                                         | `GET graph.threads.net/v1.0/me`                                                                                                     | n/a — same degradation rule as x                                                                            | Fallback only, same rule as x                                                             |
| facebook    | Live API — `adapters/facebook.ts` **when the connection is verified**; manual handoff otherwise                                                        | `GET graph.facebook.com/v20.0/me?fields=id,name`                                                                                    | n/a — same degradation rule as x                                                                            | Fallback only, same rule as x. Facebook Groups are assisted-only in all cases (audit C-7) |
| instagram   | Live API — `adapters/instagram.ts` **when the connection is verified**; manual handoff otherwise (publishing is media-first: items need an attachment) | `GET graph.facebook.com/v20.0/{igUserId}` when the IG id is stored, else `/v20.0/me`                                                | n/a — same degradation rule as x                                                                            | Fallback only, same rule as x                                                             |
| linkedin    | Live API — `adapters/linkedin.ts` **when the connection is verified**; manual handoff otherwise                                                        | `GET api.linkedin.com/v2/userinfo` (OIDC; identity is `sub`)                                                                        | n/a — same degradation rule as x                                                                            | Fallback only, same rule as x                                                             |
| tiktok      | Live API — `adapters/tiktok.ts` **when the connection is verified**; manual handoff otherwise (publishing requires a video attachment)                 | `GET open.tiktokapis.com/v2/user/info/` — TikTok reports token failure inside an HTTP 200 `error.code`; the verifier reads the body | n/a — see the TikTok note below                                                                             | Fallback only; send-time auth failure blocks honestly rather than degrading (TikTok note) |
| activitypub | Unavailable — the resolver returns an `unavailable` provider; the actor is local and nothing is dispatched remotely                                    | **No route exists.** A remote credential is not a thing this transport has; connections record `unverified` with that reason stated | n/a                                                                                                         | n/a                                                                                       |
| manual      | Manual by definition                                                                                                                                   | No credentials exist to verify; outcome `not-configured`                                                                            | n/a                                                                                                         | Is the handoff                                                                            |

### Note B — which Bluesky implementation production uses

Two Bluesky implementations exist (baseline audit). **Production
dispatch and reconcile run through the inline adapter inside
`provider-runtime.ts`** (session via `createSession`, deterministic
record key `sha256(idempotencyKey)[0:32]`, `getRecord` pre-check,
all through the guarded `socialFetch`). The `adapters/bluesky.ts`
class is not what the resolver returns. Before CSI-03 the accounts
route borrowed the _class's_ `createSession` for its check while
every other network skipped verification entirely; CSI-03's
verifier mirrors the runtime transport (same endpoint, same
credential fields, same guarded fetch) so the health a connection
earns is the health of the path that will actually send.

### Note M — Mastodon reconciliation (CSI-03, A08)

Mastodon publish already sent an `Idempotency-Key`, but the adapter
had no `reconcile`, so a timeout-after-send could not settle from
provider truth. CSI-03 adds read-only reconcile to
`adapters/mastodon.ts`, following the YouTube pattern:

1. If the interrupted attempt recorded a provider ID
   (`context.recoveryRemoteId`), fetch `GET /api/v1/statuses/{id}`
   and settle only on an exact content match.
2. Otherwise corroborate: `verify_credentials` for the account's own
   ID, then its recent statuses; settle only on **exactly one**
   exact-content match inside the schedule window (posted no earlier
   than 24h before the scheduled time). Zero matches — or two, which
   evergreen series make legitimate — stay quarantined as `unknown`.

Reconcile issues GETs only. Across every wired transport the rule is
now uniform: a timeout-after-send enters reconciliation, and no path
blind-resends (the executor already refused retries for
`remoteOutcome: 'unknown'` items; Mastodon items can now actually
settle).

## What flips it live (owner-supplied, per network)

The code path is built: the moment a connection verifies, the
resolver promotes it. What stands between today's stub-proven state
and a real first delivery is, per network, an account or approval
only the owner can supply — no code in this pass can substitute:

- **Facebook / Instagram / Threads (Meta):** a Meta developer app
  that has passed Meta app review for the publishing permissions,
  plus the owner's own Page / Instagram professional / Threads
  account connected with a token from that app. Groups stay
  assisted-only regardless (audit C-7).
- **X:** an X developer account in good standing with API access
  (pay-per-use credits) and a user access token carrying write
  permission for the owner's account.
- **LinkedIn:** a LinkedIn developer app approved for the posting
  (Community Management) product, plus the owner's member
  authorization (`w_member_social`).
- **TikTok:** a TikTok developer app whose Content Posting API
  access has passed TikTok's Direct Post audit, plus the creator's
  own authorization. Until the audit passes, TikTok's own rules cap
  posting at private visibility — the adapter does not hide that.
- **YouTube:** unchanged gate — the installation's Google OAuth
  configuration plus `CREATOR_YOUTUBE_AUTHORIZED` (the owner's
  existing two-install unblock session covers this).
- **Bluesky / Mastodon / Discord / Telegram / Pinterest:** no
  platform approval exists to obtain; an account and its credential
  are sufficient, and verification promotes them today.

### TikTok note

TikTok's publish-init throws unstructured errors, so a send-time
auth rejection there surfaces through the adapter's generic failure
path (the item blocks honestly after the ordinary retry policy)
instead of the handoff degradation the other five promoted networks
get. No receipt is ever fabricated on that path; structuring
TikTok's init errors is a named follow-up, not a silent gap.

## Assisted-sharing honesty (A03)

For every manual-handoff destination the queue item parks in the
`manual-handoff` state carrying the prepared copy, assets and the
canonical link (`handoff.text`, `handoff.linkUrl`,
`handoff.canonicalUrl`, attachments). CSI-03 closed the one place a
manual completion could be recorded as a provider-verified receipt:

- `external-posts` rows now carry `deliveryMethod`
  (`provider-api` | `manual-handoff`, migration
  `20261214_160000_csi03_provider_verification`). The executor's
  publish settle writes `provider-api` explicitly; an operator's
  handoff completion writes `manual-handoff`.
- The handoff completion stamp on the queue item carries
  `deliveryMethod: 'manual-handoff'` and
  `verification: 'operator-reported'`.
- No publish-attempt row is created for a handoff completion.
- The operator surface already labelled this honestly
  (SocialCommandCenter: "Separate operator delivery; no native
  delivery claim") — the data model now matches the label.

## Sources

Code opened in this pass (2026-12-14): `provider-runtime.ts`,
`tasks.ts`, `adapters/{bluesky,mastodon,youtube,discord,telegram,pinterest}.ts`,
`collections/Social.ts`, the accounts admin route,
`creator-studio/youtube-metadata.ts`.

Official documentation fetched 2026-12-14:

- Mastodon `verify_credentials` — docs.joinmastodon.org/methods/accounts
  (GET, Bearer user token, returns the CredentialAccount; 401 on an
  invalid token).
- Telegram `getMe` — core.telegram.org/bots/api
  (`https://api.telegram.org/bot<token>/getMe` returns the bot User).
- Discord `GET /users/@me` with Bot authorization — official Discord
  developer documentation.
- Bluesky `createSession` — the AT Protocol lexicon page on
  docs.bsky.app (the page body did not render in this environment;
  the route is corroborated by the runtime adapter's own session
  code, which is the production path per note B).

All other verification endpoints are cited to the in-repo adapter
code that already targets them; per the reading rules above, that is
documentation-level support, not credential-backed verification.
