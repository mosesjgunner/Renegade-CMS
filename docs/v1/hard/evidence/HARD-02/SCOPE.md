# V1-HARD-02 — Secrets, credentials and provider trust — SCOPE

Candidate: branch `v1-hard-02-secrets-credentials` on main `70f451f`.
Worker B lane. This file states the lane's exact claims, paths and
exclusions. The coordinator writes `RESULT.md` after the gauntlet;
this lane deliberately does not.

## Claims

1. **Secret inventory.** Every secret class in the codebase is
   inventoried in `BASELINE.md`: environment-held secrets, encrypted
   credential facilities (module, storage, key reference), and every
   AES-256-GCM envelope implementation — with scope, access path,
   rotation/revocation and retention per row.
2. **No client-bundle exposure.** No secret is reachable from a client
   bundle: there is no `NEXT_PUBLIC_*` variable naming a secret, key,
   token or password anywhere in `src/`, and encrypted credential
   collections deny all direct Payload access.
3. **HF-08 re-verified, then fixed where the seam is clean.** Master
   encryption-key rotation at base `70f451f` is re-verified module by
   module in `BASELINE.md`. The single-key text/binary envelope
   modules (social, commerce/POD, live-media) gain key-ID-versioned
   keyring support following the extensions/AI pattern; the
   enterprise-IdP keyring builder gains the same env surface as the AI
   builder. Back-compat is a hard constraint: every envelope written
   before this change decrypts after it.
4. **A written master-key rotation procedure exists** for every
   envelope module and the AI credential store, including old-backup
   restoration implications: `docs/operations/encryption-key-rotation.md`.
5. **Fail closed.** An envelope naming a key that is not in the
   configured ring is never decrypted with another key, and rotation
   helpers never overwrite stored ciphertext on failure.

## Paths in scope

- Envelope modules: `src/modules/social/security.ts`,
  `src/modules/commerce/pod-connection.ts`,
  `src/modules/live-media/destination-credentials.ts` (+ call sites
  `src/modules/live-media/destinations.ts`,
  `src/scripts/live-destination-worker.ts`),
  `src/modules/extensions/connection-runtime.ts` (model, unchanged),
  `src/modules/ai/connections.ts` (already keyring-native, unchanged),
  `src/modules/identity/enterprise-idp.ts` (keyring builder only),
  `src/modules/portability/contracts.ts` (reviewed; no code change —
  finding F-02).
- New shared helper: `src/modules/core/credential-envelope.ts`.
- Inventory sweep: all `process.env.*` reads under `src/`, all
  credential-bearing collections under `src/collections/`, and
  `.env.example` / `.env.production.example`.
- Tests: `tests/unit/hard02-keyring-rotation.test.ts` (new) plus the
  pre-existing targeted suites named in `BASELINE.md`.
- Docs: this evidence directory and
  `docs/operations/encryption-key-rotation.md`.

## Exclusions

- No live provider calls, no real credentials handled or recorded; all
  test keys are synthetic constants.
- No owner decisions enacted (no key is actually rotated; no
  production configuration is changed).
- Portability archive wire format is **not** changed (F-02).
- Provider-trust behaviour beyond credential storage (adapter receipt
  honesty, rate limits, SSRF) belongs to HARD-00/HARD-03 records and
  is inventoried here only where it holds a secret.
- The full unit suite and production build (the gauntlet) are the
  coordinator's step, not this lane's.
