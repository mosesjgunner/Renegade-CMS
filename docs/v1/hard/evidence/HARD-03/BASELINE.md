# V1-HARD-03 — BASELINE (gap state at `70f451f`, re-verified in code)

A read-only inventory worker re-verified every HARD-00 partial against
the code at this lane's base before any change. All five were STILL
OPEN. No live critical/high was found: every real send path was
already fail-closed (telecom live sends require
`TELECOM_ALLOW_OUTBOUND=true` plus credentials; suppression + purpose
consent are re-checked at send time on both channels; `MESSAGING_HALT`
wins at all three adapter-selection choke points). The gaps were
enforcement/completeness gaps, not exploitable-now holes.

## Per-requirement baseline

| Req | State at base | Code evidence                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | OPEN          | `selectTelecomAdapter()` (`src/modules/telecom/tasks.ts`) read Twilio/httpSMS credentials from `process.env` only; no envelope consumption anywhere in the telecom module.                                                                                                                                                                                                                                                                           |
| 2   | OPEN          | `telecomDeliveryTask` dispatched via `adapter.send()` with no preceding `senderReadiness()` call; the only non-test caller was the admin simulate route (emulator). Design trap recorded: both live adapters cap at `degraded`/`registrationStatus: 'pending'` when configured — they can never return `ready`, so a ready-only gate would brick all live telecom.                                                                                   |
| 3   | OPEN          | `rateLimits` declared on all four telecom contracts (`contracts.ts:540-542`); repo-wide grep found zero consumers. `consumeRateLimit` (`src/modules/ai/rate-limit.ts:48`) existed but was wired only to AI/agent seams.                                                                                                                                                                                                                              |
| 5   | OPEN          | `processInboundTelecomMessage` (`src/modules/telecom/service.ts:176`) fully built (STOP/START/HELP, suppression + queued-delivery cancellation); no telecom webhook route existed under `src/app`; both live adapters honestly declared `supportsInboundKeywords: false`. Email-side inbound was already live (signed webhooks).                                                                                                                     |
| 8   | OPEN          | `deliverySafety()` (`src/modules/audience/engine.ts:183`) had exactly two call sites, both in `tests/unit/aud-04-engine.test.ts`. No frequency/quota check existed in the telecom or email delivery tasks; `frequency_cap_exceeded` (`telecom/contracts.ts`) was a dead failure-code union member. No declared frequency cap existed anywhere in the codebase — caps in this lane are lane-declared defaults with env overrides, recorded in RESULT. |

## Corrections to carried assumptions (tree wins)

- There is **no `consumeDbRateLimit`** at this base; the HARD-02
  facility is `consumeRateLimit` in `src/modules/ai/rate-limit.ts`
  (the brief's name was wrong; the facility is real and was reused).
- There is **no `src/modules/core/credential-envelope.ts`**; the
  envelope facilities are `social/security.ts`,
  `extensions/connection-runtime.ts`, `commerce/pod-connection.ts`.
  This lane reused the social envelope, the one HARD-02 extended with
  keyring support.
- **`email-deliveries` has no `site` field** (its sibling
  `telecom-deliveries` does). The frequency count is therefore scoped
  by subscriber (site-bound by construction) or by the site's message
  ids + recipient address. Caught and fixed during implementation,
  before the gauntlet.
