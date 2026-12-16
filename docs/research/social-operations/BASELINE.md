# SOI-01 — Baseline Audit

**Program:** SOI — Social Operations & Intelligence (SOI-00)
**Pass:** SOI-01 — audit, requirements, competitive and provider research
**Date:** 2026-12-15
**Base:** `5f1efb5d9519742b05f4c070b5eb79a77110ef75` (refs/gh/main at lane start —
"Merge pull request #332", the dots' Video Studio long-audio pass)
**Branch:** `soi-01-audit` (local only; pushes/merges are the owner's)
**Deliverables in this pass:** this baseline, `CAPABILITY-MATRIX.md`,
`THREAT-MODEL.md`, `REUSE-AND-LICENSE.md`, `OWNER-APPROVALS.md`,
`CONTRACTS.md`, `TEST-MATRIX.md`. Documentation and contract records only —
no product code, no migrations.

## Adoption record

SOI-00 was adopted by the owner on 2026-12-15 ("Adopt SOI, fire the audit
first"). Two adoption boundaries are part of this baseline, not open
questions:

- **Inbox reversal:** adopting the unified external operations inbox
  deliberately reverses the August 2026 social-MVP boundary
  (`docs/research/Renegade_CMS_Social_Publishing_Architecture_Report.md`:
  "Do not build social listening, unified inbox, ad buying, or comment
  moderation into the publishing MVP", and "no social listening or inbox
  management in the first releases"). The reversal is the owner's decision,
  recorded at adoption.
- **Bounded listening only:** listening in scope is owned mentions,
  authorized open-protocol queries, RSS/Atom, and first-party community
  trends. Enterprise / data-corpus listening (Talkwalker-scale) is **not**
  adopted; a licensed-data connector exists in the contracts only as an
  owner-gated option (`CONTRACTS.md` §8, `OWNER-APPROVALS.md` Q1).

## Reconciliation with in-flight work (at base `5f1efb5d`)

| Work                                                                           | State at audit base      | SOI impact                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CSI-01/02/03 (PR #327), CSI-05A (PR #330)                                      | Merged                   | Baseline includes them; the outbound spine audited here is their product.                                                                                                                                                                                                                              |
| CSI-04 (PR #331, head `c5352916` incl. the `social-digest` enum-migration fix) | CI green, **not merged** | On main, `social-digest` and the CSI-04 trigger/digest wiring **do not exist** (grep of `src/` = 0 hits). Classifications below are against main; anything CSI-04 adds lands as an EXTEND note when it merges. SOI build passes must rebase over #331 or pin against it per charter §6.                |
| ACQ-01A (PR #334, head `ee14c54c`)                                             | In CI, **not merged**    | `docs/research/audience-acquisition/` does not exist on main. ACQ-01A's baseline findings were cross-checked from its branch and agree with this audit where they overlap (notably social analytics, §4 row 21). SOI-09 overlaps ACQ-01F and SOI-10 overlaps ACQ-01E — one owner, no duplicate builds. |
| ACQ B–G                                                                        | Queued                   | SOI build waves queue behind them; SOI-01 is audit-only and does not disturb the conveyor.                                                                                                                                                                                                             |
| Video Studio (dots; #328/#329/#332 merged)                                     | Active lane              | No SOI dependency. Media pipeline reuse is via the existing social media pipeline only.                                                                                                                                                                                                                |

## Method

Every capability below was verified by reading the named code at the base
SHA — absence claims carry their search evidence. External product and
provider claims are documentation-level only; nothing in this pass is
live-verified (no credentials exist in this environment, the same reading
rule as the CSI-03 capability record).

## Master classification

Classes: **REUSE** = exists and proven at the stated level; **EXTEND** =
exists in part, the named gap is the work; **MISSING** = no code path
exists; **BLOCKED** = cannot proceed without an owner action or an
external/framework change.

### REUSE (19)

| #   | Capability                                                                                                                                                                                                             | Evidence                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Publish contracts: adapter interface, result/receipt types, error kinds, state machine, idempotency + hash helpers, retry policy                                                                                       | `src/modules/social/contracts.ts`                                                                                                                   |
| 2   | Programmatic enqueue → drafts/variants with eligibility recheck (sources: article, community-announcement only)                                                                                                        | `src/modules/social/enqueue.ts`, `source-adapters.ts`                                                                                               |
| 3   | Durable dispatch executor: per-variant lock, approval-hash + account/site recheck, lease, attempt audit rows, transactional settle, `external-posts` receipts deduped on `(account, remoteId)`                         | `src/modules/social/tasks.ts:executeSocialQueueItem`                                                                                                |
| 4   | Retry/backoff, unknown-outcome quarantine, reconcile-only recovery, outbox recovery sweep                                                                                                                              | `tasks.ts`, `contracts.ts`, `src/scripts/run-jobs-worker.ts`                                                                                        |
| 5   | Outbound social collections (accounts, drafts, variants, queue items, publish attempts, external posts, campaigns) with operator-grant, site-scoped access; system-written collections are create/update/delete-denied | `src/collections/Social.ts`, `src/modules/social/payload-domain.ts`                                                                                 |
| 6   | Social Command Center outbound UI: accounts strip, composer with per-network validation/preview, draft review workflow, queue/recovery table, provider truth matrix                                                    | `src/app/(frontend)/admin/social/page.tsx` → `src/modules/admin/SocialCommandCenter.tsx`                                                            |
| 7   | Admin social API: accounts (connect/test/disconnect/reconcile), drafts lifecycle, worker dispatch/retry/reconcile/pause/resume/complete-manual, YouTube connect                                                        | `src/app/(frontend)/api/admin/social/{accounts,drafts,worker,youtube-connect}/route.ts`                                                             |
| 8   | Credential vault (AES-256-GCM envelope, keyring, plaintext-reference refusal, log redaction) + CSI-03 credential verification and earned health states                                                                 | `src/modules/social/security.ts`, `credential-verification.ts`, `src/modules/core/credential-envelope.ts`                                           |
| 9   | SSRF-safe fetch boundary: DNS pinning, private/metadata rejection, redirect revalidation, size/timeout caps                                                                                                            | `src/modules/core/external-boundary.ts:122` (`safeFetch`), wrapped as `socialFetch` in `src/modules/social/dispatch-boundary.ts`                    |
| 10  | First-party member inbox: notifications store + activity events, per-member SSE hints, DM/group conversations with request states, preferences/suppression at send                                                     | `src/modules/community/service.ts`, `notification-stream.ts`, `notification-delivery.ts`, `conversation-composer.ts`                                |
| 11  | Moderation workflow: report → deduplicated case (immutable hashed snapshot) → single-transaction action → appeal/reversal; hash-chained audit log                                                                      | `src/modules/community/moderation-reports.ts`, `moderation-review.ts`, `moderation-actions.ts`                                                      |
| 12  | Identity separation: staff passkey-only (`Users`, no local strategy, 8h sessions), separate member identity (magic link + passkeys), operator grants bounded by per-site roles, fail-closed                            | `src/collections/Users.ts`, `src/modules/identity/member-identity.ts`, `src/modules/operations/{passkey-auth,staff-enrollment,operator-grants}.ts`  |
| 13  | Per-site standing (Model C): sanction enforcement ON (`member_sanctions` checked on write paths); join-gate enforcement OFF by owner ruling (`enforcementEnabled:false`) — preview only                                | `src/modules/community/site-standing.ts`, `moderation-actions.ts:assertMemberCanPost`                                                               |
| 14  | Remote-actor model + signed ActivityPub inbound runtime: key pinning, signature/digest verification, dedupe into `inbound-network-activities`, remote replies materialised as hidden/review discussion posts           | `src/collections/Network.ts`, `src/modules/social/activitypub.ts`, `activitypub-runtime.ts`, `src/app/(frontend)/ap/actors/[handle]/inbox/route.ts` |
| 15  | First-party analytics: consent-gated event model, dedupe keys, first-touch/last-non-direct attribution with confidence, metric dictionary, rollups + retention, `MetricSnapshot` contract                              | `src/modules/analytics/{contracts,definitions,service,privacy,tasks}.ts`, `docs/operations/metric-dictionary.md`                                    |
| 16  | Automation executor mechanics: idempotent runs (advisory-lock reservation), journals, delay/resume, suppression rechecks                                                                                               | `src/modules/audience/automation-executor.ts`, `tasks.ts`                                                                                           |
| 17  | AI gateway: permission/scope/budget/rate-limit gates, audit-required tasks, budget lease ledger (AI connections), `distribution.copy-variants` workflow over social drafts                                             | `src/modules/ai/{gateway,contracts,connections,budget-reservation,workflows}.ts`                                                                    |
| 18  | Jobs infrastructure: Payload jobs on PostgreSQL, advisory-lock queue runner with stale-claim recovery, queue-depth alerts                                                                                              | `src/payload.config.ts:132`, `src/modules/operations/{execution-lock,job-runner,queue-alerts}.ts`                                                   |
| 19  | Durable realtime channel: `realtime-events` + scope-authorized SSE route (staff scopes, access re-check per tick)                                                                                                      | `src/app/(frontend)/api/realtime/stream/route.ts`, `src/modules/community/realtime.ts`                                                              |

### EXTEND (8)

| #   | Capability                             | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20  | Adapter read/metrics/post-ops coverage | `fetchPost` 9/12, `fetchAnalytics` 9/12, `editPost` 5/12, `deletePost` 10/12, `reconcile` 3/12 (Bluesky class + inline, Mastodon, YouTube). TikTok/X/YouTube lack `fetchPost`/`fetchAnalytics`. Coverage table: `CAPABILITY-MATRIX.md`.                                                                                                                                                                                                                                            |
| 21  | Social analytics ingestion             | Aggregator + collector exist (`src/modules/social/analytics.ts`) but have **no production caller** and persist nothing; 4 adapters return hard-zero metric stubs; the admin analytics route reads `doc.network`/`doc.metrics`/`doc.canonicalPostId`/`doc.site`, **none of which are fields on `external-posts`** — it aggregates zeros in practice, and no UI consumes it. (Agrees with ACQ-01A baseline row 18.) SOI-09 wires ingestion into the analytics `MetricSnapshot` path. |
| 22  | `safeFetch` adoption                   | 8 of 12 adapters (facebook, instagram, linkedin, pinterest, telegram, threads, tiktok, x) call raw `fetch(` and bypass the SSRF/DNS-pinning boundary the runtime and verifier use. Noted in `credential-verification.ts` itself. SOI-02/03 close this for every adapter they touch.                                                                                                                                                                                                |
| 23  | Automation trigger set                 | Vocabulary (`src/modules/audience/engine.ts`) admits 7 triggers; the executor fires only `confirmed-subscription`, `form-action`, `commerce-event`. `published-content`/`community-event` validate but have no source on main (CSI-04 wiring is unmerged). The executor subject is subscriber-typed — an inbound item has no subject shape.                                                                                                                                        |
| 24  | AI task registry                       | Closed 33-key union (`src/modules/ai/contracts.ts`); no inbound-item/conversation context input exists in `AiContext`; new SOI-08 tasks need new keys + definitions.                                                                                                                                                                                                                                                                                                               |
| 25  | Realtime event union                   | `CommunityRealtimeEvent.type` is a closed union of 8 `community.*` types; an inbox-invalidation event needs a new type (the persisted collection + SSE route already pass `kind` through).                                                                                                                                                                                                                                                                                         |
| 26  | Remote-actor display governance        | `remote-actors.profile` is stored JSON (name/summary/icon/inbox/outbox/keys) with **no** profile-projection audience, visibility, block/mute, or governed-media check at storage or display — it bypasses `src/modules/community/profile-projection.ts` entirely. Any SOI inbox display of remote actors must project, not render raw.                                                                                                                                             |
| 27  | Connection capability snapshot         | `social-accounts.capabilities` (json) + `capabilityState` + `credentialHealth` are publish-shaped. The charter §5 per-action snapshot (read/replyPublic/replyPrivate/moderate/search/readMetrics/paidSpend) does not exist; frozen as a contract in `CONTRACTS.md` §1.                                                                                                                                                                                                             |

### MISSING (12)

| #   | Capability                                                                       | Evidence                                                                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 28  | Provider webhook receivers (all commercial networks)                             | No social webhook route in `src/app`; webhook routes exist only for commerce/email/telecom/integrations.                                                                                                         |
| 29  | Provider polling/sync + sync checkpoints                                         | No sync job, cursor, or watermark record for any provider stream; the only social job slug on main is `social-publish`.                                                                                          |
| 30  | Comment/mention/DM ingestion from providers                                      | Grep of `src/modules/social` for `fetchComments\|fetchMentions\|mention\|ingest` finds only outbound Discord webhook publishing and Bluesky mention facets in outbound text.                                     |
| 31  | Reply / comment-moderation / DM adapter operations                               | 0/12 adapters implement any; the contract declares no such methods (`contracts.ts` surface is publish/read/metrics/post-ops only).                                                                               |
| 32  | Inbound records for provider content (envelope, participant, conversation, item) | No collection can hold an inbound item: `Social.ts` has no sender/thread/body fields; `external-posts` is outbound-only (requires a variant). Frozen as contracts in `CONTRACTS.md` §§2–5.                       |
| 33  | Unified operations inbox UI/API                                                  | Zero `inbox\|conversation` hits in `SocialCommandCenter.tsx`, the admin social API, and `Social.ts`. The member `/messages` UI and the ActivityPub machine inbox are not operator surfaces.                      |
| 34  | Social calendar view                                                             | `grep -i calendar` in `SocialCommandCenter.tsx` = 0 hits; scheduling is a datetime input + queue table. (ACQ-01G owns the command-center journey reconciliation.)                                                |
| 35  | Listening queries / observations / streams                                       | Nothing exists. Bounded scope only, per adoption (see header).                                                                                                                                                   |
| 36  | Per-account external-API spend/budget ledger                                     | No spend field, ledger, or cap anywhere in `src/modules/social/` or `src/modules/operations/`; the AI budget lease (row 17) is the only pattern. X pay-per-use makes this a precondition for X read/search work. |
| 37  | AI reply-draft assistance + deterministic fallback generation                    | No reply task key, no inbound context input; the gateway's fallback states are refusals (`unavailable-state`), and no template/local draft generator exists in `src/modules/ai/`.                                |
| 38  | Adapter OAuth lifecycle implementations                                          | `contracts.ts` declares `getAuthorizationUrl`/`exchangeAuthorizationCode`/`refreshTokens`/`revokeAccess`; grep of `adapters/` = 0 implementations. Connect flows are bespoke (accounts route, YouTube connect).  |
| 39  | Outbound reply action-intent record                                              | The publish queue item is the precedent, not a reusable record: no intent type exists for reply/moderation actions with the charter §5 state machine. Frozen in `CONTRACTS.md` §5.                               |

### BLOCKED (4)

| #   | Item                                                 | Blocker                                                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40  | YouTube live publishing path                         | By design: requires installation Google OAuth config + `CREATOR_YOUTUBE_PUBLIC_UPLOADS_AUTHORIZED` + channel allowlist — owner/installation gates, not missing code (`adapters/youtube.ts`, `provider-runtime.ts`).                                                                                   |
| 41  | Jobs admission caps on the `payload.jobs.queue` path | The admission hook is implemented and registered but inert on that path: enabling `jobs.runHooks` breaks the runner on Payload 3.90.2 (`src/modules/operations/job-admission.ts` header, `src/payload.config.ts:140-150`). Framework seam; SOI-02 polling design must not assume the cap fires there. |
| 42  | Live proof for every provider operation              | No real credentials or approved apps exist in this environment (CSI-03 record). Every "live" claim in SOI is owner-gated per network — see `OWNER-APPROVALS.md`.                                                                                                                                      |
| 43  | Audit-base drift                                     | PR #331 (CSI-04) and PR #334 (ACQ-01A) are unmerged at base; rows 23/29 and the ACQ overlap notes must be re-checked at SOI-02 entry (`passes/SOI-01-AUDIT.md` §Entry conditions).                                                                                                                    |

## Corrections to charter claims

Internal-consistency check of SOI-00 §§2–3 against the code at base:

1. **§3 "social analytics" seam is weaker than implied.** The contracts
   exist, but ingestion is unwired and the one consumer route reads fields
   the collection does not define (row 21). SOI-09 is therefore an EXTEND
   with a defect fix, not a reuse.
2. **§2 "Monitoring streams — Core"** describes a capability with zero
   code (row 35). It is a build, scoped to the adopted bounded form.
3. **§3 deferred-08D framing confirmed.** The RC1 "08D — SOCIAL
   FEDERATION, INBOX & MENTIONS" subpass was planned and never executed
   (`docs/rc/evidence/rc1/18-pass/08C/PRIOR-NEXT-20261020.md`;
   `docs/rc/evidence/rc1/repairs/R-08-SOCIAL/RESULT.md`). Later federation
   (row 14) and the internal member inbox (row 10) do exist — the
   charter's caution not to mistake them for a unified external inbox is
   correct, and this audit confirms neither is one.
4. **§3 "12 coded publishing networks" confirmed** — 12 adapter files;
   the network enum carries 14 values (the 12 + `activitypub` +
   `manual`).
5. **§2 advocacy row** ("Reuse ACQ-01") is a queue dependency, not a
   present capability: ACQ-01E is unbuilt. Recorded as overlap, one owner.
6. **§4 priority order is consistent with code reality**: the four
   tranche-one networks (Bluesky, Mastodon, YouTube, Meta) are exactly
   the adapters with the deepest existing surface (rows 20, 40).

## Biggest missing items (named)

1. **The inbound runtime itself** (rows 28–30): no webhook receiver, no
   polling sync, no ingestion of any kind from commercial providers.
   SOI-02 is the foundation everything else stands on.
2. **Reply/moderation operations on adapters** (row 31): the contract
   has no such methods at all; SOI-03 defines them per network.
3. **The operations inbox** (rows 32–33): no records, no UI. SOI-05.
4. **Per-account API spend ledger** (row 36): a precondition for any
   paid read/search surface (X), frozen in `CONTRACTS.md` §9.
