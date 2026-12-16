# SOI-01 — Shared Design Contracts (frozen)

**Date:** 2026-12-15 · **Base:** `5f1efb5d`
**Status:** semantics frozen by SOI-01 per SOI-00 §5. Storage mapping is
decided at SOI-02 entry within the constraints recorded here; a later
pass may not change a frozen semantic without an ADR and an owner-visible
note in its pass file.

Conventions for every record below: site is server-derived from the
verified connection binding; every record carries site + account key,
retention category, and provenance; remote identifiers are namespaced by
provider + account + remote tenant/instance + object type; composite
unique constraints provide atomic deduplication; timestamps distinguish
remote time from observed time. PostgreSQL only.

## 1. Connection capability snapshot — EXTEND existing

**Existing:** `social-accounts` carries `capabilityState`, a
`capabilities` json, and `credentialHealth` (CSI-03) — all publish-shaped
(BASELINE #27).
**Frozen shape:** per connection, per action (`publish`, `read`,
`replyPublic`, `replyPrivate`, `moderate`, `search`, `readMetrics`,
`paidSpend`, plus attachment features): `{ documented, granted,
operatorPermitted, apiVersion, evidenceLevel, limitEstimate, costEstimate,
lastVerifiedAt, expiresAt, restrictions, safeFailureReason }`.
**Effective capability** = documented ∩ granted ∩ operator-permitted ∩
current provider policy ∩ budget, **re-evaluated at send/sync time**, not
only in UI. Unknown is never promoted to supported. Publishing grants
never imply inbound grants.

## 2. Inbound envelope — NEW record

No equivalent exists for provider content (the federation
`inbound-network-activities` is the pattern: verified binding, dedupe/
replay key, durable-before-ACK).
**Frozen shape:** verified connection binding, provider event identity
(or stable normalized hash), event type/version, observed + remote
times, minimal payload/reference, verification provenance, processing
status, attempts, expiry. Two distinct dedupe layers: callback/event
dedupe and canonical-object dedupe. Raw bodies are not retained
indefinitely — the envelope references the projected object (§4) and
expires per retention category.

## 3. External participant — pattern REUSE, record NEW

**Existing pattern:** `remote-actors` (federation) — an opaque remote
identity that is not a `members` row, has no member FK, and cannot
authenticate. That separation is frozen for provider participants.
**Gap:** `remote-actors` is ActivityPub-specific (instance FK, actor
document shape). Provider participants are a new record on the same
pattern: opaque provider-scoped actor ID, permissible display fields,
source link, namespaced identity. **No** automatic email matching, **no**
member creation. Optional explicit, consented linking to a first-party
contact/member goes through the existing identity services, with
provenance and unlink support.
**Display constraint (from THREAT-MODEL):** participant display data is
rendered only through an allowlist projection equivalent to
`profile-projection.ts` — never raw stored JSON.

## 4. External conversation / interaction + item — NEW records

No equivalent exists (community `conversations`/`messages` are
member-only and cannot be reused — every participant field is a member
FK).
**Conversation:** channel type (`public-comment` | `mention` | `direct` |
`review` | other verified kind), thread/root/parent remote IDs, native
publication link (nullable), remote object URL only when grounded,
latest version, status, assignment/team, priority, last inbound/outbound,
policy expiry, tags, resolution reason. Lifecycle:
`new → assigned/open → pending/snoozed → resolved`; an incoming item
reopens per explicit rules. Unread (per staff) is distinct from
unresolved (team).
**Item:** direction, author (participant §3), remote ID, sanitized
plain-text body, attachment references, visibility, moderation/deletion
state, timestamps, version, provider receipt/status. Remote
source-of-truth content is distinguished from local notes at the type
level. Edit/delete arriving before create is handled by
tombstones/version checks with bounded re-fetch where the provider
supports it.
**Privacy constraint:** private conversations never appear in public
content, listening streams, analytics bodies, or exports outside their
access scope.

## 5. Outbound action intent — NEW record on publish-spine semantics

The publish queue item (`social-queue-items` + `social-publish-attempts`)
is the precedent, not a reusable record: replies and moderation actions
must never masquerade as social posts or generate external-post receipts.
**Frozen state machine:** `draft → approved → queued → sending →
confirmed | failed | unknown | manual-handoff | canceled`.
**Shape:** immutable action key, approved content hash + target,
authorized actor, conversation version (compare-and-set), connector
operation, policy + quota preflight result, attempt log, verified receipt
or unknown. `unknown` quarantines until provider reconciliation or an
explicit reviewed disposition — never a blind retry. Manual completion
is `operator-reported`, permanently distinguishable from
provider-confirmed (the CSI-03 delivery-method precedent).

## 6. Sync checkpoint — NEW record

**Patterns:** analytics rollup watermarks, stale-claim recovery,
advisory-lock scheduling (BASELINE #18).
**Shape:** per account + stream: provider cursor/watermark, overlap
window, lease, next permitted run, quota/budget state, backlog/error,
last successful _complete_ coverage. A failed page never advances the
checkpoint; deduped replay is safe; stale or incomplete coverage is
visible to operators, never silently presented as current.

## 7. Listening query / observation — NEW records (bounded scope)

**Scope (adoption boundary):** owned-account mentions/replies,
authorized keyword/hashtag/account queries on open protocols, public
RSS/Atom via `socialFetch` with size/redirect/interval caps, and
consented first-party community trends in aggregate. Nothing else.
**Query:** typed query, explicit sources + access grants, allowed range,
inclusion/exclusion terms, language, date range.
**Observation:** public-only evidence reference, timestamps,
source-specific ID, coverage limitations, optional sentiment with
confidence and an `unknown` state, retention category. Full copyrighted
articles are not stored. An observation is never a replyable inbox item
and never creates an unsolicited DM. Inaccessible data is reported as
inaccessible — never as zero.

## 8. Metric observation — REUSE contract, EXTEND wiring

**Existing:** the analytics `MetricSnapshot` contract (definition, grain,
provider, reconciliation status, compatibility-checked summing) and the
metric dictionary are authoritative for first-party conversions
(BASELINE #15). The social module's in-memory snapshot
(`social/analytics.ts`) is **not** a persistence path and is superseded
by this contract for SOI-09: provider metric observations persist as
`MetricSnapshot`-shaped records with provider definition, window +
retrieval time, paid/organic dimension, cumulative-vs-delta marking, and
coverage/status. Null/unavailable is distinct from zero; restated data
keeps revisions. Inbox care metrics (first response, resolution, SLA)
derive from §4 records with the charter A31 denominator discipline.

## 9. Budget ledger — NEW record on the AI-lease pattern

**Pattern:** `src/modules/ai/budget-reservation.ts` (atomic reserve →
settle, worst-case reservation, unknown usage charged at reserve).
**Gap:** no per-account external-API spend tracking exists
(BASELINE #36).
**Shape:** per installation/site/account/action-category: currency, hard
limit, reserved/settled/unknown/waived amounts, estimated vs actual,
approver + time. Uncertain external charges require reconciliation; no
retry may double-spend. This contract is a **precondition** for X
read/search/DM work and for any SOI-11 paid operation.

## Route/job matrix (contract level)

| Surface                     | Owner     | Notes                                                                                                                                                                                              |
| --------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider webhook receivers  | SOI-02    | One route family per provider under the social module's boundary; signature verification before parsing; durable persist before ACK (§2).                                                          |
| Polling sync jobs           | SOI-02    | New Payload job tasks on the `operations` queue following the per-module `TaskConfig` pattern; per-account leases + fair scheduling (§6). Admission-cap hook may not be assumed (THREAT-MODEL #4). |
| Inbound projection jobs     | SOI-02    | Envelope → conversation/item projection, tombstone handling, retention/deletion jobs (§§2/4).                                                                                                      |
| Adapter inbound operations  | SOI-03/04 | New contract methods beside the publish surface; an adapter gains inbound methods only after moving onto `socialFetch` (THREAT-MODEL #1).                                                          |
| Inbox UI + staff actions    | SOI-05    | Mounted in the Social Command Center (charter §7 SOI-05), actions through the §5 intent record only.                                                                                               |
| Listening jobs + streams UI | SOI-07    | Bounded backfill, cost caps, circuit breaker (§7).                                                                                                                                                 |
| Metric snapshot jobs        | SOI-09    | Scheduled pulls via adapter `fetchAnalytics` into §8 records; replaces the unwired collector.                                                                                                      |

## Open contract questions (owner-visible, not silently decided)

Recorded in `OWNER-APPROVALS.md`: Q3 (Meta app strategy — affects §1
grant mapping and the callback design), Q6 (AI transmission posture —
affects SOI-08's use of §§4–5 content), Q7 (care-metric sequencing vs
ACQ-01F — affects §8 phasing). No other §5 semantic required an owner
decision at freeze time.
