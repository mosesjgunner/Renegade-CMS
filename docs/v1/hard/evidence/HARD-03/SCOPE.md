# V1-HARD-03 — Communications safety (RC4-07 closure) — SCOPE

Lane: V1-HARD-03, from `v1-hardening-master-plan-adopted-2026-12-05.md`
§HARD-03. Base candidate: GitHub main
`70f451f207359d9becb089e872152431efd1323e`. Branch
`v1-hard-03-comms-closure`.

## Claims under test

Close the five RC4-07 partials that HARD-00 re-verified in code (its
STATE-OF-RECORD is this lane's core input):

1. **Req 1 — secure credential storage (telecom):** Twilio/httpSMS
   credentials were env-only while social/connection credentials use
   the AES-256-GCM envelope.
2. **Req 2 — identifiable originator:** `senderReadiness()` exists on
   every telecom adapter but the telecom send task never called it
   before sending.
3. **Req 3 — rate limits per user/instance/provider:** telecom
   per-provider `rateLimits` declarations had no dispatch consumer;
   shared limiters were process-local.
4. **Req 5 — unsubscribe/suppression live ingestion:** send-time
   suppression existed, but inbound STOP had no provider webhook
   route; the fully built processor was reachable only from the
   operator-authenticated admin simulate route.
5. **Req 8 — managed quotas + abuse monitoring:** `deliverySafety()`
   was a pure function no send path called; telecom had no quota at
   all.

## In scope

- Telecom delivery task: sender-readiness gate, per-provider rate
  limit consumption through the existing atomic DB limiter,
  per-recipient marketing frequency cap.
- Telecom credential consumption (send path + webhook) through the
  existing AES-256-GCM envelope facility.
- Provider webhook route for Twilio + httpSMS inbound ingestion,
  feeding the existing `processInboundTelecomMessage`.
- Audience email delivery task: `deliverySafety()` consulted with
  real inputs (consent, suppression, address health, frequency,
  provider capability) before provider handoff.
- Tests at unit and integration level for every new enforcement,
  including the plan's quota-boundary concurrency case.

## Out of scope / standing constraints

- **Live newsletter sending remains HELD** (owner rule). No live send
  path was enabled; all proof is on local sinks/emulators. EMAIL_MODE
  and the email-pauses machinery are untouched.
- No owner decision was enacted. No new limiter, queue, or credential
  store was created where an existing facility serves (plan §1): the
  rate limiter is `consumeRateLimit` (`src/modules/ai/rate-limit.ts`,
  table `ai_rate_windows`, namespaced scope keys); the envelope is
  `src/modules/social/security.ts`.
- Per-site DB-managed credential administration (collection + UI) is
  NOT built; filed as a remainder (see RESULT findings).
- Production build/smoke/browser are NOT RUN locally (VM ~6 GB); CI
  arbitrates after the owner's merge.
