# RC4-01 — Security Review Sweep (Worker C)

Base: `main` 364fb0d, worktree `rc4-01-tree`. Code-traced 2026-11-29. Findings only — no fixes made, no product code changed. Public-repo discipline: findings are stated at component level, without exploitation walkthroughs.

## Severity summary

- **RED: 0.** No security/privacy/data-loss/tenant/payment defect was found in the swept surfaces. The tenant boundary, sanction gates, credential encryption, and outbound-fetch boundary are all materially enforced in code.
- **YELLOW: 5** (weaknesses / hardening).
- **DESIGN: 3** (owner decisions).

If a RED is found later in RC4-01, it belongs at the top of this file and at the top of `progress-rc4-01-C.md` immediately.

---

## YELLOW findings

### Y-1 — Public-write rate limits are process-local and partly keyed on spoofable input

- **Evidence:** `src/modules/integrations/rate-limit.ts:1-17` — `consumeApiRateLimit` keeps buckets in an in-process `Map`; its own comment says deployments should apply the same limit at the edge. `src/app/(frontend)/api/subscribers/subscribe/route.ts:8` keys the audience limiter on the first `x-forwarded-for` value; `src/modules/audience/public-rate-limit.ts:5-20` is likewise process-local (8/min/IP for subscribe). `src/app/(frontend)/api/forms/[formId]/route.ts:62` rate-limits forms under a constant `'public'` client key (one shared 120/min bucket per form, not per client).
- **Assessment:** In a multi-process or restarted deployment the limits reset and do not aggregate; where the app is reachable without a trusted proxy overwriting `x-forwarded-for`, the key is caller-controlled. Community member writes are better positioned: they are keyed by member id (`src/modules/community/service.ts:61-66`, 30 writes/min) and comment creation adds a dedicated 5/60s limiter (`src/modules/community/comment-composer.ts:527-538`).
- **Disposition:** Hardening for RC4-01 backlog — document the edge-limit requirement in the operator guide and treat XFF as trusted only behind the configured proxy. Not a defect in single-process deployments as documented.

### Y-2 — Member session lifetime is 30 days with no idle timeout

- **Evidence:** `src/modules/identity/member-identity.ts:13` (`MEMBER_SESSION_TTL_MS = 30 days`); sessions are DB-backed, hashed (`tokenHash` = SHA-256 digest, `:63-65,459`), revocable per-session and in bulk (`:493-571`), and state changes to suspended/deactivated/deleted revoke all sessions (`:584-591,629-631`). `currentMember` re-checks member status on every resolution (`:486-491`).
- **Assessment:** The revocation story is complete; the exposure window is the long absolute lifetime on a stolen cookie. Staff sessions are 8h by contrast (`src/modules/operations/passkey-auth.ts:57`).
- **Disposition:** Hardening — consider a shorter member TTL or an idle window in RC4. Owner-visible tradeoff (member convenience), not a defect.

### Y-3 — Member CSRF cookie is not HttpOnly (by design) — token theft via any future XSS is the residual risk

- **Evidence:** `src/modules/identity/member-identity.ts:176-191` — double-submit pattern: `renegade-member-csrf` cookie is deliberately JS-readable, compared with `timingSafeEqual` against the `x-member-csrf` header. The session cookie itself is HttpOnly (`:97-99`).
- **Assessment:** Standard double-submit; sound as long as output encoding holds. The community HTML sanitizer is the load-bearing control here (comment bodies pass `sanitizeCommentHtml`, `comment-composer.ts:596`).
- **Disposition:** Note only; no action unless an XSS finding appears elsewhere.

### Y-4 — Bootstrap setup token is printed to server logs in plaintext

- **Evidence:** `src/modules/operations/installation.ts:1215-1227` (`announceBootstrapToken`) — the one-time, 15-minute setup token is written to the log as the documented CLI/log fallback path, by design, with the claim-link form riding in a URL fragment (never sent to a server).
- **Assessment:** Anyone with log access during the install window holds a mint-once admin-bootstrap credential. This is an intentional operator handoff (the comment says operator tooling greps for it), and the token is single-use and short-lived.
- **Disposition:** Hardening — operator guidance should call out log handling during install. Not a code defect.

### Y-5 — Forms endpoint's shared rate bucket allows trivial form-level denial of service

- **Evidence:** `src/app/(frontend)/api/forms/[formId]/route.ts:62` — bucket key is the constant `'public'` plus form identity, 120/min shared across all visitors (honeypot filtering exists at `:75` and in `src/modules/audience/service.ts:53`).
- **Assessment:** An unauthenticated caller can exhaust one form's minute budget and block legitimate submissions for that form. Impact is availability of a single form, self-healing every minute.
- **Disposition:** RC4-01 fix candidate (key the bucket per client like the subscribe route does). Low severity.

## DESIGN findings (owner decisions)

### D-1 — Posting-standing enforcement flip

Covered in full in `rc401-standing-map.md` (gaps G-03/G-05). The decided Model C is not enforced; `postingStandingDecision` hard-codes `enforcementEnabled: false` pending the owner's flip. Security-relevant because of G-11 (un-reportable never-joined posters).

### D-2 — `restricted` member status has three inconsistent meanings

Covered in `rc401-standing-map.md` (G-10): sign-in allows it, groups allow it, the community policy layer treats it as suspension for all actions including reads.

### D-3 — Encryption-key multiplicity

Provider credentials are encrypted at rest with AES-256-GCM everywhere checked, but under **four different env keys**: `RENEGADE_ENCRYPTION_KEY` (social, `src/modules/social/security.ts:17-35`; POD fallback chain `src/modules/commerce/pod-connection.ts:56-68`), `AI_CREDENTIAL_KEY_BASE64URL`/keyring (AI, `src/modules/ai/connections.ts:23-88` — the only one with rotation support), `LIVE_DESTINATION_ENCRYPTION_KEY` (`src/modules/live-media/destination-credentials.ts:10-13`), and the extensions keyring (`src/modules/extensions/connection-runtime.ts:28-76`). All fail closed in production when unset; all share a documented dev-only fallback key outside production. Owner/operator decision: accept the sprawl (document each in the operator guide) or consolidate in RC4. No plaintext credential storage was found.

---

## Surfaces reviewed and found sound

### Auth / session

- **Staff passkey:** WebAuthn via SimpleWebAuthn; RP ID and expected origin are always derived from the configured app URL (`src/modules/operations/installation.ts:386-391,743-748,818-823,1007-1008`), so credentials cannot be replayed across origins. Local password strategy is **disabled** (`src/collections/Users.ts:32-40`, `disableLocalStrategy: true`); the only strategy is the passkey strategy.
- **Staff session cookie `renegade-passkey`:** HS256 JWT (8h) carrying a server-side session id; every authentication re-checks `admin_sessions` for revocation/expiry (`src/modules/operations/passkey-auth.ts:8-46`), logout revokes (`:120-138`), user deletion revokes all sessions (`src/collections/Users.ts:44-68`). Cookie: `HttpOnly; SameSite=Lax; Path=/`, `Secure` from config (`passkey-auth.ts:140-146`; `secureCookies` derived from app URL protocol, `src/modules/core/config.ts:217-233`).
- **Admin origin/CSRF:** `src/proxy.ts:7-15` applies `trustedAdminMutationOrigin` (`src/modules/operations/request-origin.ts:5-19`) to every route: unsafe requests bearing the admin cookie must present a same-origin Origin/Referer (with a Sec-Fetch-Site fallback). Admin auth attempts are DB-rate-limited (`installation.ts:933-952`); recovery codes are single-use compare-and-set (`:884-899`).
- **Member magic link:** 15-minute TTL (`member-identity.ts:12`), token stored SHA-256-hashed, single-use via DB compare-and-set (`:68-87`), issuance is enumeration-safe (always "accepted", 60s re-issue suppression, `:226-269`), consumption is transaction-locked per email (`:271-325`), registration policy (open/invite/approval/disabled) is per-site (`:193-224`). Member session cookie `renegade-member`: HttpOnly, SameSite=Lax, Secure from config (`:97-99`). Member passkeys bind challenges to single-use hashed tokens with 5-minute TTL (`src/modules/identity/member-passkey.ts:40-60`; `PASSKEY_CHALLENGE_TTL_MS`).
- **Password storage:** none — there are no passwords anywhere in the identity system to store.

### Secret storage / logging

- All provider credential stores checked encrypt with AES-256-GCM with random IVs and fail closed in production without a key (social `security.ts`, POD `pod-connection.ts:70-100`, AI `connections.ts` keyring with rotation, live destinations, extensions runtime). POD projections expose only a redacted prefix/suffix form (`pod-connection.ts:45-54`).
- Log-leak grep over `src/modules` for tokens/secrets/api keys in console calls: the only hit is the intentional bootstrap-token announcement (Y-4). Error paths in the passkey strategy log the error object, not credential material (`passkey-auth.ts:42-44`).

### SSRF surface

- A single hardened boundary exists and is used by every user-influenced fetch checked: `src/modules/core/external-boundary.ts` — `assertSafeOutboundUrl` (HTTPS-only by default, no URL credentials, localhost/private-IP rejection, **DNS resolution checked before fetch**), `safeFetch` (manual redirects, max 3, each hop re-validated, cross-origin redirects refused, **socket-level DNS pinning via a validating lookup** closing the rebinding gap, 2 MB / 15 s bounds, content-type allowlists).
- Consumers verified: outbound webhooks (`src/modules/integrations/webhooks.ts:35,60-79` — plus an origin allowlist from `WEBHOOK_ALLOWED_ORIGINS`), federation/ActivityPub (`src/modules/social/activitypub.ts`; `src/modules/network/safe-fetch.ts:5-25` wraps the boundary for remote JSON), cross-install links (`src/modules/network/renegade-link.ts`), podcast media import (`src/modules/podcast-studio/import-media.ts`), legacy-migration media (`src/modules/portability/legacy-migration/media.ts`), AI providers (`src/modules/ai/gateway.ts:401-472` via `safeFetch`, with per-provider endpoint validation at `:368-391` — Ollama pinned to loopback HTTP, everything else HTTPS-only, no credentials/query in endpoint), enterprise IdP discovery (`src/modules/identity/enterprise-idp.ts`), media publishing and discovery audit.
- Raw `fetch` call sites that bypass the boundary were each traced to a **non-user-controlled destination**: fixed provider API bases (12 social adapters, Postmark `src/modules/email/postmark.ts:39`), operator-configured endpoints (S3 storage `src/modules/media/storage.ts:415`, transcription HTTP provider from env config with `redirect: 'error'`, `src/modules/media/tasks.ts:635`; BTCPay server URL from the operator's own connection config, `src/modules/commerce/adapters.ts:704-705`), self-fetches of the site's own app URL (feed health, theme render preflight — both staff-gated), and browser-side relative fetches. **No user-supplied URL reaches a raw fetch.**
- oEmbed (`src/app/(frontend)/api/oembed/route.ts`) never fetches the submitted URL; it only parses a slug from it.
- Live-stream destinations: endpoint allowlist from env plus RTMPS-only and private-address rejection for non-fixture targets (`src/modules/live-media/destination-credentials.ts:15-45`).
- Inbound federation: HTTP signatures verified (`src/modules/social/activitypub.ts:130-160`). Inbound commerce webhooks: HMAC verified with `timingSafeEqual` (`src/modules/commerce/payment-provider.ts:445-448,590`), and inbound webhook routes have a pre-auth flood limiter (300/min/route default, `rate-limit.ts:25-52`).

### Provider egress inventory (what leaves the box, gated by what)

| Module                                                                                                                            | Destination                                                                                                         | Data                                                   | Gate                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Social adapters (12: X, Facebook, Instagram, Threads, LinkedIn, Pinterest, TikTok, Telegram, Discord, Bluesky, Mastodon, YouTube) | Provider APIs (Mastodon: the account's own instance)                                                                | Post content, media; OAuth tokens (encrypted at rest)  | Per-site account connection by an operator; dispatch only for queued posts                                                           |
| AI gateway                                                                                                                        | Operator-configured provider endpoint (OpenAI-compatible / Anthropic-class / Ollama loopback)                       | Prompts built from the operator's own content; API key | Per-site AI connection with encrypted credential; endpoint validation (above); proposals return for human review, never auto-applied |
| Email                                                                                                                             | Postmark API or operator SMTP                                                                                       | Message content, recipient addresses                   | Site email configuration; outbox with provider-pause controls (`src/modules/email/outbox.ts:127-198`)                                |
| POD                                                                                                                               | Printful-class provider APIs                                                                                        | Order/fulfillment data, store API key (encrypted)      | Per-site/space connection record, operator-created                                                                                   |
| Commerce                                                                                                                          | Stripe-class processors, BTCPay (operator's server)                                                                 | Checkout/payment data                                  | Per-site payment connection; webhook HMAC both directions                                                                            |
| Live media                                                                                                                        | Allowlisted RTMP(S) ingest endpoints                                                                                | Stream key (encrypted at rest), media                  | Env endpoint allowlist + per-destination credential                                                                                  |
| Federation / network                                                                                                              | Remote instances chosen by follow/link actions                                                                      | Public actor documents, signed activities              | HTTP signatures; remote fetches through the SSRF boundary                                                                            |
| Telecom                                                                                                                           | Configured provider                                                                                                 | Message/call data                                      | Operator configuration; simulation mode exists                                                                                       |
| Analytics                                                                                                                         | **None found** — first-party only; consent is a signed first-party cookie (`src/modules/analytics/privacy.ts:6-45`) | —                                                      | Consent manager in-product                                                                                                           |

No analytics/tracker egress to third parties was found. No module phones home by default; every egress row requires an operator-configured connection or an explicit member/operator action.

### Abuse throttles present

- Member auth (magic-link/passkey/login): process-local limiter keyed by IP/email hash (`member-identity.ts:168-171`) plus magic-link re-issue suppression.
- Admin auth: durable DB limiter (`installation.ts:933-952`).
- Community writes: per-member 30/min (`service.ts:61-66`); comments 5/60s + idempotency keys required (`comment-composer.ts:461-538`); inbound webhooks 300/min/route pre-auth.
- Public audience writes: subscribe 8/min/IP; forms honeypot + shared bucket (Y-5).
- Setup/install: bootstrap token single-use, 15-minute expiry.
