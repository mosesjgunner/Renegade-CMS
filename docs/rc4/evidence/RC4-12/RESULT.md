# RC4-12 — Identity / Network / SDK — Result

Baseline: `f4ff97fbdca6eae84f429b8885e77f79e1867cb4` (GitHub main, merge of PR #190; RC4 passes 00–11 merged). Main did not move during the build. Branch `rc4-12-identity-network`, one local commit, not pushed.

## Reconciled scope

Scope is exactly the ledger rows whose `primary_pass` is RC4-12 (verified against `docs/rc4/RC4-90-AREA-LEDGER.csv`, the RC4-00 subclaim reconciliation, and PASS-PLAN dependencies RC4-01/02/05, all merged):

| Area | Name                            | RC3 exit                 | RC4 status after this pass            |
| ---- | ------------------------------- | ------------------------ | ------------------------------------- |
| 62   | Authentication infrastructure   | E2                       | IN PROGRESS                           |
| 63   | Renegade ID                     | E1                       | IN PROGRESS (blocked leg named)       |
| 64   | Enterprise identity             | E1                       | IN PROGRESS (blocked leg named)       |
| 66   | Security Center                 | E1                       | IN PROGRESS                           |
| 69   | Open social federation          | E2 (local-peer bounded)  | IN PROGRESS (public leg NOT VERIFIED) |
| 70   | Renegade-to-Renegade networking | E1                       | IN PROGRESS (blocked leg named)       |
| 72   | Plugin/module system            | E2                       | IN PROGRESS                           |
| 73   | Provider adapter architecture   | E2                       | IN PROGRESS                           |
| 74   | Headless CMS & API              | E2 (REST) / E2 (GraphQL) | IN PROGRESS                           |
| 75   | Developer & agent SDKs          | E1                       | IN PROGRESS                           |

Rows #65 (roles), #67 (privacy), #68 (retention), #71 (multi-tenancy) sit in the numeric range but are primary-owned by RC4-01/05; they were composed with, not re-scoped. Exit levels do not change inside a pass; E3 claims belong to RC4-16.

Settled constraints honored: member standing stays option C with **enforcement OFF** (nothing in this pass flips it); Renegade ID stays small and bounded (the RC3-21 slice hardened, not expanded); no password stores added anywhere (staff passkey-only, member magic-link posture unchanged); sovereign-first — every flow below passes with federation, OIDC, and network features unconfigured; RC4-11's wallet-linked credentials (`src/modules/provenance`) were composed with, not duplicated — no second credential system was built.

## Per-area starting → ending state

### #62 Authentication infrastructure (E2 → IN PROGRESS)

The audit found the staff passkey path proven but the member path hollow: no completion tests, clone detection that compared nothing (counter overwritten, never checked), a fail-open fallback in challenge/token consumption, no audit events on member passkey lifecycle, and the `member-recovery-codes` collection present but wired to nothing.

Built and proven: real signature-counter clone detection for member **and** staff passkeys (a non-advancing counter is rejected and audited; counter-0 authenticators exempt); token/challenge consumption is fail-closed; member passkey completion requires user verification; login/options/complete endpoints are throttled with unspoofable client keys; the full member passkey lifecycle (enroll, authenticate, remove, recovery use) writes audit events; member recovery codes are wired end to end — issue and use routes, burn-before-mint, replay rejected. One deliberate contract decision: W1 initially added "staff recovery-code sign-in revokes other admin sessions"; the shipped rotation contract (`installation-resume` integration journey: the rotating owner's current session survives) contradicts it, so that block was removed and the sign-in is audited + alerted instead. Member-side recovery revocation (a different session family) stands and is tested.

### #66 Security Center (E1 → IN PROGRESS)

Was a self-service credential page; the audit stream existed but was never read. Now: the Security Center renders the audit event log plus a status header; `src/modules/admin/security-warnings.ts` derives blocked / rate-limit / origin warnings from the stream; an owner-only `GET /api/auth/security-events` exposes the same data; origin rejections are recorded at `src/proxy.ts`; members see their own passkey list/remove and recovery-code management in settings. Honesty note: no staff notification system exists in the product (the notifications collection is member-scoped), so alerts are audit-visible event types (`alert.recovery_code.used`, `alert.passkey.removed`) — no fake notification channel was invented.

### #63 Renegade ID (E1 → IN PROGRESS; blocked leg: second independent install)

Was local-only: own key, own issuer, own database; no audience claim, scope self-escalation possible, no member-status check at verify, no rotation. Now: a scope allowlist (`RENEGADE_ID_ALLOWED_SCOPES`, currently `profile.read`) is enforced at enrollment; assertions carry `aud` and verification enforces it (aud-less legacy tokens still verify, commented as a compatibility path); verification checks live member status via `memberMayAuthenticate`; a generation counter tombstones revocations so re-enrollment can never revive a revoked assertion; `RENEGADE_ID_PREVIOUS_PUBLIC_KEYS` opens a rotation window (JWKS publishes current + previous; verification selects by `kid`); a bounded in-process jti guard refuses assertion replay (residual cross-process bearer window is bounded by the 10-minute TTL plus live status checks, and is documented in the module header, not hidden). The cross-install seam is real: a `renegade-id-trusted-issuers` registry (issuer, audience, allowed scopes, status), `verifyRemoteAssertion` (remote JWKS fetched through the SSRF-guarded fetch, iss/aud/scope-subset checks), and a minimal-leak status endpoint (`{status, generation}` for the opaque subject only). Proven by a two-install integration suite: two Payload instances on two databases — enroll + issue on A, verify on B, revoked assertion fails on B. The **public** second-install leg stays blocked (no public HTTPS host; the year-of-hosting purchase is held by the owner).

Feedstock only (not built): the anti-spam verdict-check pivot ("disrupt reCAPTCHA") would consume exactly these seams — trusted-issuer registry, live status endpoint, generation/revocation checks — if the owner ever promotes it from idea stage.

### #64 Enterprise identity (E1 → IN PROGRESS; blocked leg: external/production OIDC IdP)

The OIDC + PKCE core was real but verified against a loopback fixture with no audience check, no nonce, no connection-status enforcement at callback, `email_verified` unchecked, and a dead `revokeSsoLink` whose semantics allowed silent re-linking. Now: `aud` (= client_id) and nonce are enforced; connection status is checked first at callback; unverified email can neither link nor provision; a revoked link is terminal — re-login is refused with `link_revoked`, audited, and never silently re-links — and the revocation path is wired to a real caller (member unlink routes enterprise identities through `revokeSsoLink`). The fixture IdP was extracted to `tests/helpers/fixture-idp.ts` with two signing keys, rotation, and negative controls; 8 executed negative SSO journeys pass. **SAML/SCIM is NOT BUILT** — it is an owner decision, labeled here and in the ledger, not an assumption. A production/external IdP leg stays blocked on the owner's IdP.

### #69 Open social federation (E2 local-peer → IN PROGRESS; public leg NOT VERIFIED)

Inbound handling stopped at Follow/Create/Like/Announce; Update/Accept/Reject were unhandled and Undo-Follow was a no-op; outbound Create/Update/Delete/Block were never delivered; actor keys were unpinned TOFU; inbox quota keyed on spoofable `X-Forwarded-For`. Now: inbound Accept/Reject/Update and Undo-Follow are handled; outbound Create/Update/Delete/Block queue through content hooks into the delivery task; actor key pinning refuses key changes (audited); Create is bound to its `attributedTo` actor; quotas use the unspoofable audience client key; signature verification fails closed on any non-rsa-sha256 algorithm. The local-peer leg is proven by the extended federation demo matrix. The **public-peer leg stays NOT VERIFIED** — owner call #5 (timing/labeling), and there is no public HTTPS host while the hosting purchase is held.

### #70 Renegade-to-Renegade networking (E1 → IN PROGRESS; blocked leg: second independent HTTPS install)

The envelope had no replay, sequence, or recipient binding (withdrawn items could be resurrected), no loop defense, no durable outbox, no key rotation, and no production callers. Now the envelope is **v2 only** — a deliberate break: v1 cannot be replay-checked, so it is rejected rather than honored. V2 carries deliveryId, sequence, recipientOrigin, and a `via[]` chain; tombstones make resurrection impossible; loops are rejected; a durable `renegade-deliveries` outbox with a 3-attempt retry task persists the peer's receipt; peer keys rotate by keyId with an overlap window; staff send/revoke routes are the production callers; the private-development allowance is guarded to non-production parity. Proven by unit suites plus an extended two-install integration suite including a real loopback-HTTPS leg. One recorded caveat: outbound Block activities are addressed from `${canonicalOrigin}/ap/actors/main`; installs whose handle is not `main` send from a non-canonical URL (local enforcement is unaffected). The second **public** HTTPS install leg stays blocked on the same hosting hold.

### #72 Plugin/module system (E2 → IN PROGRESS)

The lifecycle was in-memory only, there was no upgrade path, and disabled extensions still advertised capabilities. Now: lifecycle state persists in the `extension-records` collection with admin route actions (list/install/enable/disable/upgrade/uninstall); `upgrade()` steps versioned migrations in order; the capability registry fails closed for any non-enabled state; extension tools register on enable and unregister on disable/uninstall (see #75).

### #73 Provider adapter architecture (E2 → IN PROGRESS)

There was no conformance kit, no receipt type, and `testConnection` mislabeled every error `expired_credentials`. Now: `src/modules/extensions/conformance.ts` is the conformance kit (configuration, health, receipts, errors, revocation, versioning); `ProviderReceipt` is typed; provider errors normalize through one mapping; `ProviderConnectionRuntime.execute()` refuses to call an adapter unless the connection is active and holds the minimum scopes. BTCPay is wrapped as a real `ProviderAdapter` (`src/modules/commerce/btcpay-provider-adapter.ts`) and run through the kit — the first production adapter on the contract RC4-13 consumes (below). Live provider legs remain owned by their domains.

### #74 Headless CMS & API (E2/E2 → IN PROGRESS)

The v1 scoped-credential machine API had zero tests, no content update, and pagination totals that leaked out-of-scope counts; machine credentials did not work on GraphQL. Now: list pagination pages through the scoped query and totals describe the scoped result set only; single-item reads fetch by id (in-scope items beyond page 1 no longer 404); `PATCH /v1/content/:id` performs draft-only updates under `content.draft.write` with required Idempotency-Key (replay returns the stored response; same key + different body → 409; published content → 409; foreign/out-of-scope drafts → 404); the duplicated scope tables were deduped into `contracts.ts` as the single source. A 10-case machine-API integration suite executes create/replay/409/list/one plus scope, cross-site, revoked-token, draft-scope, and 429 rate-limit negatives. GraphQL create/update are proven under a staff grant. **Machine-credential GraphQL is NOT BUILT and cannot be built on this stack** — Payload's generated GraphQL authenticates via user strategies only, so v1 machine credentials have no GraphQL path; machine clients use REST. This is labeled here and in the ledger rather than left silent.

### #75 Developer & agent SDKs (E1 → IN PROGRESS)

Was in-repo identity helpers only — no package, no CLI, no callable surface. Now: `packages/extension-sdk` is a real package, `@renegade/extension-sdk@0.1.0`, with an exports map and a `renegade-extension` CLI (`validate`, `pack` producing deterministic `.repkg` archives with per-file SHA-256 and an archive digest). Its sources re-export the canonical `src/modules/extensions` modules — one source of truth, bundled standalone with zero runtime dependencies. `defineExtension` validates manifests and throws with all issues. Proof: an independent fixture project installs the SDK from an `npm pack` tarball as its only dependency, validates + packs a manifest, deploys it into the lifecycle service, enables it, and calls its tool through `AgentToolRuntime`; the ungranted-permission variant is refused and never enables. npm **publication** is the owner's account action and was not performed.

## Identity-security map (invariant → seam → executed negative test)

| Invariant                                                        | Seam                                                         | Executed negative test                                                                                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloned authenticator must not sign in                            | signature counter check in member + staff passkey completion | unit: non-advancing counter rejected (member-passkey, installation-readiness)                                                                          |
| Challenge/token consumption fails closed                         | `consumeIdentityToken` + challenge store                     | unit: consumed/unknown token refused, no fallback session                                                                                              |
| Revoked Renegade ID assertion must fail at verify time           | generation counter + live enrollment status                  | integration (two installs): revoked assertion → `enrollment_revoked` on install B                                                                      |
| Assertion scope cannot self-escalate                             | enrollment scope allowlist                                   | unit: out-of-allowlist scope → `insufficient_scope`                                                                                                    |
| Assertion is bound to its audience                               | `aud` claim enforced at verify (local + remote)              | unit + cross-install: `audience_mismatch` refused                                                                                                      |
| Assertion replay is refused                                      | bounded jti single-presentation guard                        | unit: second presentation → `assertion_replayed`                                                                                                       |
| Suspended/deactivated member cannot authenticate                 | `memberMayAuthenticate` at verify                            | unit: `member_not_active` refused                                                                                                                      |
| Revoked SSO link is terminal                                     | tombstone checked before email fall-through                  | integration: re-login → `error=link_revoked`, no new link row                                                                                          |
| OIDC tokens are audience- and nonce-bound                        | `jwtVerify` audience + transaction nonce hash                | integration negatives: wrong aud / missing nonce refused                                                                                               |
| Unverified email cannot link or provision                        | `email_verified === true` gate                               | integration negative: `email_not_verified` refused                                                                                                     |
| Disabled SSO connection cannot complete login                    | status check first at callback                               | integration negative: `connection_not_active` refused                                                                                                  |
| Federation signatures fail closed                                | rsa-sha256-only verification, actor key pinning              | unit: wrong-alg refused; key change refused + audited                                                                                                  |
| Federation inbox cannot be quota-gamed by header spoofing        | quota keyed on audience client key, not XFF                  | unit: spoofed XFF does not reset quota                                                                                                                 |
| Renegade-link deliveries cannot replay, resurrect, or loop       | envelope v2 sequence + deliveryId + tombstones + via[]       | integration: replay/stale/loop/resurrection cases refused; v1 envelope rejected                                                                        |
| Scoped API credential is denied outside its scope                | per-document scope check on the v1 machine API               | integration: read-only token POST/PATCH → 403; draft without draft scope → 403/404; site-A token vs site-B content → excluded/404; revoked token → 401 |
| Extension capabilities exist only while enabled                  | registry + tool runtime gating on lifecycle state            | unit: tool denied after disable, unregistered after uninstall                                                                                          |
| Provider calls require an active, sufficiently-scoped connection | `ProviderConnectionRuntime.execute()` gate                   | unit (conformance): inactive/under-scoped connection refused before adapter call                                                                       |

## Gauntlet (CI order, local, serial)

| Stage                                     | Result                                                                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations                          | PASS — all migrations applied exactly once, incl. the three new RC4-12 migrations                                                                                                               |
| Fixture seed                              | PASS                                                                                                                                                                                            |
| Upgrade migration rehearsal               | PASS — all rehearsal states → current, zero data loss                                                                                                                                           |
| format:check (repo-wide, pinned Prettier) | PASS                                                                                                                                                                                            |
| lint (`eslint --max-warnings=0`)          | PASS                                                                                                                                                                                            |
| typecheck                                 | PASS                                                                                                                                                                                            |
| Unit                                      | 3443 passed / 1 failed of 3444 — the one failure is a pre-existing flaky test (see below)                                                                                                       |
| Integration                               | 942 passed / 1 failed / 15 skipped of 958 in the full run; the one failure was a real RC4-12 defect, fixed and re-proven (see below)                                                            |
| Production build                          | NOT RUN to completion locally — the build process was OOM-killed on this ~6 GB VM at "Creating an optimized production build" (the known local limit; every recent pass hit it). CI arbitrates. |
| Smoke / browser journeys                  | Not run locally (depend on the production build). CI arbitrates.                                                                                                                                |
| Ledger check (`check:rc4-ledger`)         | PASS                                                                                                                                                                                            |

Two findings from the gauntlet, stated plainly:

1. **Real defect found and fixed:** the full integration run failed `installation-resume` (recovery-code rotation journey) because the pass's new staff recovery-login session revocation killed the rotating owner's own session, contradicting the shipped rotation contract. The revocation block was removed (audit + alert kept); the file then passes 5/5 and `setup-first-run` passes 8/8. Separately, two registration defects were caught by the migration stages and fixed before they could ship: the new `renegade-deliveries` collection was missing from the network module manifest (its `link` field was pruned under the default module set, breaking config sanitization), and `renegade-id-trusted-issuers` needed `lockDocuments: false` (the established machine-data pattern) so pre-migration upgrade states stay usable.
2. **Pre-existing flaky unit test:** `dist-01-security-and-contracts` (AES-GCM tag tampering) failed once in the full unit run and passed 19/19 in three consecutive isolated re-runs; RC4-12 touches no file in its dependency path. The test tampers the tag by overwriting its final base64 characters, which intermittently land in ignored padding bits and decode to the same bytes. Recorded here as a known flake for a future pass; not fixed in RC4-12 (out of scope).

Environment note: the first integration attempt failed wholesale on Postgres password authentication — a rig defect (the two local env files carried different role passwords after a VM replacement), not a product defect. The role password and env files were reconciled and every affected stage re-run green.

## NOT VERIFIED / blocked (blockers named)

- #63 public cross-install leg — blocked: no public HTTPS host (year-of-hosting purchase HELD by owner).
- #64 production/external OIDC IdP leg — blocked: owner's IdP; SAML/SCIM not built (owner decision).
- #69 public federation peer — NOT VERIFIED: owner call #5 + no public HTTPS host.
- #70 second public HTTPS install — blocked: same hosting hold.
- #75 npm publication of `@renegade/extension-sdk` — owner's npm account action; the package is built and proven locally.
- Production build + browser gate — CI arbitrates (local OOM, above).

## RC4-13 HANDOFF — consume these, do not rebuild

RC4-13 (operations & hosting) inherits two finished systems from this pass:

**Identity / owner authorization**

- Staff identity is passkey-only with real clone detection, throttled endpoints, and a complete audit stream: `src/modules/operations/installation.ts`, `src/modules/identity/member-passkey.ts`, `src/modules/identity/member-identity.ts`.
- The Security Center is the operator surface for that stream, with derived warnings in `src/modules/admin/security-warnings.ts` and the owner-only read API `src/app/(frontend)/api/auth/security-events/route.ts`. Hosting/operations alerting should read these seams (audit-visible `alert.*` event types), not invent a parallel log.
- Cross-install trust is a registry + verifier, reusable for any install-to-install authorization RC4-13 needs (provisioning callbacks, fleet trust): collection `renegade-id-trusted-issuers` (`src/collections/RenegadeIdTrust.ts`), `verifyRemoteAssertion` and the status endpoint in `src/modules/identity/renegade-id.ts` / `src/app/(frontend)/api/renegade-id/status/route.ts`. Revocation is enforced at verification time via generation counters — RC4-13 receipts and callbacks should do the same.
- Enterprise SSO connections (`src/modules/identity/enterprise-idp.ts`) now enforce audience, nonce, connection status, verified email, and terminal revocation; hosted-admin SSO configuration should build on this connection record, not a second one.

**Provider conformance (configuration, health, receipts, errors, revocation, versioning)**

- The conformance kit is `src/modules/extensions/conformance.ts`: typed `ProviderReceipt`, `normalizeProviderError`, and the kit every provider adapter must pass. A hosting provider adapter (NODED or the UpCloud fallback) is a new adapter against this kit — configuration schema, health check, receipt shape, normalized errors, revocation, and contract versioning are already defined.
- The runtime gate is `ProviderConnectionRuntime.execute()` in `src/modules/extensions/connection-runtime.ts`: no adapter call happens unless the connection is active and holds the minimum scopes. Credential storage/revocation semantics come from the same connection record RC4-07/09/10 already use.
- The reference implementation to copy is `src/modules/commerce/btcpay-provider-adapter.ts` (a real production adapter wrapped on the contract, run through the kit), with the honest reference adapters in `src/modules/extensions/reference-adapters.ts`.
- Provider/extension lifecycle state persists in `extension-records` (`src/collections/Integrations.ts`, migration `20261205_240000_rc412_extension_records`) — hosting features that need durable provider state extend this store rather than adding a parallel one.
- Migrations landed by this pass, in registry order: `20261205_220000_rc412_trusted_issuers`, `20261205_231000_rc412_renegade_link_v2`, `20261205_240000_rc412_extension_records`.

## Residual owner decisions (named, not made here)

- Federation public-leg timing/labeling (owner call #5) — unchanged.
- SAML/SCIM for enterprise identity — build or decline; OIDC is complete.
- The anti-spam verdict-check pivot — idea stage; seams named in the #63 section as feedstock only.
- npm publication of the extension SDK and the hosting purchase that unblocks the four public legs — owner's account/purchase actions.
