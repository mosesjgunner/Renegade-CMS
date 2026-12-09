# V1-HARD-03 — Communications safety (RC4-07 closure) — RESULT

## Verdict

**P0: 0. P1: 0.** No live critical/high issue was found; the
stop-and-report rule was not triggered. All five RC4-07 partials
carried into this lane were closed with test proof, with two bounded
remainders filed rather than relabeled: per-site DB-managed telecom
credential administration (F-01, P3) and the email adapters' ungated
`senderReadiness()` (F-02, P3). The inventory re-verified every
partial in code at the base before any change (see BASELINE.md).

Candidate: branch `v1-hard-03-comms-closure` on main `70f451f`.
Owner standing rule honored throughout: **live newsletter sending
remains HELD** — no live send path was enabled, `EMAIL_MODE` and the
email-pauses machinery are untouched, and every proof runs on the
development capture sink or the telecom emulator.

## Closure per requirement

- **Req 1 — CLOSED (consumption); remainder filed.** Telecom
  credential reads now support the installation's AES-256-GCM
  envelope: `TWILIO_AUTH_TOKEN_ENC` / `HTTPSMS_API_KEY_ENC`
  (`enc:` + `encryptSecret(...)` from `social/security.ts`) take
  precedence over the plaintext variables in both
  `selectTelecomAdapter()` and the webhook secret resolvers, and any
  decryption failure fails closed (disabled adapter / unconfigured
  webhook) — never a silent plaintext fallback. Plaintext env remains
  supported as the deployment-secret form, consistent with how email
  boundary credentials are config-held. What remains unbuilt is
  per-site DB-managed credential administration (a collection +
  operator surface); filed as F-01, not claimed.
- **Req 2 — CLOSED.** `telecomDeliveryTask` now calls
  `adapter.senderReadiness(sender)` after adapter selection (and
  after unknown-outcome reconciliation) and before the `sending`
  transition. `unconfigured` / `carrier-blocked` persist
  `failed` with outcome `sender_not_ready` and return without a send
  attempt or a job retry. Gate semantics were designed against a
  verified trap: both live adapters return `degraded` with
  `registrationStatus: 'pending'` when configured and can never
  return `ready` today, so `degraded` proceeds — and the readiness
  status (+ registration status) is recorded in the accepted-send
  outcome, making the originator state part of the delivery record.
- **Req 3 — CLOSED.** The declared per-provider `rateLimits` now
  have a dispatch consumer: the telecom task consumes the existing
  atomic DB limiter (`consumeRateLimit`, `ai_rate_windows`) at scope
  `telecom:<provider>:<siteId>` with a per-minute budget of
  `messagesPerSecond * 60`. Refusal defers exactly like quiet hours
  (status `queued`, `scheduledFor` at the next minute boundary,
  job re-queued with `waitUntil`, outcome `provider_rate_limited`).
  A comment in the task records that `maxBurst` is advisory under
  fixed-window semantics. No parallel limiter was created.
- **Req 5 — CLOSED.** New authenticated provider webhook route
  `api/telecom/webhook/[provider]` (Twilio + httpSMS): the existing
  inbound flood shed runs first; Twilio callbacks are validated with
  the real `X-Twilio-Signature` HMAC-SHA1 scheme, httpSMS callbacks
  by the account API key in the `x-api-key` header (the credential
  the adapter itself authenticates API calls with); both fail closed
  (503) when unconfigured. Site resolution is delivery history →
  request host → single-site install; unresolved events are refused
  rather than guessed into a tenant. Authenticated events feed the
  pre-existing `processInboundTelecomMessage` — no second ingestion
  path was built. Both adapters' `supportsInboundKeywords` now
  honestly read `true`, with comments updated. Live carrier proof
  (the owner's Twilio/httpSMS accounts and console configuration)
  remains owner-side, the same status as every provider leg.
- **Req 8 — CLOSED (core enforcement).** `deliverySafety()` is
  consulted by `emailDeliveryTask` with real inputs immediately
  before the `sending` transition: consent/suppression verdicts
  coincide with the existing eligibility gate (a fresh suppression
  read also closes the gate-to-dispatch race); **address health**
  (a `bounce`/`invalid` governing suppression) now blocks
  transactional sends too, as a deliverability fact rather than a
  preference; the **frequency cap** defers marketing deliveries at
  `AUDIENCE_MARKETING_SUBSCRIBER_DAILY_CAP` (default 4 per rolling
  24 h per subscriber per site) with `nextAttemptAt` at the window
  slide; the provider-capability verdict now fires before the
  sending transition with the pre-existing outcome code. Telecom
  gained the matching per-recipient bound: marketing sends fail
  with the previously dead code `frequency_cap_exceeded` at
  `TELECOM_MARKETING_RECIPIENT_DAILY_CAP` (default 6 per 24 h per
  recipient per site); transactional/alerts are exempt as
  user-initiated traffic. Both caps are lane-declared defaults with
  env overrides — the plan-specific quota values of req 8's managed
  tier belong to the managed-hosting layer, which now has working
  enforcement seams to bind to. The plan's concurrency acceptance
  (10 concurrent requests at a quota boundary) is proven against
  the real DB.

## What changed

- `src/modules/telecom/tasks.ts` — `_ENC` secret resolution in
  `selectTelecomAdapter()`; readiness gate, marketing frequency cap
  and provider rate-limit consumption in `telecomDeliveryTask`
  (steps 5b–5d, after reconciliation, before the sending
  transition); exported `telecomMarketingRecipientDailyCap()`.
  One deviation, recorded: when the Payload double has no
  `db.pool` (non-database contract tests only — production Payload
  is always DB-backed), the limiter call falls back to the
  `FixedWindowRateLimiter` exported from the same
  `ai/rate-limit.ts` module, following the execution-lock module's
  own documented convention. Enforcement is never silently skipped;
  no parallel limiter was created and `ai/rate-limit.ts` is
  unmodified.
- `src/modules/telecom/inbound-webhook.ts` (new) — provider secret
  resolution (same envelope rule as the send path), Twilio
  signature verification, Twilio/httpSMS payload parsing, site
  resolution, and the ingestion entry that calls
  `processInboundTelecomMessage` per resolved site.
- `src/app/(frontend)/api/telecom/webhook/[provider]/route.ts`
  (new) — the route described under Req 5.
- `src/modules/telecom/real-provider.ts`,
  `src/modules/telecom/httpsms-provider.ts` —
  `supportsInboundKeywords: true` with honesty comments updated.
- `src/modules/audience/engine.ts` — `MARKETING_SEND_WINDOW_HOURS`
  and `marketingSubscriberDailyCap()` next to `deliverySafety()`.
- `src/modules/audience/tasks.ts` — the `deliverySafety()` gate in
  `emailDeliveryTask` described under Req 8. Mid-build correction:
  `email-deliveries` has no `site` field, so the frequency count is
  scoped by subscriber or by the site's message ids + recipient.
- `docs/rc4/privileged-call-baseline.json` — regenerated through the
  repo's own tooling after the RC4-14 ratchet flagged this lane's
  new privileged calls (audience/tasks overrideAccess 13 → 19,
  telecom/tasks 13 → 17, new entry for inbound-webhook.ts);
  justifications extended to name the HARD-03 additions. Scanner
  re-run: PASS; ratchet test 5/5.
- Tests (all new): `tests/unit/hard03-telecom-dispatch.test.ts` (9),
  `tests/unit/hard03-inbound-webhook.test.ts` (15),
  `tests/integration/hard03-telecom-limits.integration.test.ts` (1),
  `tests/integration/hard03-telecom-webhook.integration.test.ts` (4),
  `tests/integration/hard03-email-frequency.integration.test.ts` (3).

## Findings register

| ID   | Sev | Owner                                | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | --- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-01 | P3  | HARD-02 follow-on / managed hosting  | Per-site DB-managed telecom credential administration (collection + operator UI) is not built. Req 1 is closed for credential _consumption_ (envelope-backed, fail-closed); credential _administration_ remains env-based, as with email boundary credentials.                                                                                                                                                                                                                                                                                         |
| F-02 | P3  | HARD-03 follow-on                    | The email adapters' `senderReadiness()` is still not called on the email send path. Rationale for not wiring it here: the SMTP implementation performs a live `transport.verify()` per call (a per-send provider round-trip), its `unconfigured` case (no sender configured) already fails at the boundary, and the audience path's originator identity is enforced via boundary sender + purpose headers + the deliverySafety provider-capability verdict. A cheap readiness seam (cached/config-only check) is the right shape if this is picked up. |
| F-03 | P3  | HARD-13 cleanup                      | Provider-secret resolution logic exists in two seams (`selectTelecomAdapter` in telecom/tasks.ts and the resolvers in telecom/inbound-webhook.ts) implementing the same envelope rule. Consolidation candidate; both are fail-closed and test-covered today.                                                                                                                                                                                                                                                                                           |
| F-04 | P3  | HARD-03 follow-on (owner-side proof) | httpSMS webhook authentication expects the account API key in the `x-api-key` header. If the owner's httpSMS webhook configuration cannot present that header, live httpSMS ingestion will need the provider's documented signing scheme instead. Route behavior is proven locally; live carrier configuration is owner-side like every provider leg.                                                                                                                                                                                                  |

## Gauntlet (final tree, solo, serial)

- **Fresh migrations: PASS** — full chain on an empty
  `*_release_acceptance` database ("Fresh migration acceptance
  passed").
- **Fixture seed: PASS** (`db:seed`, `ALLOW_FIXTURE_SEED=true`).
- **Upgrade migrations: PASS** — rehearsal from the rc4-01 state
  (`20261126_120000_rc3_ce_monetization`) to current, **zero data
  loss**, at stock PostgreSQL defaults
  (`max_locks_per_transaction=64` verified by SHOW; never raised).
  The leg needs `UPGRADE_MIGRATION_DATABASE_URL` pointed at the
  `renegade_upgrade_acceptance` database; supplied from the lane env.
- **format:check: PASS** — repo-wide (`prettier --check .`), pinned
  Prettier; four lane files were reformatted by the pinned Prettier
  before the check passed.
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0.
- **typecheck: PASS** — `node scripts/typecheck.mjs`, exit 0 (the
  generated `next-env.d.ts` churn was reverted before commit).
- **unit: 3,598 / 3,600 on the full run** — the only 2 failures were
  the RC4-14 privileged-call ratchet counting this lane's own new
  privileged calls; resolved by the baseline regeneration described
  above, after which the ratchet file re-ran **5/5 PASS** and the
  scanner reports PASS. No other test failed.
- **integration (lane surfaces): PASS — 11 files, 48 tests:**
  the 3 new HARD-03 files (8 tests) plus `aud-08` audience pass
  gate, `audience-dispatch-concurrency`, `rc319` campaign journey,
  `aud-09d` automation journey closure, `aud-public-subscription`
  journey, `ux09` communications review, and both RC3 email
  isolation suites. The telecom unit set (56 tests incl. the new
  dispatch file) also passed inside the full unit run.
- **Production build / smoke / browser: NOT RUN locally** — VM
  ~6 GB; CI arbitrates after the owner's merge.

Environment note: the VM was not replaced during this lane and
PostgreSQL stayed up throughout; no environment rebuild was needed.
PERF-03, the sibling lane on this VM, was stopped at the runtime
execution-risk guard before this lane's gauntlet and ran no heavy
legs concurrently; the contention rule was nevertheless checked
before every heavy leg. The `rc404-env.local` PG password remains
stale (pre-existing env-file disagreement); this lane used
`18b-mig.env` throughout.

## NOT RUN / limits

- Production build, smoke, browser journeys: NOT RUN locally
  (above).
- The full integration suite (181 files) was NOT RUN; the 11-file
  targeted set covers every surface this lane changed (telecom
  dispatch, telecom webhook ingestion, audience email delivery,
  automation/subscription journeys that funnel into the same task,
  dispatch concurrency, email boundary isolation).
- Live provider proof (real Twilio/httpSMS delivery, real carrier
  STOP reaching the new route, real SMTP/Postmark sends): NOT RUN —
  no live credentials exist in this environment by design, and live
  newsletter sending remains HELD by the owner's standing rule.
- Account-mail outbox (`email/outbox.ts` dispatch) was inventoried
  but not modified: its sends already route through the boundary
  selector with halt + pause checks, and the deliverySafety gate
  was scoped to the audience delivery task that RC4-07's
  requirements target. See F-02 for the related readiness note.
- Owner decisions: none enacted.
