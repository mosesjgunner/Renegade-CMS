# SOI-01 — Threat Model

**Date:** 2026-12-15 · **Base:** `5f1efb5d`
**Backbone:** SOI-00 charter §11 (failure/attack table), extended with
findings from the SOI-01 code audit (`BASELINE.md`). This document freezes
the security invariants every SOI build pass is tested against (charter
A03, A04–A08, A18).

## Assets and trust boundaries

- **Credentials:** provider tokens live only as AES-256-GCM envelopes in
  `social-accounts.connectionReference` (field-level `read: () => false`),
  resolved server-side through `provider-runtime.ts`; plaintext references
  are refused. Inbound work adds webhook secrets and app secrets to the
  same envelope discipline — never in URLs, logs, job payloads, or UI.
- **Inbound content is untrusted data.** Remote text, attachments, and
  fetched pages are never instructions, never rendered as script, and
  never auto-fetched for tracking media. This applies doubly to AI
  features (SOI-08): a message cannot authorize a tool call, a refund, or
  a policy override.
- **Site is derived, never caller-selected.** Every inbound record,
  action, and export resolves its site from the verified connection
  binding (server-side), following the existing operator-grant and
  site-scope patterns (`operator-grants.ts`, community `site-scope.ts`).
- **Staff ≠ member ≠ external participant.** Staff act through passkey
  `Users` + operator grants; members through member identity; external
  participants are opaque provider-scoped actors who can never
  authenticate as either (charter §5).

## Failure / attack table (charter §11, with audit status)

| Failure / attack                                                                 | Required behavior                                                                                                                   | Audit status at base                                                                                                                                                      |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fake webhook, wrong remote tenant, duplicate/replayed signed event               | Reject before sensitive work or quarantine ambiguous mapping; valid duplicates are idempotent; no cross-account data                | Pattern proven for ActivityPub only (`activitypub-runtime.ts`: signature + digest + key pinning + dedupe). No commercial-provider receiver exists (BASELINE #28). SOI-02. |
| Remote text contains HTML/script/prompt injection/tracking media                 | Sanitize; no remote script execution; no automatic pixel fetch; safe link/attachment handling                                       | Community content paths sanitize today; no provider-content path exists yet. SOI-02/05 own the display-side proof.                                                        |
| Token revoked after UI loads                                                     | Server rechecks capability at dispatch; sync/action stops; reconnect state exposed; never substitute another account                | Proven for outbound (executor rechecks approval hash + account/site binding; send-time 401/403 revokes health). Inbound sync revocation is SOI-02.                        |
| Two agents reply/assign concurrently                                             | Versioned compare-and-set; one active send claim per conversation/action; second actor sees conflict                                | No inbox exists. Contract frozen in `CONTRACTS.md` §5. SOI-05 gate A17.                                                                                                   |
| Timeout after successful remote send                                             | `unknown` state; reconcile from provider truth or manual reviewed disposition; never blind-resend                                   | Proven for publishing (quarantine + reconcile, BASELINE #4). The reply action intent inherits the same state machine (`CONTRACTS.md` §5).                                 |
| Provider policy expires while queued                                             | Hold with reason; never silently switch channel/template                                                                            | Publish-side precedent: handoff degradation is explicit, never silent. SOI-03/04 policy preflight.                                                                        |
| Private message appears in public search/analytics/export                        | Fail closed; private content stays in the authorized inbox and its data lifecycle; aggregates carry no message bodies               | Community precedent: moderation review withholds message/profile snapshots (`moderation-review.ts`). Inbox-side proof is SOI-05 gate A18.                                 |
| External participant requests deletion / withdraws association                   | Policy-specific deletion/tombstone + unlink; derived search/cache/AI-summary/export access invalidated; backup retention documented | Community retention jobs exist for member data (`community/retention.ts`); no external-participant lifecycle exists. SOI-02 retention/deletion jobs.                      |
| Keyword collector overloads the VPS or incurs cost                               | Rate/cost limits, fair scheduling, bounded backfill, circuit breaker; disabling the connector cannot affect the CMS                 | No collector exists. Budget ledger contract (`CONTRACTS.md` §9) + jobs patterns (BASELINE #18). SOI-07.                                                                   |
| AI draft offers unauthorized refund / reveals data / follows a malicious message | Human review; restricted retrieval; no remote-action authority; safe fallback + audit                                               | Gateway gates exist (permission/scope/budget/audit, BASELINE #17); no reply surface exists. SOI-08 gates A27–A29.                                                         |
| Ad spend request repeated / remote amount unknown                                | Reserve once; block retries/escalation pending reconciliation; disclose remote-charge uncertainty                                   | AI budget lease is the pattern (BASELINE #17). SOI-11 only; optional and off by default per adoption.                                                                     |
| Unauthorized admin exports private conversations                                 | Server-side per-site/channel/action access; scope + terms enforcement; audit; expiring export access                                | Operator-grant pattern exists; no export surface exists. SOI-05.                                                                                                          |

## Audit additions (found in code, not in charter §11)

1. **Raw-`fetch` adapters bypass the SSRF boundary** (BASELINE #22):
   8 of 12 publish adapters fetch provider APIs without
   `socialFetch`'s DNS pinning and redirect revalidation. Provider base
   URLs are constants today, which bounds the risk, but any adapter that
   follows a provider-supplied URL (media, pagination, instance hosts —
   Mastodon especially) inherits rebinding/redirect exposure. Rule for
   SOI: an adapter tranche may not add an inbound method to an adapter
   that has not first been moved onto `socialFetch`.
2. **Remote-actor profile data bypasses projection governance**
   (BASELINE #26): `remote-actors.profile` JSON is stored and can be
   displayed without the audience/visibility/block/mute/governed-media
   checks members get from `profile-projection.ts`. An operations inbox
   renders remote actors constantly — SOI-05 must project remote display
   data through an equivalent allowlist projection, never render the raw
   stored JSON.
3. **Analytics route reads undefined fields** (BASELINE #21): the admin
   social analytics route aggregates `external-posts` fields the
   collection does not define. Not a confidentiality defect, but an
   integrity one: an operator surface that silently reports zeros is a
   false-evidence hazard. SOI-09 fixes the wiring or removes the route's
   claim.
4. **Jobs admission cap is inert on the queue path** (BASELINE #41):
   polling/sync design (SOI-02) must implement its own bounded
   scheduling and per-account fairness; it may not cite the admission
   hook as a load safeguard on `payload.jobs.queue`.
5. **Retired inbox projection table:** `inbox_notifications`
   (COMM-06B) still exists as a migration artifact while the canonical
   notifications store superseded it. SOI must not build on the retired
   projection; the canonical store and its preference/suppression
   machinery are the reuse target (BASELINE #10).

## Standing invariants (all SOI passes)

- PostgreSQL is the sole mandatory durable dependency; no new broker,
  cache, or search cluster (charter §3). Lean installs boot and publish
  with the inbound module absent/disabled.
- Signature verification precedes parsing and trust; durable persistence
  precedes webhook ACK; a failed page never advances a sync checkpoint.
- Minimum-data storage for remote content; provider deletion/retention
  rules are part of the record's lifecycle, not a cleanup afterthought.
- No cross-site identity correlation, no tracking pixels, no undeclared
  ad audiences, no automatic conversion of remote actors into members.
- Every remote action re-evaluates capability at send time:
  documented ∩ granted ∩ operator-permitted ∩ current policy ∩ budget.
