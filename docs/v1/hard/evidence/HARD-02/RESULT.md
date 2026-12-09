# V1-HARD-02 — Secrets, credentials and provider trust — RESULT

## Verdict

**P0: 0. P1: 0.** No live critical/high issue was found; the
stop-and-report rule was not triggered. All four routed findings are
**FIXED with test proof**: member-auth rate limiting now runs on the
database-backed atomic limiter and fails closed (HF-06); `redact()`
covers key-material names and values, and three duplicate local
redactors were consolidated onto it (HF-07); the three single-key
envelope modules gained key-ID-versioned keyrings modeled on the
extensions/AI pattern, and a master-key rotation runbook now exists
(HF-08); the localization webhook verifier compares HMACs in constant
time and its rotate route no longer returns plaintext secrets (HF-10).
The lane's secret inventory found **no live plaintext leak**: six
DB-backed encrypted credential facilities, six AES-256-GCM envelope
implementations, 40+ secret-bearing env vars, zero secret-named
`NEXT_PUBLIC_*` variables. One guarded dev-only plaintext exception
(BTCPay config apiKey, refused in production posture) is filed as
F-03 (P3), and portability archives' missing key ID is filed as F-02
(P3, an archive format change, not a rotation gap).

Candidate: branch `v1-hard-02-secrets-credentials` on main `70f451f`
(includes PR #226 removing the repo AGENTS.md approvals block and the
dots' PR #225). **The AGENTS.md block was ABSENT in this lane's base**
— the root cause of this lane's two prior guard stops is gone.

## What changed

- **HF-06** — `src/modules/ai/rate-limit.ts`: extracted the minimal
  shared seam `consumeDbRateLimit(pool, scopeKey, limitPerMinute, now)`
  (the identical atomic upsert on `ai_rate_windows`); the existing AI
  gateway `consumeRateLimit` delegates to it with its boolean contract
  unchanged. `src/modules/identity/member-identity.ts`:
  `enforceAuthRateLimit` is now async, takes the pool from
  `source.db.pool` (the `consumeIdentityToken` pattern), consumes
  scope `member-auth:<clientKey>:write` at 30/min, and **fails closed**
  (`allowed: false, retryAfter: 60`) when the pool is missing or the
  query throws. The four member-auth routes (magic-link request,
  passkey login options/complete, recovery-codes use) now resolve the
  Payload instance first, then `await` the limiter, preserving
  throttle-before-body-parse ordering.
- **HF-07** — `src/modules/core/logging.ts`: `sensitiveKey` extended
  with `bearer`, `passphrase`, `credentials?`, `api[-_]?key`,
  `encryption[-_]?key`, `private[-_]?key`, `signing[-_]?key`,
  `access[-_]?key`, `session[-_]?key`, `\bjwt\b`; `inlineSecret`
  extended with the same key-material names and a widened separator
  class so JSON-style `"apiKey": "…"` strings are caught. Bare `key`
  is deliberately not matched (`monkey`, `keyName` pass through —
  tested). Because `configuredSecretValues` reuses `sensitiveKey`,
  env vars like `STRIPE_API_KEY` now also feed value-splitting. The
  three true duplicate redactors in `extensions/contracts.ts`,
  `extensions/lifecycle.ts`, `extensions/registry.ts` now route
  through the shared `redact()`. Two local sanitizers were left in
  place with documented distinct semantics: editorial
  `sanitizeErrorLog` (null passthrough, `***REDACTED***` marker
  asserted by existing tests, URI-userinfo patterns) and social
  `sanitizeSocialLog` (domain-specific `enc:` envelope masking).
- **HF-08** — new shared helper `src/modules/core/credential-envelope.ts`
  for the colon-format text envelopes: legacy `iv:tag:ct` decrypts as
  ring `v1`; versioned `keyId.iv:tag:ct` decrypts only with the named
  key; an unknown key ID fails closed; `reencryptTextEnvelope`
  migrates envelopes and never fabricates a replacement on failure;
  the pre-existing key derivation (hex-64 / SHA-256) is preserved
  verbatim. Keyrings added: social
  (`RENEGADE_ENCRYPTION_KEYRING_JSON` / `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID`,
  `reencryptSecret` exported; the `enc:` log mask extended to the
  versioned form — this also covers the email outbox and
  external-video proofs that reuse the social envelope), POD
  (`RENEGADE_POD_KEYRING_JSON` / `RENEGADE_POD_ACTIVE_KEY_ID` with
  shared-ring fallback, `reencryptCredential` exported; also covers
  BTCPay/stream-profile reuse), live-media (`destinationKeyring()`;
  the versioned binary format is an `RGK2` magic + key-id header over
  the unchanged legacy body; active `v1` writes keep the legacy
  structure; both call sites use the ring when configured), and the
  enterprise IdP builder (`ENTERPRISE_IDP_KEYRING_JSON` /
  `ENTERPRISE_IDP_ACTIVE_KEY_ID`, mirroring the AI builder; malformed
  ring config fails closed). Extensions and AI were already
  keyring-native at base. Rotation procedure documented in
  `docs/operations/encryption-key-rotation.md`, covering every store
  plus the old-backup rule (backups exclude keys by design, so retired
  keys must outlive the oldest restorable backup).
- **HF-10** — `src/modules/editorial/localization/webhooks.ts`: the
  verifier hashes both sides with SHA-256 to fixed length and compares
  with `crypto.timingSafeEqual` (length-mismatch safe); new exported
  `publicSubscription()` strips `primarySecret`/`secondarySecret` and
  reports `hasPrimarySecret`/`hasSecondarySecret`.
  `src/app/(frontend)/api/admin/webhooks/route.ts`: the rotate-secret
  response returns `publicSubscription(rotated)`; the stored
  subscription still rotates unchanged. The pre-existing FLOW-05
  integration assertion that the response echoes both plaintext
  secrets was updated to assert their absence (rotation itself is
  proven by the signed test dispatch that follows it in the same
  test).
- **Privileged-call baseline** — `docs/rc4/privileged-call-baseline.json`
  regenerated through the repo's own tooling
  (`scan-privileged-calls.mjs --write-baseline`) after the RC4-14
  ratchet flagged the lane's own keyring env reads; the diff is
  exactly two count entries (`pod-connection.ts` processEnv 3 → 10,
  `social/security.ts` 8 → 12) and the two justifications were
  extended to name the keyring variables. Scanner re-run: PASS.
- **Tests** — new: `tests/unit/member-auth-rate-limit.test.ts` (4),
  `tests/unit/hard02-keyring-rotation.test.ts` (12),
  `tests/unit/localization-webhook-security.test.ts` (6);
  extended: `tests/unit/logging.test.ts` (+4),
  `tests/unit/member-passkey.test.ts` (throttle test moved to the
  async pool-fake contract); updated:
  `tests/integration/flow-05-localization-pass-gate.integration.test.ts`
  (rotate-response contract, above).
- **Evidence** — `docs/v1/hard/evidence/HARD-02/`: `SCOPE.md`,
  `BASELINE.md` (the full secret inventory), `control-matrix.csv`
  (13 controls, HC2-01…HC2-13).

## Verification trails (per finding)

- **HF-06** re-verified at `70f451f` before fixing:
  `member-identity.ts:200` consumed the in-memory `Map` limiter whose
  own comment calls it a "Process-local fallback". Proof of the fix:
  the new unit suite models two processes as two independent pool
  objects over one shared store — 20 consumes from A + 15 from B hit
  exactly one shared 30/min budget (the 31st is denied); per-key
  budgets and remaining counts are exact; no-pool and throwing-pool
  cases both fail closed. The AI gateway's enforcement suite
  (`rc408-ai-enforcement`) passes unchanged against the extracted seam.
- **HF-07** re-verified: the base regex matched none of
  apiKey/encryptionKey/privateKey/signingKey/accessKey/passphrase/
  credentials/jwt/sessionKey. Proof: object fields and inline
  `apiKey: …` / `private_key=…` / `Bearer …` strings are redacted;
  non-sensitive fields pass through; configured-secret value-splitting
  works via the new env names; every pre-existing redact consumer
  suite re-ran green.
- **HF-08** re-verified with one precision on HARD-00's count:
  extensions is the keyring model and AI was already keyring-native
  with an implemented re-encryption path (`rotateAiCredentialEnvelopes`);
  social, POD and live-media were single-key with no key ID and no
  procedure; the enterprise IdP envelope is boundary keyring-capable
  but its env builder was single-`v1` (not in the original count);
  portability is **not** a key-holding envelope — its key is
  caller-supplied out-of-band, so rotation is re-export by
  construction (F-02 covers its missing key ID). Proof: 12 new tests
  cover encrypt-with-new/decrypt-with-old after rotation, tamper
  rejection, unknown-key-ID fail-closed, legacy-envelope decryption,
  and re-encryption migration + idempotence across the shared helper,
  social, POD, live-media and the IdP builder.
- **HF-10** re-verified: `primarySig === signature` /
  `secondarySig === signature` in the verifier, and the rotate case
  returned `{ success: true, subscription: rotated }` with both
  plaintext secrets; neighboring cases in the same route return no
  credential material, so metadata-only is the route's own convention.
  The route is staff-gated via `resolveOperatorGrantContext`, so this
  stayed the assigned P2, not an unauthenticated leak. Proof: 6 new
  unit tests (valid primary, valid secondary during rotation,
  wrong-secret, tampered payload, tampered signature; rotated
  `publicSubscription` JSON contains neither the new nor the old
  secret and reports the `has*` flags accurately) plus the updated
  FLOW-05 integration case end to end.

## Findings register

| ID    | Sev | Owner        | Finding                                                                                                                                                                                                                      |
| ----- | --- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HF-06 | P2  | HARD-02      | **FIXED in this lane** — member-auth rate limiting was process-local. DB-backed shared limiter + fail-closed, proof above.                                                                                                   |
| HF-07 | P2  | HARD-02      | **FIXED in this lane** — `redact()` missed key-material names/values; three duplicate redactors consolidated; two distinct-semantics sanitizers left in place with reasons recorded.                                         |
| HF-08 | P2  | HARD-02      | **FIXED in this lane** — keyrings for social/POD/live-media/IdP builder; rotation runbook written. Extensions + AI were already keyring-native.                                                                              |
| HF-10 | P2  | HARD-02      | **FIXED in this lane** — constant-time HMAC comparison; rotate response no longer returns plaintext secrets; the one test asserting the old echo was updated to assert its absence.                                          |
| F-02  | P3  | HARD-02 next | Portability archives carry no key ID; adding one is an archive **format** change (seam: `PortableArchive` + create/restore in `src/modules/portability/contracts.ts`), not a rotation fix. Filed, not forced.                |
| F-03  | P3  | HARD-02 next | BTCPay accepts a plaintext `apiKey` in merchant config JSON **only outside production** (`plaintext-in-production` refusal otherwise). The dev-only path is removable in a future pass; no production exposure exists today. |

## Gauntlet (final tree, solo, serial; sequenced around PERF-01/PERF-02)

- **Fresh migrations: PASS** — full chain on an empty
  `*_release_acceptance` database ("Fresh migration acceptance
  passed"). Run on both environments (see note below).
- **Fixture seed: PASS** (`db:seed`, `ALLOW_FIXTURE_SEED=true`), both
  environments.
- **Upgrade migrations: PASS** — rehearsal from the rc4-01 state
  (`20261126_120000_rc3_ce_monetization`) to current, **zero data
  loss**, at stock PostgreSQL defaults
  (`max_locks_per_transaction=64` verified by SHOW; never raised).
- **format:check: PASS** — repo-wide (`prettier --check .`), pinned
  Prettier, including every shipped file (`.ts`, `.md`, `.json`,
  `.csv`-adjacent docs).
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0.
- **typecheck: PASS** — `node scripts/typecheck.mjs`, exit 0 (the
  generated `next-env.d.ts` churn was reverted before commit).
- **unit: PASS — 3,602 / 3,602 tests, 429 files.** First full run was
  3,601/3,602: the sole failure was the RC4-14 privileged-call ratchet
  counting this lane's own keyring env reads; resolved by the baseline
  regeneration described above, after which the ratchet test passed
  standalone (5/5) and the full suite re-ran clean.
- **integration (lane surfaces): PASS** — 10 targeted files
  (`ux03-member-recovery`, `rc321-identity-journey`,
  `rc415-identity-chain`, `hard01-recovery-code-cas`,
  `ai-control-plane`, `extensions-lifecycle`,
  `flow-05-localization-pass-gate`, `cre08-live-media`,
  `commerce-runtime-acceptance`, `rc415-jobs-webhooks-faults`):
  9 files passed, 1 skipped (ai-control-plane's single test is a
  documented skip); 34 tests passed, 1 skipped, 0 failed.
- **Production build / smoke / browser: NOT RUN locally** — VM ~6 GB;
  CI arbitrates after the owner's merge.

Environment note: the VM was replaced **twice** during this lane. The
first replacement preceded setup (a sibling lane's env rebuild was in
progress; PG came up mid-setup). The second landed mid-integration:
the run was killed with `/tmp` wiped, so the environment was rebuilt
from scratch (PostgreSQL 16.16 reinstalled, role and acceptance
databases recreated from the `18b-mig.env` credentials, stock defaults
re-verified) and fresh migrations + seed + the full targeted
integration set were re-run green on the final tree in the rebuilt
environment. The first integration attempt in the rebuilt environment
failed on missing relations because the acceptance database was still
empty; migrating and seeding it (the standard pre-run step) resolved
every one of those failures — they were environmental, not code. The
`rc404-env.local` PG password remains stale (pre-existing env-file
disagreement); this lane used `18b-mig.env` throughout.

## NOT RUN / limits

- Production build, smoke, browser journeys: NOT RUN locally (above).
- The full integration suite (181 files) was NOT RUN; the 10-file
  targeted set covers every surface this lane changed (member-auth,
  identity, AI limiter, extensions, localization webhooks, live-media
  credentials, POD/commerce, jobs/webhooks faults).
- Live provider reauthorization and real-key rotation against actual
  provider accounts: NOT RUN — no live credentials exist in this
  environment by design; rotation is proven against the envelope
  fixtures and documented for operators in the runbook.
- Old-backup restoration with retired keys: documented as an operator
  rule in the runbook (retired keys must outlive the oldest restorable
  backup); a restore drill against a real pre-rotation backup is
  HARD-09's surface, not this lane's.
- Owner decisions: none enacted.
