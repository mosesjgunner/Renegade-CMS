# RC4-07 — Distribution & Audience — RESULT

Pass: RC4-07. Base: fresh GitHub main `aba0a41` (PR #178 merge,
RC4-06). Branch: `rc4-07-distribution-audience`. One PR, owner's
merge tap.

Scope: RC4 ledger rows 25–33 (campaign orchestration, Social Media
Studio, social queue & evergreen, content repurposing, newsletter,
marketing automation, SMS/RCS, forms & lead capture, landing pages &
funnels). Launch state on fresh main: #25 E1, #26 E2 (live delivery
NOT VERIFIED), #27 E2/floor E1, #28 E2, #29 E2 (live sending HELD),
#30 E2/floor E1, #31 E2 (emulator; live carrier NOT VERIFIED),
#32 E2, #33 E2/floor E1. Per RC4 discipline, RC3 exit levels do not
change in a pass; all nine rows move to IN PROGRESS with evidence =
this RESULT. The E3 claim itself is the RC4-16 exit audit's to make.

The pass opened with three read-only code audits of the family (the
12 social adapters and the receipt paths, the telecom seam against
the comms-security gate, and the audience machinery), followed by a
lead verification pass over every finding. The build list below is
what the audits found defective or missing — code first, proof where
only proof was missing.

## Named work

### 1. Social receipt honesty — the TikTok disease, audited across all 12 adapters

The pinned TikTok fabrication (report `published` with the upload
task ID passed off as the post ID and a URL synthesized around a
hardcoded `@creator` handle) was already fixed by RC3-TT commit
`681c72a` before this pass opened; the audit documented the original
form for the record and then swept all 12 adapters for the same
disease. Eight adapters (Bluesky, Discord, Facebook, Instagram,
LinkedIn, Mastodon, Threads, YouTube) already implement the house
discipline: a `sent` flag flipped immediately before the creating
call, post-send exceptions and ID-less 2xx responses settled as
`unknown` (kind `remote-unknown`), URLs only from provider-issued
IDs. Three adapters did not, and one residual remained in TikTok.
All fixed in this pass:

- **Pinterest**: added the `sent` flag and a missing-ID guard. Was:
  a 2xx body without `id` returned `published` with
  `remoteId: undefined` and a `pinterest.com/pin/undefined/` URL,
  and the catch classified post-send network failures as retryable
  known failures (duplicate-pin risk).
- **X**: added the `sent` flag and a missing-ID guard. Was:
  unguarded `data.data.id` dereference — a malformed 2xx threw into
  a catch that classified everything as a retryable known failure
  (duplicate-tweet risk).
- **Telegram**: an `ok: true` response without `message_id` now
  settles `unknown` with `remoteOutcome: 'unknown'`. Was: `failed`
  whose error defaulted to `known-failed`, defeating the durable
  executor's no-blind-retry gate. `sent` flags added at all five
  dispatch fetch sites; the catch follows the house pattern.
- **TikTok residuals**: provider `SUCCESS` without a post ID now
  settles `unknown`, persisting the publish-task ID as the remote ID
  for reconciliation (was: `published` with the task ID standing in
  for the post ID); a throw after publish-init now settles `unknown`
  instead of a blindly retryable known failure.
- **In-memory queue (`queue.ts`)**: the `unknown` branch now
  persists the adapter-supplied remote ID onto the delivery record
  (the durable `tasks.ts` executor already did). Was: dropped — the
  exact ID reconciliation needs.

One existing TikTok unit test had pinned the defective
SUCCESS-without-post-ID verdict; it now expects the honest settle,
and a post-acceptance-throw test was added.

**Routing fact (unchanged, stated for the record):** in the shipped
runtime, X, Threads, Facebook, Instagram, LinkedIn and TikTok
resolve to manual-handoff stubs in `provider-runtime.ts` — no
automated post is sent, and the executor says so. Only Bluesky,
Discord, Telegram, Mastodon, Pinterest, ActivityPub-via-Mastodon
and YouTube (when enabled) reach real adapters. Live dispatch for
the six stays blocked on per-platform app scopes/approvals — the
#26 blocked leg. The roster was not promoted without approvals.

### 2. httpSMS adapter — the small-install SMS gateway (#31)

New adapter `src/modules/telecom/httpsms-provider.ts`, built
against the verified httpSMS API (docs.httpsms.com + the official Go
SDK): `POST /v1/messages/send` with the `x-api-key` header and a
`request_id` tracker, message fetch by ID for reconciliation, and
the heartbeats endpoint for connection verification. It mirrors the
Twilio adapter's discipline: fail-closed when unconfigured, the
`TELECOM_ALLOW_OUTBOUND` gate, acceptance without a usable message
ID settled `unknown`, 5xx acceptance failures settled `unknown`,
provider text redacted before it can carry the API key, and — a
first for a real adapter on this seam — a working `reconcile()`
(httpSMS's status model is poll-friendly: pending stays unsettled,
sent/delivered settle accepted, failed/expired surface the
provider's own reason). No per-segment cost estimate is returned:
delivery rides the operator's own phone plan, and a CPaaS-style
estimate would be a fabricated price. Wired into
`selectTelecomAdapter` (`TELECOM_MODE=httpsms`, `HTTPSMS_API_KEY`,
`HTTPSMS_FROM_NUMBER`, `HTTPSMS_API_BASE_URL`) and into
`telecomProviderTruth`.

**The disclosed caveat rides the product surface, not just the
docs:** the module doc comment and the operator-facing provider
name both state that the phone is woken through Google Firebase
Cloud Messaging — even with a self-hosted httpSMS server — so this
rail is never presented as fully sovereign. It is the small-install
option (a drawer phone and a cheap SIM), not the mass-marketing
rail. Accepted by the owner on Nov 30, 2026 with the caveat
disclosed.

Honest limits of this build: the adapter declares
`supportsInboundKeywords: false`. httpSMS forwards received
messages by webhook and `processInboundTelecomMessage` is ready to
handle STOP/START/HELP, but Renegade has no telecom webhook route
yet, so inbound keywords do not reach the processor through any
real provider (the same standing Twilio has). Building that route
is the named follow-up, not claimed here.

### 3. YouTube publish-out (#26)

Already real and honest at the base; verified by audit, unchanged:
resumable upload with strict session-URL validation and chunk
resume probes; `published` only when `videos.list` reads
`processed`; a full read-only `reconcile()`; double env gate
(`CREATOR_YOUTUBE_UPLOAD_AUTHORIZED`, plus
`CREATOR_YOUTUBE_PUBLIC_UPLOADS_AUTHORIZED` for non-private).
`youtube-post.ts` creates drafts only — no parallel posting path.
The live leg stays blocked on the owner's YouTube channel + Google
Cloud app, which do not exist yet. No fake receipts.

### 4. Comms-security gate (owner, Nov 29, 2026) — standing after this pass

| #   | Requirement                            | Standing                                  | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Secure credential storage              | PARTIAL                                   | Social credentials use the AES-256-GCM envelope; email boundary credentials are config-held; telecom credentials (Twilio, httpSMS) are env-only with log redaction — the same pattern the seam already had, no envelope storage. Named gap.                                                                                                                                                                                                                                                                  |
| 2   | Identifiable originator                | PARTIAL                                   | Every delivery carries a snapshotted sender; adapters substitute the configured sending number. Sender registration/readiness is reported honestly (`pending`/`degraded`) but the delivery task does not consult `senderReadiness()` before sending. Named gap.                                                                                                                                                                                                                                              |
| 3   | Rate limits per user/instance/provider | PARTIAL — improved                        | Audience public limiters fixed (below). Telecom's declared per-provider `rateLimits` are contract metadata only and are not enforced in queueing/dispatch — named gap. Shared webhook/API limiters remain process-local (RC4-01 Y-1 remainder, outside this family).                                                                                                                                                                                                                                         |
| 4   | Campaign consent                       | EXISTS                                    | Purpose-specific consent (`hasTelecomConsent` — email consent never implies SMS), enforced at queue time and again at send time; newsletter eligibility/suppression layered the same way (snapshot → queue → send-task recheck).                                                                                                                                                                                                                                                                             |
| 5   | Unsubscribe/suppression enforced       | EXISTS (logic) / PARTIAL (live ingestion) | Send-time suppression check is the first invariant of both delivery tasks; STOP cancels queued deliveries and suppresses. Live ingestion of inbound STOP has no provider webhook route yet (see httpSMS limits) — proven against the emulator and the admin simulate route.                                                                                                                                                                                                                                  |
| 6   | No uncontrolled retries                | EXISTS                                    | Bounded job attempts everywhere; backoff capped at 1 h; `unknown` outcomes are never blind-resent — reconcile-or-stay-quarantined in social, email and telecom executors.                                                                                                                                                                                                                                                                                                                                    |
| 7   | Admin kill switch                      | EXISTS — built this pass                  | `MESSAGING_HALT=true` (`src/modules/core/messaging-halt.ts`) halts all three channels at their adapter-selection choke points: email resolves to the disabled adapter, telecom to the disabled adapter (and the operator truth names the halt), the social publish executor refuses before any provider call. Per-channel env switches and per-object stops (email pauses, automation pause, plan pause, approval gates) remain independent layers. An in-admin UI toggle is a named follow-up, not claimed. |
| 8   | Managed quotas + abuse monitoring      | PARTIAL                                   | Frequency policies exist as data (`audience-frequency-policies`) with a pure `deliverySafety()` check, but no send path enforces them yet; telecom has no quota at all. Named gap. Command-center health displays provider truth; several health inputs in the command-center route are still hard-coded zeros (named under #25).                                                                                                                                                                            |

**Y-1, audience half — fixed.** The subscribe/preferences/forms
limiters keyed on the raw first `x-forwarded-for` entry, which any
direct client can spoof (rotate to dodge throttling, or name a
victim to burn their quota). New `audienceClientKey()` in
`public-rate-limit.ts` follows the installation's own proxy posture
— the same contract `operations/https-diagnosis` enforces: under
`PROXY_MODE=trusted` the client is the entry `TRUSTED_PROXY_HOPS`
from the end of the chain; under any other posture the header is
ignored and all callers share one fail-closed bucket per operation.
The forms route's stored `ipDigest` uses the same key. The two
integration journeys that drive these routes with per-scenario
forwarded-for values now declare the trusted posture explicitly.
The same spoofable pattern still stands in the member-auth and
community-directory routes (RC4-01/RC4-05 families) — outside this
pass, recorded here so it is not lost.

### 5. Repurposing decision race (#28)

`decideRepurposeDraft` materialized the derivative first and
recorded the decision second: two concurrent approvals could both
materialize before one lost the conditional UPDATE and threw 409 —
an orphaned duplicate derivative, under a comment claiming a retry
could never create one. The decision is now claimed first with the
conditional UPDATE (only the claim holder materializes), a
materialization failure releases the claim for retry, and the
comment states the actual guarantee. Proven by a new integration
test: two concurrent approvals → exactly one derivative, one 409.

## Per-area summary

- **#25 Campaign orchestration** — The spine is real but it is not
  the `campaigns` collection (a schema shell no service reads —
  named plainly). Orchestration lives in the coordinated-release
  saga: one release fans out to distribution and newsletter legs
  with per-leg idempotency keys, partial-failure states, and
  explicit retry that reopens only failed items; campaigns link
  content/social/messages by reference, attribution is first-party
  (`?rcid=` builder + funnel projection), and the unified calendar
  projects campaigns/automations/digests together. Limits: no
  campaign entity owns all channels under one state machine, and
  several command-center health inputs are hard-coded zeros in the
  route rather than measured.
- **#26 Social Media Studio** — Receipt honesty completed across
  the adapter set (above). Live delivery remains NOT VERIFIED:
  six networks are manual-handoff by design until per-platform app
  scopes/approvals exist; YouTube's real path is built and gated.
- **#27 Social queue & evergreen** — Proven real, not fixture-only:
  durable Payload executor with leases, bounded attempts,
  dead-letter + read-only reconcile for bounded failures, outbox
  sweep recovery, evergreen recurrence spawning the next occurrence
  under idempotency keys with variant approval hashes, duplicate
  prevention proven in `dist-06` and the dispatch-concurrency
  suite. The in-memory path's unknown-ID drop is fixed.
- **#28 Content repurposing** — Deterministic derivation with
  SHA-256 source lineage; staged drafts are `pending-approval` and
  approval materializes **drafts only** — no autopublish path
  exists to reject. Episode → social/newsletter promotion is
  idempotent and draft-only. Decision race fixed (above). Limits:
  three target kinds, truncation-based (no per-network adaptation
  beyond operator editing), no SMS/telecom target, staged drafts
  are not invalidated when the source is edited after staging
  (checksum recorded, not re-checked at decision time).
- **#29 Newsletter publishing** — Full path proven: double opt-in
  (default-on, race-safe tokens), predicate-tree segmentation with
  explainable inclusion/exclusion, frozen recipient snapshots with
  segment-version hashes, approved-render pinning, durable outbox
  with send-time suppression recheck, webhook-driven
  bounce/complaint suppression. **Live sending remains HELD** at
  the owner's word (Nov 18, 2026): the transport gate is
  `EMAIL_MODE`, which defaults to `disabled`; nothing in this pass
  enables a live send. Limits: plain SMTP offers no receipts beyond
  the send response and no reconciliation for `unknown` outcomes;
  frequency caps unenforced (gate item 8).
- **#30 Marketing automation** — Real executor: execution locks,
  per-step journaling, delay/pause/resume on a 30 s sweep,
  deterministic side-effect keys so replay cannot duplicate, and
  send-time consent/suppression rechecks (a suppressed membership
  is never resurrected). Proven end-to-end for the
  `confirmed-subscription` trigger. **Named gap:** of the seven
  declared trigger types, only `confirmed-subscription` has a
  caller — `form-action`, `published-content`,
  `release-published`, `anniversary`, `community-event` and
  `commerce-event` are accepted by validation and fire nothing;
  failed runs are terminal (no operator retry route), and
  definition-level `conditions`/`quietHours` fields are stored but
  unread. Wiring the remaining triggers carries subject-resolution
  design choices and was not rushed into this pass.
- **#31 SMS/RCS** — Emulator path fully proven (consent, quiet
  hours with DST handling, STOP/HELP, segment math, RCS→SMS
  fallback). Twilio adapter real but declares no reconciliation /
  delivery receipts / inbound keywords, and sets no status
  callback. httpSMS adapter added (above) — the first real adapter
  with working reconciliation. Live carrier delivery remains NOT
  VERIFIED (blocked leg: Twilio account; httpSMS live leg needs an
  owner's phone + API key). RCS-specific behavior remains NOT
  VERIFIED — no adapter implements RCS sending, and both real
  adapters refuse it as a capability mismatch rather than
  downgrading silently.
- **#32 Forms & lead capture** — Proven: versioned immutable
  published schemas, server-side validation, honeypot +
  idempotency + same-origin, consent snapshots with reviewed
  localized wording, durable intake-action journal with crash
  resume (create-contact → CRM lead, create-task), staff readback
  with write-immutable submissions. Rate-limit key hardened
  (above). Attachments are safe-by-omission: file inputs are
  unsupported by design, the metadata validator is contract-only,
  and no upload route or scanner moves an attachment out of
  `pending` — stated, not dressed up.
- **#33 Landing pages & funnels** — Composition, not a product
  surface: a published page (generic page system,
  `pageTemplate: landing`) embeds a `publisher.form` block resolved
  through the audience runtime (published, site-scoped, consent
  intact), the lead enters the full #32 pipeline, the form POST
  records a first-party `form_submit` conversion outcome, and
  attribution is consent-gated UTM/`rcid` linkage. There is no
  landing-page entity, no funnel-step model, and no automatic
  campaign-parameter tagging of outbound links — named limits.

## Gauntlet

Local, in CI order (verify-release.ts): fresh migration acceptance
PASS → fixture seed PASS → upgrade migration acceptance PASS (zero
data loss) → format:check PASS (repo-wide, incl. `.mjs`) → lint
PASS (0 warnings) → typecheck PASS → unit **3,329 passed / 0 failed
(391 files)** → integration **866 passed / 14 skipped / 0 failed
(all 157 files**, run in five batches through the canonical runner
after two full-suite attempts were killed by VM replacements —
PostgreSQL was wiped with the VM twice and rebuilt twice; the
batching was an environment adaptation, not a scope change).

Production build: **OOM-killed locally** at "Creating an optimized
production build" (this VM's ~6 GB ceiling; the established pattern
for every RC4 pass) — CI is the arbiter, stated plainly. Smoke runs
against the built artifact, so it is CI-arbitrated with the build.

Browser journeys: the family's deciding spec
(`aud-08-audience-pass-gate`) was attempted locally against a dev
server (no standalone artifact exists without the build). It fails
at the command-center API's auth boundary (403) with dev-mode
middleware compile errors in the rig (an edge-bundling trace through
`commerce/catalog.ts` — files this pass does not touch; the same
journey passes at integration level, and the route and its auth are
unchanged by this diff). The full browser gate is CI-arbitrated on
the PR; the gate was green at the base (73 passed / 0 failed /
1 skipped at `43b9f1c`, plus RC4-06's suites since).

## Blocked legs (unchanged, owner's side)

- #26 live delivery to real networks — per-platform app
  scopes/approvals (X, Threads, Facebook, Instagram, LinkedIn,
  TikTok are manual-handoff until then).
- YouTube live publish — owner's channel + Google Cloud app do not
  exist yet.
- #29 live newsletter sending — HELD at the owner's word
  (Nov 18, 2026); machinery proven to the transport boundary.
- #31 live carrier delivery — Twilio account; httpSMS live leg
  needs the owner's Android phone + API key.

## Honest limits carried forward

- Telecom webhook route (inbound STOP + delivery events) — the
  processor and collections exist; the route does not.
- Automation triggers beyond `confirmed-subscription`; failed-run
  operator retry; definition conditions/quiet-hours enforcement.
- Frequency-cap enforcement in email/telecom send paths
  (gate item 8); telecom per-provider rate-limit enforcement
  (gate item 3); telecom credential envelope storage (gate item 1);
  send-path `senderReadiness()` consultation (gate item 2).
- In-admin kill-switch UI (the switch itself is operator-level,
  like the per-channel gates it joins).
- A campaign entity owning all channels under one state machine;
  measured (not hard-coded) command-center health inputs.
- A landing/funnel entity and automatic outbound `rcid` tagging.
- Twilio adapter redaction note: the shared `configuredSecretValues`
  helper only collects values filed under keys matching its
  sensitive-key pattern; the Twilio adapter files its credentials
  under names that do not match, so its redaction leans on the
  inline-pattern pass. Surfaced by this pass's httpSMS test work;
  recorded here rather than silently redesigned in another
  adapter's code.
- The tasks.ts telecom reconcile step settles a delivery only on an
  `ok` reconcile result; a provider-proven failure leaves the row
  `unknown` with the provider message ID for manual inspection
  (pre-existing harness behavior for all providers).
