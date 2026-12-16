# SOI-13A — Assisted transport capability record

**Date:** 2026-12-15 · **Base:** `8b89d82c` (refs/gh/main)
**Spec:** SOI-13A (X free assisted operations) + SOI-13A-M addendum
(media/link handoff). Contracts: SOI-01 `CONTRACTS.md` (staged).

## M0 audit — reuse / extend / missing

| Item                                    | Class                  | Path / note                                                                                                                                                                                                |
| --------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manual-handoff parking + payload        | REUSE                  | `src/modules/social/tasks.ts` (`executeSocialQueueItem` parks `manual-handoff` items with the approved copy/link/attachments; no provider request, no attempt row)                                         |
| Operator-reported completion writer     | REUSE                  | `completeManualHandoff` in `tasks.ts` — the only writer of `deliveryMethod: 'manual-handoff'` external posts; assisted reported-published routes through it                                                |
| Provider resolver + CSI-03 promotion    | REUSE                  | `src/modules/social/provider-runtime.ts` (`socialProviderFor`) — direct-api stays exactly this path                                                                                                        |
| Approval hash / idempotency             | REUSE                  | `socialHash`, `socialIdempotencyKey` in `contracts.ts`; workbench rechecks the hash at prepare and at every recorded action                                                                                |
| Media publishability / rights gate      | REUSE                  | `assertMediaIdsPublishable` in `src/modules/media/workflow.ts`; media rows carry `checksum`, `mimeType`, `originalFilename`, `altText`, `sizeBytes` (`src/collections/Publishing.ts` MediaAssets)          |
| X weighted counting                     | EXTEND                 | `XAdapter.calculateEffectiveCharacters` counts URLs at 23 but is a flat `.length` count otherwise; the toolkit implements the documented weighted rules (CJK double-weight) in `assisted-intents.ts`       |
| SEO / link-card metadata                | EXTEND                 | `discoveryToMetadata` in `src/modules/public/discovery.ts` already emits OG + Twitter card metadata for eligible public content only; SOI-13A-M4 adds `og:type` — no parallel landing store                |
| ACQ tracked links / campaigns           | REUSE                  | `src/modules/social/acquisition.ts` (ACQ-01A contract); work items link to campaigns only by explicit operator selection                                                                                   |
| Inbound envelope / conversation records | MISSING (by design)    | SOI-02 scope. 13A.4 ships the bounded manual surface (`social-work-items`) on the frozen §4 pattern instead of a second inbox                                                                              |
| Per-account API spend ledger            | EXTEND → built minimal | SOI-01 row 36 MISSING; 13A.6 builds the CONTRACTS §9 minimal form (`social-api-spend`)                                                                                                                     |
| PWA web-app manifest / share target     | MISSING                | No web-app manifest exists in the product (APP-00 territory). The workbench capture box accepts shared `title`/`text`/`url` params today; manifest registration is a named follow-up, not a 13A dependency |

## Transport capability matrix — X (per action)

Evidence levels per SOI-13A.1: `assisted`, `direct-api`,
`managed-api`, `unsupported`, `not-verified`. Full machine-readable
form: `X_ACTION_CAPABILITIES` in
`src/modules/social/assisted-transport.ts`.

| Action                 | Best transport | Operator-reported? | Note                                                                                                                                     |
| ---------------------- | -------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| publish                | assisted       | yes                | Web Intent composer; no media attach, no account selection, no completion callback. Direct-api posts unattended with a provider receipt. |
| reply                  | assisted       | yes                | Intent targets an exact post ID; operator confirms in X.                                                                                 |
| repost / like / follow | assisted       | yes                | Intent links only; no automatic action is ever taken.                                                                                    |
| native-schedule        | assisted       | yes                | Operator picks the time inside X; Renegade never fires links at the scheduled time.                                                      |
| read-replies           | direct-api     | no                 | No free assisted read; manual capture (share/paste) or API reads behind the spend ledger.                                                |
| search                 | assisted       | yes                | Saved-search launchers; nothing is fetched or counted.                                                                                   |
| direct-message         | assisted       | yes                | Native messages surface only; no text prefilled or captured.                                                                             |
| read-metrics           | not-verified   | —                  | No assisted surface; first-party outcomes are the conversion record.                                                                     |

Managed transport: **disabled everywhere** — routing refuses it with
the reason (no commercial authorization for pooled access exists).

## Pricing basis (direct-api estimates)

X pay-per-use, checked 2026-12-15 (pricing record:
`network-api-pricing-record-2026-12-15.md`): post $0.015, post with
URL $0.20, post read $0.005, own-mention read $0.001. Estimates are
stamped with the pricing date and recorded in `social-api-spend`
before use; they are planning figures, not a promise of the bill.

## SOI-13A-U addendum (QuickPublish inventory)

| Item                            | Class                  | Note                                                                                                                                  |
| ------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Weekly buckets / session cursor | EXTEND → built derived | Pure functions over queue state (`weeklyBuckets`, `sessionCursor`); no new store                                                      |
| Slot presets + assignment       | EXTEND → built         | Writes the existing `scheduledFor`; DST resolution is explicit (`resolveZonedLocalTime`)                                              |
| Reminders                       | EXTEND → planner only  | `planAssistedReminders` is deterministic with stable keys; delivery rides existing notification/digest infrastructure — no new sender |
| Pricing transparency            | EXTEND → built         | Source + checked-at + stale labels; integer micro-USD arithmetic                                                                      |
| Batch ZIP export                | MISSING (optional)     | JSON manifest + individual downloads shipped; ZIP was optional in U2 and not built                                                    |
| Notifications send path         | REUSE (existing)       | The planner is the contract; channel sends remain the existing infrastructure's job, consent-gated                                    |

## Schema changes (one additive migration)

`20261215_180000_soi13a_assisted_transport`:

- `social_accounts`: `delivery_transport` (default `assisted`),
  `transport_budget` json, `direct_consent_at`, `direct_consent_by_id`.
- `social_queue_items`: `assisted` json (session projection).
- New: `social_work_items`, `social_saved_queries`, `social_api_spend`.
- No new job task slugs — the pass adds no Payload jobs.
