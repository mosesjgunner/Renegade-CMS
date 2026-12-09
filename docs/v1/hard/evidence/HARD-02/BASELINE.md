# V1-HARD-02 — Baseline: secret inventory and HF-08 verification

Verified **against code** at main `70f451f`, then re-verified after
this lane's changes. No secret values were encountered or recorded;
test keys in the new suite are synthetic constants.

## 1. Storage-class counts

| Storage class                                                            | Count | Notes                                                                                                   |
| ------------------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------- |
| AES-256-GCM envelope implementations                                     | 6     | social, POD/commerce, live-media, extensions boundary, portability archives, + AI/IdP as boundary users |
| Encrypted credential facilities (DB-backed)                              | 6     | social accounts, POD connections, live destinations, AI credentials, IdP credentials, email outbox      |
| Env-only secret variables (secret-bearing, from 191 env reads in `src/`) | 40+   | §3 table; remainder of the 191 reads are non-secret configuration                                       |
| Hashed-only token stores (no plaintext at rest)                          | 3     | member identity tokens/sessions/recovery codes (SHA-256 digests)                                        |
| `NEXT_PUBLIC_*` variables in `src/`                                      | 2     | `NEXT_PUBLIC_LOCAL_E2E_TEST_MODE`, `NEXT_PUBLIC_LOCAL_TEST_AUTH` — neither is a secret                  |
| Plaintext-credential surprises                                           | 1     | BTCPay `apiKey` in merchant config JSON — refused in production posture (see §4)                        |

## 2. Encrypted credential facilities and envelope implementations

| #   | Facility / envelope                                                                                            | Owner module                                                       | Scope            | Storage                                                                                                      | Encryption + key reference                                                                                                                                                                                                                               | Access path (read/decrypt)                                                                                                          | Rotation / revocation                                                                         | Retention                       |
| --- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------- |
| E1  | Social account credentials + OAuth proofs + creator external-video proofs + email-outbox payloads              | `social/security.ts` (`encryptSecret`)                             | Per-site         | `social-accounts.connectionReference` (`enc:` string, field read access `false`); outbox `payloadCiphertext` | AES-256-GCM, `iv:tag:ct`; key `RENEGADE_ENCRYPTION_KEY` (hex-64 or SHA-256-derived); **keyring added by this lane** (`RENEGADE_ENCRYPTION_KEYRING_JSON`, `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID`)                                                            | Server-only: `provider-runtime.ts`, social routes, `email/outbox.ts`; log sanitizer masks `enc:` envelopes incl. key-versioned form | Runbook §1; revocation = delete/replace the social account                                    | Until account/intent is deleted |
| E2  | POD provider API key + webhook secret; BTCPay merchant key (same envelope); podcast stream-profile credentials | `commerce/pod-connection.ts` (`encryptCredential`)                 | Per-site/space   | `pod-connections.encryptedApiKey` / `encryptedWebhookSecret` (fields read access `false` in `Commerce.ts`)   | AES-256-GCM, `iv:tag:ct`; key `RENEGADE_POD_ENCRYPTION_KEY` else `RENEGADE_ENCRYPTION_KEY`; **keyring added by this lane** (`RENEGADE_POD_KEYRING_JSON` / shared ring fallback, `*_ACTIVE_KEY_ID`)                                                       | Server-only: POD adapters, POD webhook route, `Commerce.ts` hook, stream-profile                                                    | Runbook §2; revocation = `disablePodConnection` / credential rotation function                | Until connection is deleted     |
| E3  | Live streaming destination ingest URL + stream key                                                             | `live-media/destination-credentials.ts`                            | Per-room         | Raw SQL table `live_destination_credentials.credential` (bytea)                                              | AES-256-GCM binary `iv‖tag‖ct`, AAD = destination id; key `LIVE_DESTINATION_ENCRYPTION_KEY` (hex-64 only, else unavailable); **keyring added by this lane** (`LIVE_DESTINATION_KEYRING_JSON`, `LIVE_DESTINATION_ACTIVE_KEY_ID`, `RGK2` versioned format) | Server-only: `destinations.ts` (write), `scripts/live-destination-worker.ts` (read)                                                 | Runbook §3; revocation = disconnect deletes the credential row                                | Until destination disconnect    |
| E4  | Extension/provider connection credentials (the keyring **model**)                                              | `extensions/connection-runtime.ts` (`EncryptedCredentialBoundary`) | Per-connection   | Opaque `credentialRef` → envelope store; normal documents carry no secret                                    | AES-256-GCM JSON envelope `{version, keyId, algorithm, iv, ciphertext, tag}`; keyring supplied by embedder (`CredentialKeyring`, base64url 32-byte keys)                                                                                                 | Only through the boundary class; projections strip `credentialRef`/`encryptedSecretRef`                                             | Native: add key, flip `activeKeyId`, re-encrypt; revocation = connection state `revoked`      | Until connection is deleted     |
| E5  | AI provider API keys                                                                                           | `ai/connections.ts` over the E4 boundary                           | Per-site         | `ai-credentials.envelope` (JSON); collection denies all direct access                                        | E4 envelope; keyring from `AI_CREDENTIAL_KEY_BASE64URL` (= `v1`) + `AI_CREDENTIAL_KEYRING_JSON` + `AI_CREDENTIAL_ACTIVE_KEY_ID`                                                                                                                          | Server-only: `connectionCredential()` via `overrideAccess` in module code only                                                      | Native: `rotateAiCredentialEnvelopes()` scans + re-encrypts, failures counted, rows untouched | Until connection is deleted     |
| E6  | Enterprise IdP client secrets                                                                                  | `identity/enterprise-idp.ts` over the E4 boundary                  | Per-connection   | `enterprise-idp-credentials.envelope` (JSON); collection denies all direct access                            | E4 envelope; primary `ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL` (= `v1`); **ring env added by this lane** (`ENTERPRISE_IDP_KEYRING_JSON`, `ENTERPRISE_IDP_ACTIVE_KEY_ID`), mirroring E5                                                                   | Server-only: `resolveEnterpriseIdpSecret()`                                                                                         | Runbook §5; re-encrypts on next secret write or by ring read/write-back                       | Until connection is deleted     |
| E7  | Portable export archives                                                                                       | `portability/contracts.ts`                                         | Per-export       | Operator-held file, never stored server-side                                                                 | AES-256-GCM `{salt, iv, ciphertext, tag, checksum}`; 32-byte key supplied out of band by the caller — **no key id, no stored key**                                                                                                                       | Whoever holds the archive + key                                                                                                     | Re-export only (restore with old key, re-create with new); see finding F-02                   | Operator's archive retention    |
| E8  | Webhook subscription signing secrets                                                                           | `integrations/webhooks.ts`                                         | Per-subscription | **Not stored**: DB holds `secretRef` only; value resolved from env `WEBHOOK_SECRET_<REF>` at delivery time   | n/a (reference pattern)                                                                                                                                                                                                                                  | Server-only delivery path                                                                                                           | Rotate the env value; revocation = delete subscription                                        | Env lifetime                    |

Consumers that reuse E1/E2 rather than holding their own envelope:
creator-studio external-video (E1), email outbox (E1),
podcast-studio stream-profile (E2), BTCPay merchant config (E2).

## 3. Environment-held secrets (no envelope; rotation = provider reissue + env swap + restart)

| Group         | Variables                                                                                                                                                                                                                                               | Scope                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Platform      | `PAYLOAD_SECRET`, `DATABASE_URL` (also `INTEGRATION_DATABASE_URL`, `UPGRADE_MIGRATION_DATABASE_URL` in tooling)                                                                                                                                         | Global                         |
| Envelope keys | `RENEGADE_ENCRYPTION_KEY`, `RENEGADE_POD_ENCRYPTION_KEY`, `LIVE_DESTINATION_ENCRYPTION_KEY`, `AI_CREDENTIAL_KEY_BASE64URL` + `AI_CREDENTIAL_KEYRING_JSON`, `ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL` (+ this lane's ring vars, §2)                      | Global                         |
| Email         | `SMTP_HOST`/`SMTP_USERNAME`/`SMTP_PASSWORD`, `EMAIL_ACCOUNT_POSTMARK_SERVER_TOKEN`, `EMAIL_AUDIENCE_POSTMARK_SERVER_TOKEN`, `EMAIL_ACCOUNT_POSTMARK_WEBHOOK_SECRET`, `EMAIL_AUDIENCE_POSTMARK_WEBHOOK_SECRET`, `EMAIL_WEBHOOK_SECRET`, `RESEND_API_KEY` | Global / per-boundary          |
| Telecom       | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `HTTPSMS_API_KEY` (read in `telecom/tasks.ts`)                                                                                                                                                               | Global                         |
| Commerce      | `COMMERCE_STRIPE_TEST_SECRET_KEY`, `COMMERCE_STRIPE_TEST_WEBHOOK_SECRET`, `COMMERCE_TEST_WEBHOOK_SECRET`, `COMMERCE_DELIVERY_SECRET`, `COMMERCE_GUEST_ORDER_SECRET`, `AFFILIATE_CALLBACK_SECRETS` (JSON map)                                            | Global / test-mode             |
| Social/misc   | `SOCIAL_WORKER_SECRET`, `RENEGADE_POD_SIMULATOR_TOKEN`                                                                                                                                                                                                  | Global                         |
| AI (env path) | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (direct env adapters; DB path is E5)                                                                                                                                                                              | Global                         |
| Creator       | `CREATOR_DUB_KEY`, `CREATOR_TRANSCRIPT_ASSIST_KEY`                                                                                                                                                                                                      | Global                         |
| Live          | `LIVE_CLOUDFLARE_TOKEN`, `LIVE_CLOUDFLARE_KEY_ID`, `LIVE_CLOUDFLARE_PRIVATE_KEY`                                                                                                                                                                        | Global                         |
| Storage       | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (parsed in `core/config.ts`)                                                                                                                                                                                 | Global                         |
| Signing keys  | `ACTIVITYPUB_PRIVATE_KEY_PEM` (+ public/`ACTIVITYPUB_KEY_ID`), `RENEGADE_LINK_PRIVATE_KEY_PEM` (+ `RENEGADE_LINK_KEY_ID`), `RENEGADE_PROVENANCE_SIGNING_KEY`, `RENEGADE_WALLET_SIGNING_KEY` (Ed25519, `provenance/signing.ts`)                          | Global / per-instance identity |

Non-secret env configuration (origins, limits, modes, paths, feature
flags) is out of inventory scope. `.env.example` and
`.env.production.example` carry placeholder values only (checked:
every secret-named entry is empty or a `<redacted>`-style placeholder).

## 4. Plaintext and exposure findings

- **No live critical/high found; the stop-and-report rule was not
  triggered.** No secret is serialized to the browser: zero
  secret-named `NEXT_PUBLIC_*` variables; credential collections
  (`ai-credentials`, `enterprise-idp-credentials`) deny all direct
  access; `connectionReference`, `encryptedApiKey` and
  `encryptedWebhookSecret` fields have read access `false`; public
  projections redact (`redactedApiKey`, `hasWebhookSecret` only).
- **BTCPay plaintext fallback (pre-existing, guarded):**
  `resolveBtcpayApiKey` (`commerce/adapters.ts`) accepts a plaintext
  `apiKey` in merchant config JSON **only outside production** and
  returns `plaintext-in-production` otherwise. The encrypted E2 form
  exists and is the production path. Recorded as finding F-03
  (defence-in-depth: the dev-only plaintext path remains a footgun if
  a non-production posture is mis-set).
- **Dev fallback keys (pre-existing, production fail-closed):** E1 and
  E2 derive a known development key when no key is configured outside
  production. Both throw in production. Unchanged by this lane;
  recorded so the behaviour is on the record.
- **Backups:** operational-backup manifests exclude encryption keys
  and assert non-secret configuration only (`operations/backup.ts`) —
  which is exactly why old-backup restoration needs the retired key
  kept in the operator's secret store (runbook ground rules).

## 5. HF-08 verification trail (at base `70f451f`, before the fix)

HF-08 claim: "Master encryption-key rotation has no documented
procedure; 3 of 4 envelope modules are single-key (no keyring), so
rotating the key orphans existing envelopes absent out-of-band
re-encryption; the extensions module's keyring is the model; the AI
gateway doc already names its re-encryption procedure."

| Module                                  | Verdict at base                                                                                     | Evidence                                                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `extensions/connection-runtime.ts`      | **Keyring-native (the model)** — CONFIRMED                                                          | `CredentialEnvelope.keyId`, `CredentialKeyring`, `keyFor()` throws on missing key                                                |
| `ai/connections.ts`                     | **Keyring-native** — CONFIRMED; re-encryption procedure already implemented + documented in code    | `credentialKeyring()`, `rotateCredentialEnvelope()`, `rotateAiCredentialEnvelopes()`; `tests/unit/ai-credential-keyring.test.ts` |
| `social/security.ts`                    | **Single-key** — CONFIRMED (E1; also serves email outbox + external-video)                          | `getEncryptionKey()` resolved exactly one key; envelope carried no key id                                                        |
| `commerce/pod-connection.ts`            | **Single-key** — CONFIRMED (E2)                                                                     | `resolveKey()` single key; envelope carried no key id                                                                            |
| `live-media/destination-credentials.ts` | **Single-key** — CONFIRMED (E3)                                                                     | `destinationKey()` returns one `Buffer` or null; binary envelope carried no key id                                               |
| `identity/enterprise-idp.ts`            | **Boundary keyring-capable, builder single-key** — partial (not in the original HF-08 count)        | `enterpriseIdpKeyring()` returned only `{v1}`                                                                                    |
| `portability/contracts.ts`              | **Not a key-holding store** — caller-supplied out-of-band key; rotation = re-export by construction | `createPortableArchive(manifest, encryptionKey)`; no env, no storage                                                             |

Net: HF-08 is **CONFIRMED with one precision** — of the five modules
named for review, two were already keyring-native (extensions, AI),
three were single-key (social, POD, live-media), and portability is
not a stored-credential envelope at all. The "3 of 4" count in HARD-00
predates the AI keyring's documentation being counted as the fourth.

## 6. What this lane changed

- **New shared helper** `src/modules/core/credential-envelope.ts`:
  key-ID-versioned keyring for the colon-format text envelopes,
  following the extensions pattern. Legacy envelopes
  (`iv:tag:ct`) decrypt with the ring's `v1` key; versioned envelopes
  (`keyId.iv:tag:ct`, still exactly 3 colon parts) decrypt only with
  the named key; a missing key id throws; `reencryptTextEnvelope`
  migrates an envelope onto the active key and never fabricates a
  replacement on failure. Key derivation (hex-64 or SHA-256) is the
  pre-existing one, preserved verbatim.
- **Social (E1)** now resolves a keyring
  (`RENEGADE_ENCRYPTION_KEYRING_JSON` / `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID`);
  `reencryptSecret` exported; the log sanitizer's `enc:` mask now
  covers the versioned form. Explicit-key callers keep single-key
  semantics; production fail-closed behaviour is unchanged.
- **POD (E2)** likewise (`RENEGADE_POD_KEYRING_JSON` /
  `RENEGADE_POD_ACTIVE_KEY_ID`, falling back to the shared ring vars);
  `reencryptCredential` exported.
- **Live-media (E3)** gains `destinationKeyring()` +
  `encryptDestinationWithKeyring` / `decryptDestinationWithKeyring` /
  `reencryptDestinationWithKeyring`. Versioned binary format is
  `RGK2` magic + key-id length + key id + the unchanged legacy body;
  active `v1` writes the legacy format byte-for-byte in structure.
  Call sites (`destinations.ts`, `live-destination-worker.ts`) use
  the keyring when one is configured and the original functions
  otherwise.
- **IdP (E6)** builder accepts `ENTERPRISE_IDP_KEYRING_JSON` /
  `ENTERPRISE_IDP_ACTIVE_KEY_ID`, mirroring the AI builder; malformed
  ring config fails closed (builder returns null = not configured).
- **Runbook** `docs/operations/encryption-key-rotation.md` covers all
  envelope modules, the AI store, env-only secrets, and old-backup
  restoration (retired keys must outlive the oldest restorable
  backup, because backups exclude keys by design).

## 7. Findings filed (not fixed here)

| ID   | Severity | Finding                                                                                                                                                                                                                                                                                                                                                        |
| ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-02 | P3       | Portability archives carry no key id; rotation is re-export only and a lost key is unrecoverable by design. Adding a key id is an archive **format** change — exact seam: `PortableArchive` type + `createPortableArchive`/`restorePortableArchive` in `src/modules/portability/contracts.ts`. Not done: format changes need their own compatibility decision. |
| F-03 | P3       | BTCPay plaintext `apiKey` config path exists for non-production postures (`resolveBtcpayApiKey`, `src/modules/commerce/adapters.ts`). Production refuses it, but the encrypted facility (E2) exists, so the plaintext path is removable in a future pass.                                                                                                      |

## 8. Tests

New: `tests/unit/hard02-keyring-rotation.test.ts` — **12 tests**:
shared helper (rotate/decrypt-old, tamper rejected, unknown key id
fails closed, bad active id rejected at build), social ring
(rotation, re-encryption migration + idempotence, removed-key fail
closed), POD ring (rotation, migration, tamper, unknown key),
live-media ring (legacy byte-structure compat, rotation, migration +
idempotence, unknown key/tamper/bad config), IdP builder (defaults,
ring + active, fail closed).

Run by this lane (targeted only, per lane resource rules):

- `hard02-keyring-rotation` + `pod-production-key` +
  `ai-credential-keyring`: **21 passed / 21**.
- Adjacent suites (`dist-01-security-and-contracts`, `rc1-17b-security`,
  `soc-sec-1-credential-hygiene`, `security-negative-matrix`,
  `rc1-08a-social-providers`, `rc409-commerce-integrity`,
  `connection-runtime`, `portability-contracts`): **89 passed / 89**.
- Further adjacent suites (`rc321-identity`, `shop-03-pod-fulfillment`,
  `rc1-13b-adapters`, `podcast-studio-live`,
  `external-boundary-security`): **97 passed / 97**. Post-format
  re-run of the new suite + `pod-production-key`: **14 passed / 14**.
- Full-repo `tsc --noEmit` completed with no errors in any file this
  lane changed. Total across this lane's runs: **207 tests passed,
  0 failed**.
