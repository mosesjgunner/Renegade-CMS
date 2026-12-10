# V1-HARD-05 — Application and integration attack surface — SCOPE

Lane: V1-HARD-05, from `v1-hardening-master-plan-adopted-2026-12-05.md`
§HARD-05. Base candidate: GitHub main
`3c95155` (Merge PR #232). Branch `v1-hard-05-attack-surface`.
This document is the analysis pass only: no source was changed, no
test suite was run (node_modules absent; suites are serialized
across lanes on this VM). All evidence is code inspection against
this tree; line numbers below are this tree's.

## Boundary inventory (verified)

| #   | Boundary               | Entry points (examples)                                                                                                                                                                                      | Primary controls found                                                                                                                                                                                                    |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | REST (custom)          | `src/app/(frontend)/api/**` (~330 routes), `src/app/(frontend)/ap/**` (ActivityPub), `src/app/(frontend)/api/v1/[...segments]`                                                                               | Per-route auth (staff `payload.auth`, member session, operator grants), member double-submit CSRF (`verifyCsrf`, 48 route files), staff origin guard in `src/proxy.ts`, per-route bounded body readers on public surfaces |
| 2   | REST/GraphQL (Payload) | Payload-generated REST + GraphQL under `/api`                                                                                                                                                                | Collection access control; `cors`/`csrf` origin allowlists = `[config.appUrl]` only (`src/payload.config.ts:100-101`). No explicit GraphQL depth/complexity config found (see BASELINE §9)                                |
| 3   | Forms (public)         | `api/forms/[formId]`                                                                                                                                                                                         | Same-origin check, 64 KB streamed body cap, honeypot, `audienceClientKey` limiter                                                                                                                                         |
| 4   | Webhooks (inbound)     | commerce `[provider]`, commerce POD, email, email/postmark, telecom `[provider]`, ActivityPub inbox, extension connections (`receiveWebhook`), creator-studio external-video callback, affiliate conversions | HMAC + `timingSafeEqual` everywhere checked; fail-closed when unconfigured; replay dedupe on commerce/AP (see BASELINE §2)                                                                                                |
| 5   | Webhooks (outbound)    | `modules/integrations/webhooks.ts`, localization webhook engine, social dispatch                                                                                                                             | `safeFetch` (integrations), endpoint challenge verification, signed deliveries                                                                                                                                            |
| 6   | Uploads                | `api/media/upload`, `api/v1/attachments/presign`, creator-studio studio-upload / media-edit-stills, member profile-media, podcast guest chunks                                                               | Magic-byte allowlist sniffing (`media/storage.ts:87ff inspectMedia`), size caps, bounded streaming reader (`media/upload-staging.ts:126ff`) on the studio paths                                                           |
| 7   | Theme packages         | `modules/presentation/packages.ts` (filesystem discovery), `api/admin/themes`, `api/presentation/import`                                                                                                     | Strict manifest validator (unknown keys forbidden), asset path regex + inert types only, `realpath` boundary, 64 KB manifest cap, sha256 asset declarations                                                               |
| 8   | Import manifests       | presentation import, redirects import (CSV/JSON), catalog import, legacy migration                                                                                                                           | Dedicated parsers/validators (`validatePresentationImport`, `parseRedirectsCsv/Json`, redirect rule validation in `public/discovery.ts:559-583`)                                                                          |
| 9   | Rich text              | Lexical authored content, community comments/messages                                                                                                                                                        | Structured renderer, no HTML parsing (`editorial/RichText.tsx`); `xss` allowlist sanitizer at write for community HTML (`community/comment-composer.ts:121ff`)                                                            |
| 10  | URLs / outbound fetch  | federation, remote media import, podcast enclosure import, AI gateway, webhook delivery, social adapters, open-media import                                                                                  | Shared DNS-pinned `safeFetch` (`core/external-boundary.ts`) for most; two weaker local guards remain (BASELINE §3, F-2/F-3)                                                                                               |
| 11  | Redirect rules         | `src/proxy.ts` + `public/discovery.ts resolveRedirect`                                                                                                                                                       | Same-site absolute paths only, loop/hop-limit (8) protection                                                                                                                                                              |
| 12  | Feeds                  | podcast `feed.xml`, member feeds (tokened), `feed.xml`                                                                                                                                                       | CDATA escaping (`feed.xml/route.ts:22-27`), tokened member feeds hashed + timing-safe compare                                                                                                                             |
| 13  | Federation             | ActivityPub inbox/outbox, webfinger, nodeinfo, Renegade network link/syndicate                                                                                                                               | HTTP signatures, actor/origin binding, dedupe/replay key, quotas keyed via `audienceClientKey`                                                                                                                            |
| 14  | Proxy headers          | `x-forwarded-for` consumers                                                                                                                                                                                  | One live raw-header remainder: HF-01 (BASELINE §1)                                                                                                                                                                        |

## In scope for this lane (plan items)

- Schema validation, output encoding/sanitization, CSP as
  supported, CSRF, secure cookies, origin handling, file/path
  containment, content-type validation, request/body limits, cache
  isolation — all inventoried in BASELINE.
- Exercise-by-inspection of: malformed data, oversized requests,
  traversal/archive extraction, HTML/script injection, SSRF
  (redirects + private destinations), replay, forged webhook
  signatures, rate-limited abuse.
- Public media policy, signed/private URLs, per-site cache
  variation, draft/unpublished leakage.
- Dependency/patch security rationale (brief) — BASELINE §10.

## Out of scope / standing constraints

- No live external calls, no test-suite runs, no code changes in
  this analysis pass.
- Archive extraction: the only archive flow is the operator-run
  restore CLI (`src/scripts/operational-restore.ts`), which
  validates the backup manifest + checksums and lists
  (`tar -tzf`) the media archive inside an isolated compose target
  before any extraction; there is **no in-app zip/tar extraction**
  of user-supplied archives anywhere in `src/` (no zip/tar library
  in dependencies). Theme packages are directories read from a
  server-side folder, not uploaded archives.
- Member-auth limiter durability (process-local limiters) is
  HF-06 / HARD-02's remainder, noted where it intersects (the
  directory route's limiter is the same facility) but not
  re-owned here.

## F-5 coverage assessment (agent tool-input schema validation)

**Recommendation: F-5 belongs to HARD-04 (dispatch governance), not
HARD-05. HARD-05 should record it, not fix it.**

Reasoning:

1. HARD-05's plan scope is _input trust boundaries at the
   application's edge_ — REST/GraphQL, forms, webhooks, uploads,
   feeds, federation, proxy headers. The agent tool seam is not an
   edge boundary: tool inputs originate inside the process (an
   agent run's proposed call, or an operator-approved dispatch),
   not from an unauthenticated network peer. The "schema
   validation" the plan names for HARD-05 is request/schema
   validation on those edge surfaces.
2. The seam's missing control is one item in a governance set —
   permission, approval, idempotency, rate limit, timeout, audit —
   that HARD-04 already owns and is actively changing
   (`HF-03` in HARD-00's register is exactly this family: keyless
   idempotency-required execution in the in-memory runtime +
   gateway limiter fail-open). Input validation implemented in
   HARD-05 would land in the same three files
   (`extensions/agent-runtime.ts`, `integrations/agent-service.ts`,
   `ai/gateway.ts`) a sibling HARD-04 branch is currently editing:
   direct collision risk for zero boundary coverage gain.
3. What HARD-05 _can_ legitimately claim: if a tool's executor ever
   becomes reachable from an edge surface (extension connection
   webhooks, the v1 API), the unvalidated input becomes an edge
   problem. On this tree the invoke seams are internal
   (runtime/service classes; no route calls `invoke` with raw
   request JSON — verified by grep, BASELINE §9/F-5). That
   condition does not hold today, so the finding stays HARD-04's.

Current state (verified, BASELINE §9): manifests declare an
`input` field, but it is an uninterpreted
`Record<string, unknown>` (`extensions/contracts.ts:211`) — not a
JSON Schema — and no seam validates call input against anything
before `execute`. Fix size when HARD-04 takes it: small-to-medium
(declare a real schema shape on the manifest + one validator call
in the two invoke seams), but it must be sequenced with HARD-04's
idempotency/limiter changes in the same files.

## Recommended fix list (implementation, severity order)

| #   | Item                                                                                                                                                                                                                                                                                                                                                                                             | Severity | Shape                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **HF-01**: convert community-directory limiter key to `audienceClientKey(request.headers)` (`api/community/directory/route.ts:24`)                                                                                                                                                                                                                                                               | P2       | One line + negative tests mirroring `rc407-public-rate-limit-key.test.ts` (spoofed XFF cannot mint buckets in direct mode; trusted-mode hop position respected)       |
| 2   | **F-2**: route open-media remote download (`media/open-media.ts fetchOpenMediaBytes`) through `safeFetch`/`assertSafeOutboundUrl` so provider-supplied URLs get private-destination blocking and per-hop redirect re-validation                                                                                                                                                                  | P3       | One call-site swap; existing 25 MB / image-content-type caps retained on top; negative test: result URL pointing at 169.254.169.254 / loopback is refused pre-request |
| 3   | **F-3**: social adapter guard (`social/security.ts validateOutboundUrl`) is hostname-string-only — no DNS resolution, so a public name resolving to a private address passes; adapters also use raw `fetch` with default redirect following. Migrate the operator-settable-base adapters (mastodon instance URL first) to `safeFetch`, or add resolved-address checking to the dispatch boundary | P3       | Per-adapter swaps behind the existing `socialFetch` boundary (`social/dispatch-boundary.ts:40`) is the smallest cut: make `socialFetch` delegate to `safeFetch`       |
| 4   | **F-6**: declare the `xss` dependency (imported at `community/comment-composer.ts:3`, currently only a transitive lockfile entry) and drop or justify the unused `dompurify` override                                                                                                                                                                                                            | P3       | `package.json` only + lockfile refresh; no code change                                                                                                                |
| 5   | **F-4**: no global CSP / security-header baseline (next.config `headers()` sets only `X-Robots-Tag`; sandboxed CSP exists per-route on user-content responses). Add a conservative global header set (e.g. `X-Content-Type-Options: nosniff`, `Referrer-Policy`, frame protection) with CSP in report-only or scoped form where the app supports it                                              | P3       | `next.config.ts headers()` + smoke check; must not break Payload admin / Puck / embed surfaces — hence scoped, not blanket `default-src 'self'`                       |
| 6   | **F-7**: `api/media/upload` buffers the whole body (`file.arrayBuffer()`) after only a _declared_ content-length pre-check; the real cap is enforced afterwards in the workflow. Move this route onto the existing bounded streaming reader (`media/upload-staging.ts readBoundedUploadBody`) like the studio paths                                                                              | P3       | One route; negative test: chunked/lying-length oversized upload refused with 413 without full buffering                                                               |
| 7   | **F-5** (recorded, **not** this lane): agent tool-input validation — hand to HARD-04 with HF-03                                                                                                                                                                                                                                                                                                  | P3       | See assessment above                                                                                                                                                  |

No P0/P1 findings. Nothing found that is exploitable by an
unauthenticated remote caller today beyond HF-01's throttle
defeat/quota-burn (bounded, public read endpoint).
