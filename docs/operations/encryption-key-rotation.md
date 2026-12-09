# Master encryption-key rotation

Operator runbook for rotating every Renegade credential-encryption key
without orphaning stored ciphertext. Written for HARD-02 / HF-08.
Companion inventory: `docs/v1/hard/evidence/HARD-02/BASELINE.md`.

## Ground rules

- **Never remove the old key before re-encryption finishes.** Every
  envelope names (or implies) the key that wrote it. Removing a key
  that still has live envelopes orphans those credentials — decryption
  fails closed and the credential must be re-entered by its owner.
- **Fail closed is the design.** A module that cannot decrypt a
  credential refuses to use it; it never falls back to another key and
  never overwrites the stored ciphertext. A failed rotation step
  leaves the stored envelope untouched.
- **Backups do not carry encryption keys** (operational-backup
  manifests exclude them by design). Restoring an old database backup
  therefore restores old envelopes: the keyring in effect at restore
  time must still contain every key id those envelopes name, or the
  affected credentials are unreadable until the old key is restored to
  the ring. Keep retired keys in the operator's secret store until the
  oldest backup that could be restored has aged out.
- Rotate one store at a time, in the order below. Each store's
  procedure is: add new key → flip active → re-encrypt → verify →
  (only then, optionally) retire the old key.

## 1. Shared social / email-outbox envelopes (`RENEGADE_ENCRYPTION_KEY`)

Covers social account `connectionReference` values (`enc:` envelopes in
`Social.ts`), creator-studio external-video proofs, and the email
outbox `payloadCiphertext` (all use `src/modules/social/security.ts`).

1. Generate a new key: `openssl rand -hex 32`.
2. Add it to the ring, keeping the current key as `v1`:
   `RENEGADE_ENCRYPTION_KEYRING_JSON={"v2":"<new key>"}`.
3. Set `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID=v2` and restart. New
   envelopes are written under `v2`; existing `v1` envelopes still
   decrypt.
4. Re-encrypt stored envelopes with `reencryptSecret` from
   `src/modules/social/security.ts` (decrypt-with-ring → encrypt with
   active key), row by row, for: social account connection references
   and any retained email-outbox intents. Rows that fail are counted
   and left untouched — investigate them; do not delete them.
5. Verify: every social account still resolves its provider credential
   and a test email intent decrypts.
6. Retire `v1` only after step 4 reports zero remaining `v1`
   envelopes: remove `RENEGADE_ENCRYPTION_KEY`'s old value by moving
   the new key into it (it becomes the new `v1`) or keep the ring as
   is. Note the OAuth-state HMAC (`generateOAuthState`) uses the raw
   `RENEGADE_ENCRYPTION_KEY` value: rotating it invalidates in-flight
   OAuth state tokens (15-minute lifetime) — expect users mid-connect
   to restart the flow.

## 2. Commerce / POD envelopes (`RENEGADE_POD_ENCRYPTION_KEY`)

Covers POD connection `encryptedApiKey` / `encryptedWebhookSecret`,
BTCPay merchant keys stored in the same envelope form, and
podcast-studio stream-profile credentials (all use
`src/modules/commerce/pod-connection.ts`). Note the fallback: when
`RENEGADE_POD_ENCRYPTION_KEY` is unset these envelopes are keyed by
`RENEGADE_ENCRYPTION_KEY` — rotate both stores together in that case.

1. Generate a new key: `openssl rand -hex 32`.
2. `RENEGADE_POD_KEYRING_JSON={"v2":"<new key>"}` (or the shared
   `RENEGADE_ENCRYPTION_KEYRING_JSON` when the POD key itself falls
   back to the shared key).
3. `RENEGADE_POD_ACTIVE_KEY_ID=v2` (or
   `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID`), restart.
4. Re-encrypt each POD connection's two envelope fields and each
   stored BTCPay `encryptedApiKey` with `reencryptCredential` from
   `pod-connection.ts`. Leave failures untouched and investigate.
5. Verify: a POD connection health check succeeds and the POD webhook
   signature path decrypts the webhook secret.
6. Retire the old key only at zero remaining `v1` envelopes.

## 3. Live destination credentials (`LIVE_DESTINATION_ENCRYPTION_KEY`)

Covers rows of `live_destination_credentials` (binary envelopes with
the destination id as GCM AAD), via
`src/modules/live-media/destination-credentials.ts`.

1. Generate a new key: `openssl rand -hex 32`.
2. `LIVE_DESTINATION_KEYRING_JSON={"v2":"<new key>"}`.
3. `LIVE_DESTINATION_ACTIVE_KEY_ID=v2`, restart the web process and
   the live-destination worker. New credentials are written in the
   key-versioned (`RGK2`) format; legacy rows still decrypt under
   `v1`.
4. Re-encrypt each stored row with
   `reencryptDestinationWithKeyring` (read row → re-encrypt → update
   the same row). Failures leave the row untouched.
5. Verify: an existing destination relays (worker decrypts it) and a
   newly created destination connects.
6. Retire the old key only at zero legacy rows.

## 4. AI credential store (`AI_CREDENTIAL_KEY_BASE64URL`)

Already keyring-native (`src/modules/ai/connections.ts`); the gateway
documentation named this procedure before HARD-02 and it is unchanged.

1. Generate a new key: `openssl rand -base64 32` (base64url, 32 bytes).
2. `AI_CREDENTIAL_KEYRING_JSON={"v2":"<new key>"}`.
3. `AI_CREDENTIAL_ACTIVE_KEY_ID=v2`, restart.
4. Run `rotateAiCredentialEnvelopes` (exported from
   `src/modules/ai/connections.ts`): it scans `ai-credentials`,
   re-encrypts each envelope onto the active key, counts failures and
   leaves failed rows untouched.
5. Verify the summary shows `failed: 0` and a stored AI connection
   tests successfully.
6. Retire `v1` only when the summary shows every envelope already
   current under the new key.

## 5. Extension + enterprise-IdP envelopes (shared boundary)

Both use `EncryptedCredentialBoundary`
(`src/modules/extensions/connection-runtime.ts`), whose envelopes are
JSON objects carrying an explicit `keyId` — rotation is native.

- Extensions: the keyring is supplied by the embedding code; add the
  new key to that ring, flip its `activeKeyId`, re-encrypt each stored
  envelope (decrypt → encrypt) and verify before retiring the old key.
- Enterprise IdP (`enterprise-idp-credentials.envelope`): primary key
  `ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL` is `v1`;
  `ENTERPRISE_IDP_KEYRING_JSON` adds keys and
  `ENTERPRISE_IDP_ACTIVE_KEY_ID` selects the active key. New secrets
  are enveloped on write (`storeEnterpriseIdpSecret`); existing rows
  re-encrypt on their next secret update, or immediately by reading
  each envelope with the ring and writing it back under the active
  key. Verify an IdP login before retiring the old key.

## 6. Portability archives (out-of-band key — no stored key)

`createPortableArchive` / `restorePortableArchive`
(`src/modules/portability/contracts.ts`) take a caller-supplied
32-byte key; Renegade stores neither the key nor a key id. Rotation is
inherently a re-export: restore the archive with the old key, then
create a new archive with the new key. An archive whose key is lost is
unrecoverable by design. Filed as HARD-02 finding F-02: adding a key
id to the archive format is a format change, not a rotation step, and
is not done here.

## 7. Env-only secrets (no envelopes)

`PAYLOAD_SECRET`, `DATABASE_URL`, SMTP/Postmark, Twilio/httpSMS,
Stripe test keys, S3 keys, signing keys (ActivityPub, Renegade Link,
provenance/wallet Ed25519) and webhook secrets are held only in the
environment or referenced by id (`WEBHOOK_SECRET_<REF>`). Rotation is:
issue the replacement at the provider, deploy the new value, restart,
verify, revoke the old value at the provider. Two cautions:

- `PAYLOAD_SECRET` rotation invalidates existing staff sessions/tokens
  signed with it — schedule it.
- Signing-key rotation changes the published public key / `kid`;
  federation and provenance verifiers must see the new public key
  before the old private key is retired.

## After any rotation

- Record: date, store, old key id, new key id, re-encryption counts
  (scanned / rotated / failed), and the backup-retention date before
  which the retired key must stay in the operator secret store.
- Confirm no log line contains an envelope: social log sanitization
  masks `enc:` envelopes including the key-versioned form.
