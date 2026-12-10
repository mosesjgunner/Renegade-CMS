# V1-HARD-05 — BASELINE (attack-surface state at `3c95155`, verified by inspection)

Read-only inventory. No suites run, no code changed. Verdicts are
CONFIRMED / CORRECTED / REFUTED against the inherited claims in the
lane brief; new findings are numbered F-1… with severities.

## 1. HF-01 — spoofable rate-limiter key (P2) — CONFIRMED

- `src/app/(frontend)/api/community/directory/route.ts:24`:
  `const key = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'`,
  fed to `consumeApiRateLimit(\`community-directory:${key}\`, false)`at :25 (the process-local facility in`src/modules/integrations/rate-limit.ts:5`). Exactly as HARD-00
recorded (`HARD-00/RESULT.md:70`). In direct mode any caller
rotates fake first entries to mint fresh buckets, or names a
victim's address to burn their quota. Impact is bounded: the
route is a public read with strict query validation (:13-23) and
`cache-control: private, no-store` responses.
- The converted pattern: `audienceClientKey(headers, env)`
  (`src/modules/audience/public-rate-limit.ts:47-62`). Semantics:
  unless `PROXY_MODE === 'trusted'` it returns the shared
  `'unknown'` bucket (fail-closed, stricter); in trusted mode it
  takes the entry `TRUSTED_PROXY_HOPS` (clamped 1..3) from the
  **end** of the chain, and returns `'unknown'` when the chain is
  shorter than the declared hops. Doc comment at :22-46 states the
  contract; it matches `docs/operations/reverse-proxy.md` posture
  enforced by `modules/operations/https-diagnosis.ts`.
- Existing coverage of the converted pattern:
  `tests/unit/rc407-public-rate-limit-key.test.ts` (direct-mode
  spoof rotation, trusted hop position, short-chain fail-closed,
  malformed hop clamp). Converted call sites on this tree:
  `api/forms/[formId]/route.ts:66-72` (comment + call),
  `api/member-auth/magic-link/request/route.ts:17`,
  `api/member-auth/passkey/login/options/route.ts:12`,
  `api/subscribers/subscribe|preferences`, and the ActivityPub
  inbox (`ap/actors/[handle]/inbox/route.ts:31-34`, both the
  per-minute quota and the invalid-signature quota).

### XFF / x-real-ip sweep (whole `src/`)

| Hit                                                                                                                                                               | Verdict                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `api/community/directory/route.ts:24`                                                                                                                             | **Live remainder (HF-01)** — the only limiter/trust keying on a raw forwarded header                                    |
| `modules/audience/public-rate-limit.ts:52`                                                                                                                        | The helper itself — safe use                                                                                            |
| `modules/operations/https-diagnosis.ts:340-428`                                                                                                                   | Diagnostic only: compares observed headers against the declared proxy posture; makes no trust/limit decision — safe use |
| `ap/…/inbox/route.ts:31`, `api/forms/[formId]/route.ts:66`, `api/member-auth/magic-link/request/route.ts:17`, `api/member-auth/passkey/login/options/route.ts:12` | Comments documenting the conversion; code uses `audienceClientKey` — safe                                               |
| `x-real-ip`                                                                                                                                                       | **No hits anywhere in `src/`**                                                                                          |

## 2. HC-15 — webhook authenticity sweep

Every inbound receiver found (routes + the extension-connection
library receiver). All HMAC comparisons checked are
constant-time.

| Receiver                                                                                                                                                               | Scheme                                                                                                                                                                                                       | Constant-time                                                            | Fail-closed unconfigured                                                                                                                                                                                            | Replay protection                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `api/commerce/webhooks/[provider]` → adapters in `modules/commerce/payment-provider.ts` (`normalizeSignedWebhook` :444ff, `normalizeSignedSubscriptionWebhook` :589ff) | HMAC-SHA256 hex over raw body, per-merchant secret                                                                                                                                                           | Yes (:448, :593, `timingSafeEqual` after length check)                   | Yes — no secret ⇒ no adapter ⇒ 401 at route :418                                                                                                                                                                    | Yes — inbox row keyed `provider:<p>:<providerEventId>`; duplicate returns `{received:true, replay:true}` (route :66-73, :427ff) |
| `api/commerce/pod/webhook` → `adapter.verifyWebhook` (`pod-real-provider.ts:494`, `pod-printify.ts:286`, `pod-emulator.ts:591`)                                        | HMAC-SHA256, secret from the stored connection                                                                                                                                                               | Yes                                                                      | Yes — disabled connection 403 (route :44-45); bad signature 401 (:76-78)                                                                                                                                            | Partial — job processing dedupes on `providerEventId` (route :129); no timestamp window                                         |
| `api/email/webhook` → `verifyEmailWebhookSignature` (`audience/contracts.ts:314ff`)                                                                                    | HMAC-SHA256 base64url over raw body                                                                                                                                                                          | Yes (:259/:314 pattern, length + `timingSafeEqual`)                      | Yes — `if (!secret) return false`                                                                                                                                                                                   | Event-key dedupe in processing (cf. postmark route :158ff)                                                                      |
| `api/email/webhook/postmark`                                                                                                                                           | HTTP Basic credential vs configured account/audience secrets (Postmark sends no HMAC — documented at route :13-15)                                                                                           | Yes — `secretMatches` hashes + `timingSafeEqual` (:39-42)                | Yes — no boundary match ⇒ 401 (:67); boundary/site mismatch 403 (:93)                                                                                                                                               | `providerEventKey` dedupe (:158ff)                                                                                              |
| `api/telecom/webhook/[provider]` (HARD-03)                                                                                                                             | Twilio: `verifyTwilioSignature` (HMAC-SHA1 over URL+sorted params, `telecom/inbound-webhook.ts:60` `timingSafeEqual`); httpSMS: `x-api-key` vs stored key, `timingSafeStringEqual` (inbound-webhook.ts:56ff) | Yes                                                                      | Yes — missing token/key ⇒ **503** before any parsing (route :52-56, :72-76); flood-shed limiter runs first (:38ff)                                                                                                  | Idempotency via the inbound processor's message handling; no signature timestamp (provider schemes have none)                   |
| ActivityPub inbox `ap/actors/[handle]`                                                                                                                                 | HTTP Signatures verified against the remote actor's pinned key (`social/activitypub.ts:137`, runtime :50ff); actor document fetched via `fetchRemoteJson` (safeFetch) with key pinning                       | n/a (RSA/ed25519 verify)                                                 | Yes — networking disabled or unknown actor ⇒ 404; verify failure ⇒ 401                                                                                                                                              | Yes — `recordInbound` dedupe key; duplicate ⇒ 202 no-op; failed processing releases the key so a legit retry is not burned      |
| Localization (`modules/editorial/localization/webhooks.ts`)                                                                                                            | HMAC-SHA256 `t=<ts>,v1=<hex>` over `${ts}.${payload}`, 300 s tolerance (:10, :124-138)                                                                                                                       | **Yes — HF-10 fix present** (below)                                      | Verifier returns invalid on malformed/expired; **note:** no production route consumes inbound localization callbacks on this tree — the verifier's callers are tests only; the engine is the outbound/dispatch side | Timestamp window (300 s) is the replay bound                                                                                    |
| Generic integrations (`modules/integrations/service.ts:95ff verifyWebhookSignature`)                                                                                   | HMAC-SHA256 `sha256=<hex>`                                                                                                                                                                                   | Yes (:99)                                                                | Secret required by construction                                                                                                                                                                                     | Outbound signing + endpoint challenge (`integrations/webhooks.ts:107`, digest `timingSafeEqual`)                                |
| Extension connections (`modules/extensions/connection-runtime.ts:226ff receiveWebhook`)                                                                                | Per-definition `verify(raw, signature, headers)`; body size pre-check at :233                                                                                                                                | Definition-supplied; the built-in definitions use the HMAC helpers above | Yes — missing/invalid signature rejected at :239-240                                                                                                                                                                | Receipt persisted via `WebhookStore` before processing                                                                          |
| `api/creator-studio/external-video/callback`                                                                                                                           | Signed state proof                                                                                                                                                                                           | Yes (:54, `timingSafeEqual` on state + proof)                            | Yes                                                                                                                                                                                                                 | State-bound (single-use proof)                                                                                                  |
| `api/commerce/affiliate/conversions`                                                                                                                                   | HMAC over body                                                                                                                                                                                               | Yes (:31)                                                                | Yes                                                                                                                                                                                                                 | Conversion idempotency in the affiliate service                                                                                 |

**HF-10 fix — CONFIRMED present on this tree.** (a) The `===`
compare is gone: `localization/webhooks.ts:140-148` hashes both
sides to fixed-length SHA-256 digests and compares with
`timingSafeEqual`. (b) The rotate route no longer echoes secrets:
`api/admin/webhooks/route.ts:62-76` returns
`publicSubscription(rotated)`, which strips
`primarySecret`/`secondarySecret` and reports only
`hasPrimarySecret`/`hasSecondarySecret` booleans
(`localization/webhooks.ts:194-205`), with the comment "Never
return plaintext signing secrets" at route :74.

No social-provider inbound webhook receiver exists (social is
outbound dispatch + OAuth-style connect only) — nothing to verify
there. SSO callback (`api/auth/sso/callback`) is an OIDC flow, not
a webhook; its fetches go through `safeFetch` with
`allowPrivate: true` explicitly scoped to enterprise IdP config
(`identity/enterprise-idp.ts:228`) — operator-configured IdP only.

## 3. SSRF surface

**A shared helper exists and is strong:**
`src/modules/core/external-boundary.ts` —
`assertSafeOutboundUrl` (:95ff: HTTPS-only by default, no embedded
credentials, literal private/loopback/link-local/CGNAT/metadata
blocking via `isPrivateAddress` :16ff, full DNS resolution with
**every** resolved address checked) and `safeFetch` (:122ff:
manual redirects, **each hop re-validated and cross-origin
redirects refused** :187-195, response size cap 2 MB default,
15 s timeout, content-type allowlist support). DNS rebinding is
closed at the socket: the undici `Agent` uses `safeSocketLookup`
(:71ff), which re-resolves and re-checks the addresses the
connection actually uses (:151-158 comment + code).

Consumers (all guarded): AI gateway incl. operator-settable
provider base URLs (`ai/gateway.ts:458,490,529`), podcast
enclosure/media migration import (`podcast-studio/import-media.ts:197`),
federation (`network/safe-fetch.ts fetchRemoteJson` →
activitypub runtime, `network/tasks.ts:108`, `network/renegade-link.ts:580`),
Renegade ID verify (`identity/renegade-id.ts:642`, `maxRedirects: 0`),
integration webhook delivery (`integrations/webhooks.ts:35`),
media publishing/feed inspection (`media/publishing.ts:392`),
transcript/synthetic-dub provider calls, SSO discovery (above).

**Weaker remainders:**

- **F-2 (P3) — open-media remote download bypasses the guard.**
  `media/open-media.ts:71` `defaultFetch = (url, init) => fetch(url, init)`;
  `fetchOpenMediaBytes` (:296ff) follows up to 3 redirects
  manually with **no destination validation at any hop** — no
  private/loopback/metadata blocking, no DNS check. The URL comes
  from Openverse/Wikimedia API results (`directUrl`, :186/:222)
  selected by a staff user in the import UI. Mitigations present:
  staff-authenticated flow, 25 MB cap enforced on Content-Length
  **and** while streaming (:337ff), image/\* content-type check,
  and the persisted bytes pass the same magic-byte funnel as
  uploads (:16, :423 comments). Residual: a poisoned provider
  result (or a redirect from a benign host) can make the server
  issue GETs to internal addresses and learn status/timing; bytes
  are only kept if they sniff as an allowed image.
- **F-3 (P3) — social adapters use a string-only guard + raw
  fetch.** `social/security.ts:116ff validateOutboundUrl` checks
  protocol, embedded credentials, and the **literal hostname**
  (loopback names, 169.254.169.254, RFC1918/CGNAT/link-local
  literal IPs, IPv6 ULA/link-local prefixes :156-215). It never
  resolves DNS, so a public hostname resolving to a private
  address passes; and the adapters call global `fetch` (default
  redirect following, no per-hop re-validation) — e.g.
  `adapters/mastodon.ts:193ff,214`, facebook/instagram/linkedin/
  pinterest/telegram/threads/tiktok passim. Only bluesky/discord
  route through `socialFetch`
  (`social/dispatch-boundary.ts:40-42`), which adds
  `redirect: 'error'` but the same string-only check. Exposure is
  operator-shaped: endpoints are fixed provider APIs except the
  **operator-supplied Mastodon instance URL**
  (`adapters/mastodon.ts:96-104`, from account credentials/
  settings) — an operator (or a compromised staff account) can
  point it at a rebinding hostname. Telegram's base URL is
  similarly credential-shaped (:202 check exists, string-only).
- Fixed-destination raw fetches reviewed and accepted as safe
  uses: podcast feed-health fetches **its own** feed URL built
  from `loadConfig().appUrl` (`api/podcasts/[slug]/feed-health/route.ts:50`,
  staff + site-access gated); theme render preflight fetches its
  own public origin with paths constrained to `/`-prefixed,
  non-`//` values (`api/admin/themes/route.ts:161`); IPFS
  transport calls the operator-configured local node endpoint
  (`provenance/ipfs/transport.ts:9`, `redirect: 'error'`);
  live-media `providerFetch` (`live-media/provider.ts:70ff`,
  `redirect: 'error'`, 4.5 s timeout) targets configured provider
  endpoints; BTCPay/POD provider clients call their configured
  merchant base URLs with injected fetch. These are
  configuration-trust, not attacker-shaped, surfaces.

## 4. Uploads & archives

- **Content-type validation is by content, not declaration.**
  `media/storage.ts:87ff inspectMedia`: magic-byte allowlist
  (PNG/JPEG/GIF/WebP/PDF/MP3/WAV/OGG/MP4/VTT + a parsed SVG path);
  "headers and extensions are never trusted" (:87). Applied in
  the upload workflow (`media/workflow.ts:225,551`) and the
  open-media persist funnel. SVG is served under sandboxed CSP
  (see §5).
- **Size limits.** Workflow cap `config.storage.maxUploadBytes`
  (`workflow.ts:221`); `api/media/upload/route.ts:15-17`
  pre-checks the **declared** Content-Length (+1 MB multipart
  slack) but then buffers via `file.arrayBuffer()` — actual-byte
  enforcement happens after full buffering (**F-7, P3**). The
  studio paths do it properly: `media/upload-staging.ts:126ff
readBoundedUploadBody` rejects bad/oversized declared lengths
  and content-encoding up front and streams with a hard cap
  (413), used by studio-upload and media-edit-stills.
- **Path containment.** Stored media is keyed by generated
  storage keys (`mediaStorageKey`), served only through
  `media/[id]` after policy checks — no user-controlled
  filesystem path is read or written on the upload/serve path.
  Theme discovery canonicalizes with `realpath`
  (`presentation/packages.ts:155ff`) and rejects non-conforming
  directory names (:168).
- **Archives.** No in-app archive extraction exists (see
  SCOPE). The restore CLI validates manifest + checksums and
  archive listings before extraction into an isolated target
  (`scripts/operational-restore.ts:53-73`).
- **Theme packages / import manifests.** `validatePackage`
  (`presentation/packages.ts:35ff`): closed key set, semver +
  compatibility-range checks, token validation, asset entries
  restricted to `assets/<name>.(png|jpg|webp|woff2)` with sha256
  (:69-77), template/component ids must exist in the renderer
  manifest. Presentation import runs `validatePresentationImport`
  before any write (`api/presentation/import/route.ts:67-84`).

## 5. Rich text, output encoding, CSP, CSRF, cookies, origin

- **Authored HTML path:** there is no HTML sanitizer on the
  editorial path because there is no HTML: `SafeRichText`
  (`editorial/RichText.tsx:46ff`) renders Lexical JSON through a
  structured React renderer — text is React-escaped, node types
  are allowlisted, and links go through `safeHref` (:8-19:
  `javascript:`/`data:`/protocol-relative/backslash hrefs
  dropped; protocols allowlisted to http/https/mailto/tel).
- **Community HTML** (the one place user HTML exists) is
  sanitized **at write** with the `xss` package:
  `sanitizeCommentHtml` (`community/comment-composer.ts:121ff`) —
  small tag allowlist (p/b/i/em/strong/a[href]/ul/ol/li/
  blockquote/code), `stripIgnoreTagBody` for
  script/style/iframe/object/embed/svg/form etc. Applied in
  comment create/edit (:587, :786 — then reduced to plain text
  for the post store) and message create
  (`conversation-composer.ts:240`). RoomView renders the stored
  `body_html` via `dangerouslySetInnerHTML`
  (`community/RoomView.tsx:726,766`) — safe **because** every
  write path sanitizes; the v1 projection
  (`comment-composer.ts:379`) copies the already-sanitized-then-
  flattened post body. No unsanitized write path to `body_html`
  was found.
- **Other `dangerouslySetInnerHTML` sinks:** all remaining hits
  are JSON-LD `<script>` blocks fed by `serializeJsonLd(...)`
  (e.g. `[...path]/page.tsx:269ff`, `articles/page.tsx:64`) or
  the oEmbed discovery-link helper with attribute escaping
  (`podcast-studio/embed.ts:51ff`) — no user-HTML sink.
- **CSP / headers — F-4 (P3).** No global CSP:
  `next.config.ts:20-37 headers()` sets only `X-Robots-Tag`
  noindex on private surfaces; `src/proxy.ts:52` sets
  `Referrer-Policy: no-referrer` + `private, no-store` only on
  preview paths. Per-response CSP exists exactly where user
  content is served: `default-src 'none'; sandbox` on media-edit
  / creator-release / capture / submission / video-export
  responses and `default-src 'none'; style-src 'unsafe-inline'`
  on the media route (`media/[id]/route.ts:258`); range serving
  sets `X-Content-Type-Options: nosniff`
  (`media/range-serving.ts:59`). Deployment docs/compose carry
  no CSP either (grep of `docs/operations/reverse-proxy.md`,
  compose files: no hits) — global header hardening is currently
  the operator's reverse proxy's job, undocumented as such.
- **CSRF.** Staff: `src/proxy.ts` rejects cookie-authenticated
  mutations whose Origin/Referer (or Sec-Fetch-Site fallback)
  fails `trustedAdminMutationOrigin`
  (`operations/request-origin.ts:7ff`) — applies to custom **and**
  Payload routes carrying the `renegade-passkey` cookie; Payload
  itself is configured `csrf: [config.appUrl]`
  (`payload.config.ts:101`). Members: double-submit —
  `verifyCsrf` (`identity/member-identity.ts:239ff`,
  timing-safe compare) is called by 48 route files across
  community/commerce/member surfaces. Public form posts use
  `samePublicOrigin` (`public/site-scope.ts:101ff`) instead.
- **Cookies.** Member session: `HttpOnly; SameSite=Lax` +
  `Secure` when the secure flag is set
  (`member-identity.ts:128-131`); the CSRF cookie is the same
  minus HttpOnly, deliberately (double-submit readability,
  :232-234). Staff passkey cookie: `HttpOnly; SameSite=Lax` +
  conditional `Secure` (`operations/passkey-auth.ts:129`).
  `Secure` is environment-derived, not unconditional — correct
  for local HTTP dev installs, worth an operator note.

## 6. Redirect rules & open redirect

- **Sign-in return:** `identity/sign-in-return.ts:37ff
validateSignInReturnPath` — single leading `/`, no `//`, no
  backslash, no whitespace/control chars, ≤2048 chars, else the
  `/admin` default. Shared by producer and login page. CONFIRMED
  as briefed.
- **Admin redirect rules:** validation requires same-site
  absolute paths for both ends (`public/discovery.ts:559-583` —
  "Paths must be same-site absolute paths"); the resolver
  (`:619ff`) is loop-safe (visited set, 8-hop cap) and the proxy
  redirects to `new URL(resolution.target, request.url)` — a
  path, so no cross-origin target is constructible.
- **Affiliate redirect:** `api/commerce/affiliate/redirect`
  refuses `destination`/`siteId`/`slug` params outright (:400)
  and redirects only to the **stored** offer's destination for
  the host's own site; POST additionally requires
  `sameReferralOrigin`. No open redirect.
- `external-boundary.ts:229ff safeRelativeRedirect` applies the
  same single-slash rule at payment-return seams.

## 7. Media policy

- **Public vs private:** `publicMediaPolicyAllows`
  (`media/workflow.ts:1605ff`) — an asset is public only when its
  `publicPolicy !== 'private'` **and** it has no rights issue
  (expiry/embargo/unapproved withdraws delivery,
  `publicMediaWithAncestors` :1612ff, incl. replacement-chain
  ancestors). `media/[id]/route.ts` serves public bytes only via
  `publicMedia()` (:31); staff access to non-public assets goes
  through `checkOperatorSiteAccess` for the asset's site (:54),
  and tombstoned/quarantined assets are refused even then.
- **Signed private URLs:** `media/private-links.ts` — HMAC-SHA256
  token `v1.<payload>.<sig>`, timing-safe verify (:124), default
  TTL 1 h, max 7 d (:43-44); verification **re-checks the live
  asset policy** after signature/expiry (module doc :15-19), so
  revoking rights kills outstanding links. Minting is
  staff-authenticated (`api/media/[id]/private-link/route.ts:19ff`).
  The media route answers bad/absent tokens with 404 +
  `private, no-store` (:76-77).
- **Draft/unpublished leakage:** public article rendering goes
  through `loadPublishedArticleByPath` and
  `canRenderPublic`/`isPublicPageLayout` gates
  (`[...path]/page.tsx:264ff`); entitlement-gated articles
  404 for non-entitled members (:287ff). Community directory /
  profile surfaces return the fixed privacy projection with
  `private, no-store` (see `docs/operations/community-profile-privacy.md`).
- **Cache isolation across sites:** site resolution is by Host in
  the proxy before any rendering; authenticated/private
  responses carry `private, no-store`; media responses carry
  `Vary: Cookie, Authorization` (`media/[id]/route.ts:77,84`)
  and public media is `public, max-age=0, must-revalidate`
  (:83) — revalidation re-runs the policy check, so a rights
  change cannot be masked by a shared cache. Member-feed audio
  is likewise `private, no-store` + Vary. No path-keyed shared
  caching of authenticated content was found.

## 8. Request / body limits

No platform-wide JSON body cap exists; limits are per-surface,
and they cover the unauthenticated/high-risk ones:

| Surface                        | Limit                                            | Evidence                               |
| ------------------------------ | ------------------------------------------------ | -------------------------------------- |
| Public form submit             | 64 KB, streamed with cancel                      | `api/forms/[formId]/route.ts:44-54`    |
| ActivityPub inbox              | 256 KB, declared + streamed                      | `social/activitypub.ts:5,114-133`      |
| Media upload                   | `maxUploadBytes` (declared pre-check + workflow) | §4 (F-7 caveat)                        |
| Studio uploads                 | per-call cap, streamed                           | `media/upload-staging.ts:126ff`        |
| Webhook receipts (connections) | declared-length pre-check                        | `extensions/connection-runtime.ts:233` |
| Integrations webhook payload   | `MAX_WEBHOOK_PAYLOAD_BYTES`                      | `integrations/service.ts:97`           |
| Outbound responses             | 2 MB default                                     | `external-boundary.ts:6,167`           |
| Open-media download            | 25 MB, declared + streamed                       | `media/open-media.ts:337ff`            |

Generic authenticated JSON routes (most `api/admin/**`) rely on
`request.json()` with no explicit cap — accepted residual for
staff-authenticated surfaces behind the proxy origin guard;
flagged here for completeness, not as a numbered finding.

## 9. F-5 — agent tool-input validation (from HARD-04) — CONFIRMED, with a path correction

- **Path correction:** `src/modules/ai/agent-service.ts` does not
  exist on this tree. The durable seam is
  `src/modules/integrations/agent-service.ts`
  (`invokeIntegrationAgentTool` :40ff); the other seams are
  `src/modules/extensions/agent-runtime.ts`
  (`AgentToolRuntime.invoke` :49ff) and the scoped preflight
  `src/modules/ai/agents.ts` (`invokeScopedAgentTool` :12ff).
  `ai/gateway.ts` is the model-provider gateway, not a tool
  invoke seam.
- **Manifests do not declare a usable input schema.**
  `ToolManifest.input` is typed `Record<string, unknown>`
  (`extensions/contracts.ts:211`) — a free-form blob, not a JSON
  Schema; nothing in the tree interprets it. (The `inputSchema`
  hits elsewhere — e.g. `audience/tasks.ts:45` — are Payload
  **task** definitions, a different system.)
- **No seam validates input before execution.**
  `agent-runtime.ts invoke`: checks tool existence, permission
  (:75), approval (:100ff), rate limit (:111), abort — then
  `tool.execute(input)` (:121-125) with the caller's object
  untouched. `integrations/agent-service.ts`: preflight
  (permission/scope via `invokeScopedAgentTool`), approval,
  idempotency-required refusal (:57), rate limit — then
  `input.execute()` (:79/:145ff), again with no input-shape
  check (this seam takes a closure rather than raw args, so the
  exposure is at its callers' construction, not a parse seam).
- **Assessment:** state exactly as HARD-04 reported. Fix size:
  small-to-medium (real schema type on the manifest + one
  validation call in `agent-runtime.invoke` and in
  `invokeIntegrationAgentTool`). **Collision risk: high if done
  from this lane** — a sibling HARD-04 branch is editing
  `agent-runtime.ts` / `agent-service.ts` / `gateway.ts` for
  HF-03. Recommendation in SCOPE: HARD-04 owns it.

## 10. Dependencies / patches (brief)

- No `patch-package` patches and no `pnpm.patchedDependencies`;
  the mechanism is npm `overrides` in `package.json`. Pins with
  in-repo security rationale: `undici ^7.30.0` and
  `fast-uri ^3.1.9` (RC1-17B ledger: advisory-driven upgrades,
  `docs/rc/RC1-70-SUBPASS-LEDGER.md:79`), `happy-dom ^21.0.4`
  scoped under `@lexical/headless` + `@puckeditor/core`
  (RC3-00A: forced major for 2 HIGH + 1 further advisory, with
  reachability analysis, `docs/rc3/evidence/RC3-00A/RESULT.md:48-85`),
  Payload family pinned to `3.90.2` (coherence pin, not a CVE
  pin). `brace-expansion` floors under eslint/typescript-estree
  and the `tinypool`/`debug`/`esbuild`/`js-yaml`/`fast-copy`
  floors carry **no in-repo rationale found** — consistent with
  audit-floor bumps, but unexplained in docs (minor).
- **F-6 (P3) — phantom + dead dependencies.** `xss` is imported
  by production code (`community/comment-composer.ts:3`) but is
  **not declared** in `package.json` dependencies/devDependencies;
  it exists only as a transitive lockfile entry — a transitive
  bump can silently remove the sanitizer's package. Conversely
  `dompurify` is overridden (`package.json` overrides) and
  present in the lockfile but has **zero imports in `src/`** —
  dead override weight. Both are one-line `package.json` hygiene
  fixes.
- `graphql` is a direct dependency (Payload). Payload's GraphQL
  endpoint is live by default with collection access control;
  **no explicit depth/complexity configuration was found** in
  `payload.config.ts` (only `cors`/`csrf` at :100-101).
  Framework-default query-depth behaviour was **not verified**
  (node_modules absent) — recorded as an open check for the
  implementation pass, not a finding.

## Findings index

| ID                  | Severity | Summary                                                                                                                                |
| ------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| F-1 (= HF-01)       | P2       | Community-directory limiter keys on raw first `x-forwarded-for` — §1                                                                   |
| F-2                 | P3       | Open-media download bypasses `safeFetch` (no private-destination or redirect re-validation) — §3                                       |
| F-3                 | P3       | Social outbound guard is hostname-string-only (no DNS), raw `fetch` redirect following; operator-settable Mastodon/Telegram bases — §3 |
| F-4                 | P3       | No global CSP/security-header baseline; per-route sandbox CSP only — §5                                                                |
| F-5 (= HARD-04 F-5) | P3       | No tool-input schema validation at agent invoke seams; manifests carry no real schema — §9 (fix owned by HARD-04)                      |
| F-6                 | P3       | `xss` undeclared (transitive only); `dompurify` override unused — §10                                                                  |
| F-7                 | P3       | `api/media/upload` buffers whole body before actual-byte size enforcement — §4/§8                                                      |

No P0/P1. Inherited claims: HF-01 CONFIRMED; HF-10 fix
CONFIRMED present; F-5 CONFIRMED with the agent-service path
CORRECTED (`integrations/`, not `ai/`); the brief's implication
that converted surfaces are covered by tests is CONFIRMED
(`rc407-public-rate-limit-key.test.ts`).
