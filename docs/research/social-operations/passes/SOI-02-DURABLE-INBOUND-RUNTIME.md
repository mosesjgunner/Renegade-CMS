# SOI-02 — Durable Inbound Runtime and Account Verification

**Date:** 2026-12-17 · **Branch:** `soi-02-inbound-runtime-main`
**Base:** recomposed onto fresh main `840d20ca` (Merge PR #349) —
see the recomposition record at the end of this file. The original
stacked build (branch `soi-02-inbound-runtime`, commit `3c5f5e54`,
based on ACQ-01G `7005e1cd`) is preserved for reference.
**Contracts:** SOI-01 `CONTRACTS.md` §§1–6 (frozen), charter §7 SOI-02,
`THREAT-MODEL.md` standing invariants.

## Owner ruling recorded in this pass — Q3 DECIDED (2026-12-17)

Matthew ruled the Meta receiver posture (OWNER-APPROVALS Q3) in the
message that re-fired this lane: **HYBRID** — polling as the universal
sovereign baseline (works on any install, no public callback needed),
webhooks where the install's own Meta app makes them natural, and a
Renegade-operated relay only later for hosted customers under the Tech
Provider model. This pass builds exactly that shape: the polling
engine is the baseline, the Meta webhook receiver verifies against the
install's OWN app secret from the account's credential envelope, and
the relay is explicitly NOT built (no shared Renegade app is assumed
anywhere). OWNER-APPROVALS.md §B can be updated to point here.

## What was built

### Storage — six new collections (CONTRACTS §§2–6), one migration

`20261217_120000_soi02_inbound_runtime` creates, following the
ACQ-01C shape (idempotent `up`, exact `down`):

| Collection                     | Contract        | Notes                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `social-inbound-events`        | §2 envelope     | unique `(account, providerEventKey)`; verification provenance; bounded payload; retention expiry                                                                                                                                                                                                               |
| `social-external-participants` | §3 participant  | unique `(account, providerActorId)`; no member FK except the explicit consented `linkedMember`                                                                                                                                                                                                                 |
| `social-conversations`         | §4 conversation | `canonicalKey` unique; lifecycle states; optimistic `version`; the publication link is `externalPost` (`publication` is the ownerFields outlet relation)                                                                                                                                                       |
| `social-interaction-items`     | §4 item         | `canonicalKey` unique; direction distinguishes provider content from local notes at the type level; tombstone fields                                                                                                                                                                                           |
| `social-action-intents`        | §5 intent       | frozen state machine `draft → approved → queued → sending → confirmed \| failed \| unknown \| manual-handoff \| canceled`; immutable `actionKey`; `completionKind` keeps operator-reported permanently distinguishable from provider-confirmed. Record only in this pass — the send executor is SOI-03/05 work |
| `social-sync-checkpoints`      | §6 checkpoint   | unique `(account, stream)`; cursor/watermark/overlap, lease, quota state, coverage timestamps                                                                                                                                                                                                                  |

Plus: the four job slugs in both jobs enums, and the
`payload_locked_documents_rels` column + FK + index per new
collection (ACQ-01C lesson). All six are NEW collections — no column
was added to any baseline-era collection, so the
verify-upgrade-migration sentinels are untouched (and the upgrade
rehearsal passes, below). All six are system-written: create/update/
delete are denied at the collection layer and rows are written by the
inbound services with overrideAccess, under the operator-grant read
pattern — the social-queue-items posture. The six collections and
four tasks are claimed by the `social` module in the module registry,
so a Lean install without the module registers none of it and boots
and publishes exactly as before (charter §3).

### Verification — `src/modules/social/inbound-verifiers.ts`

Exact provider algorithms over the raw bounded bytes, timing-safe,
before any parsing: Meta `X-Hub-Signature-256` HMAC-SHA256 (facebook/
instagram/threads) plus the documented `hub.challenge` handshake;
Telegram's secret-token header; a generic HMAC verifier as a
transport primitive. The registry is the seam adapter tranches
extend. Secrets come only from the account's credential envelope
(`appSecret` / `webhookSecret` fields); only the method name is
recorded as provenance — never the secret.

### Ingest + projection — `src/modules/social/inbound.ts`

- `readBoundedBody` — 256 KB hard bound, overflow rejected before parsing.
- `ingestWebhookDelivery` — candidate bindings are accounts whose
  envelope carries the verifier's secret; the secret that verifies IS
  the binding (no caller-selected account or site). Parsing happens
  only after verification. Units naming a foreign or mixed remote
  account are persisted **quarantined** on the verified binding —
  never projected, never written to another site. Persistence precedes
  ACK; a replay hits the unique envelope key and is acknowledged as a
  duplicate with no second write.
- `projectNormalizedItem` / `projectInboundEnvelope` — canonical
  projection: participant upsert (display fields only, per §3),
  conversation upsert on the canonical key with the explicit reopen
  rule (new inbound item reopens a resolved conversation), item
  upsert with version checks and tombstones — a delete arriving
  before its create writes the tombstone, and a later create at a
  lower version does not resurrect it; a create/edit never resurrects
  a tombstoned item at any version (conservative reading of §4,
  recorded here). Bodies are sanitized plain text (markup stripped,
  length-bounded) at ingest. Each applied projection writes a durable
  `realtime-events` wake-up row (`social.inbound.projected`, site
  scope) on the existing store — the SSE route already passes `kind`
  through (BASELINE #25); the hint is best-effort and never fails the
  projection.
- Attachment handling is references-only in this pass (kind, grounded
  URL, size, MIME on the item's `attachments` json): byte ingestion
  through the safe media pipeline lands with the SOI-03 adapters that
  first produce attachments. Named here so the gap is not silent.
- `searchSocialInteractions` — scoped search over projected items:
  site derived from the account binding, tombstones excluded, private
  items only under an explicit private scope.
- `runSocialInboundRetention` + `purgeSocialInboundForAccount` —
  envelope expiry by retention date, and the disconnect/deletion
  purge across all six stores with exact counts returned.

### Polling — `src/modules/social/inbound-poll.ts`

The Q3 baseline. Checkpoint discipline is the contract: a page's
envelopes are durably written **before** the cursor/watermark move;
a failed page leaves the checkpoint at the last good page, in
`backoff` with exponential delay + jitter, `Retry-After` honored,
error recorded. Overlap window re-reads behind the watermark; both
dedupe layers make replay safe. Per-day event cap (5,000) parks the
stream until tomorrow instead of burning quota. Revoked/expired
accounts stop visibly (`revoked` checkpoint, zero fetches). One
lease per stream; the sweep takes most-overdue checkpoints first,
bounded at 20 queued jobs per run — the jobs admission hook is not
cited as a safeguard (THREAT-MODEL #4); the bounds live in the
engine. Provider page-fetchers register per network+stream
(`registerInboundPollSource`); SOI-02 ships the engine and registry —
live fetchers arrive with the SOI-03 adapter tranches, and a stream
with no source settles its checkpoint `stalled` with the reason
named, never silently current.

### Capability snapshot + account verification — `inbound-capabilities.ts`

CONTRACTS §1 as code: the documented layer is the SOI-01
CAPABILITY-MATRIX encoded per action (`read`, `replyPublic`,
`replyPrivate`, `moderate`, `search`, `readMetrics`, `paidSpend`),
with review-gated Meta cells marked. Grants and operator permissions
read from the account's `capabilities` json (`inboundGrants`,
`inboundOperatorPermitted`) — absent means NOT granted; publishing
state is never consulted. X reads stay policy-blocked until a hard
monthly cap is recorded on the account (OWNER-APPROVALS Q2, still
open). `verifySocialAccountInbound` re-evaluates the snapshot,
proves the credential envelope still resolves server-side (never
returning it), and records the outcome on the account's
`diagnostics.inboundVerification`.

### Jobs — `inbound-tasks.ts`, registered in `socialTasks`

`social-inbound-project` (per-envelope projection),
`social-inbound-poll` (per account+stream, lease-concurrent),
`social-inbound-poll-sweep` (5-minute schedule, fair queueing),
`social-inbound-retention` (daily schedule). All on the existing
`operations` queue; no new broker, cache, or search cluster.

### Surfaces

- `POST/GET /api/social/inbound/[network]` — the webhook receiver:
  413 oversized, 401 forged/unverifiable, 404 unregistered network,
  200 only after durable persistence (or dedupe hit, or quarantined
  write). GET performs only the documented challenge handshake.
- `GET/POST /api/admin/social/inbound` — operator-grant diagnostics:
  per-account capability snapshots with the honest reason for every
  blocked action, checkpoint health with last-complete-coverage, and
  the `verify-account` / `poll-now` actions. Account rows pass
  through the redacted view; secrets never leave the server.
- `SocialInboundPanel` in the Social Command Center — capability
  table + sync health + Verify button, fed entirely by the route
  above (no local capability computation, so the panel cannot drift
  from the server's evaluation).

## Verification (this tree, this run)

- Unit: SOI-02 files 14/14 (verifiers incl. forged/tampered/missing
  signature, challenge match/mismatch, key-order-stable dedupe hash,
  sanitization; snapshot matrix incl. publishing-implies-nothing,
  X budget gate, operator denial, review-gated evidence; backoff
  growth/cap/Retry-After). **Full unit suite: 5,101/5,101 passed
  (567 files).** The first full run surfaced exactly three
  expectation failures, all owed by this delivery and fixed
  in-delivery: module-registry golden counts, payload-domain
  registration lists, privileged-call baseline entries (below).
- Integration (`soi02-inbound-runtime`, 12/12) on a
  migrations-built DB: signed webhook persisted before ACK + replay
  dedupe; forged signature writes zero rows; foreign-account delivery
  quarantined with zero projection and zero cross-site rows; body
  bound enforced; two-page poll projects participant/conversation/
  items and advances the checkpoint with complete-coverage stamp;
  replay converges (no new rows); delete-before-create tombstone
  holds against a late older create; failed second page leaves the
  checkpoint at page one in backoff with the error recorded; revoked
  account is never fetched; verification writes honest diagnostics;
  scoped search stays inside the account and hides private by
  default; all four job slugs queue against the migrated enums;
  retention expiry + disconnect purge return exact counts.
  Neighbour suites on the same DB: csi03 7/7, csi04 4/4, acq01f
  4/4, soi13a 8/8 (23/23).
- `test:migrations:fresh` PASS (all migrations, run twice —
  idempotent), `test:migrations:upgrade` PASS (baseline → current,
  zero data loss; sentinels untouched by design).
- Typecheck PASS; ESLint PASS on touched files; repo-wide
  `format:check` clean.
- Ratchets: `check:boundaries` PASS, `check:import-cycles` PASS,
  `check:regression` PASS (presentation bundles SKIP locally — no
  `.next` build tree; identical on the unmodified base, CI is the
  arbiter). Baselines updated in-delivery, hand-justified, never
  regenerated: privileged-call baseline +6 entries (+36 lines) for
  the new overrideAccess/admin-route surfaces; module-registry
  golden snapshot and payload-domain registration expectations now
  include the six collections and four tasks (all-modules 261
  collections / 57 tasks; Lean unchanged 86/1/30, amendment
  recorded in the golden's description).
- Browser gate: not run locally (production build is CI's job, per
  standing rule). The Command Center change is additive (one panel);
  browser specs referencing `/admin/social` crawl by route, not by
  panel inventory, and were grepped — no expectation lists the panel
  set.

## Honest gaps

- **No live provider proof.** No real webhook was delivered and no
  real account polled: live proof is the owner leg (platform reviews
  and accounts are Matthew's, per OWNER-APPROVALS). Everything above
  is fixture/harness evidence and is labeled as such.
- **No per-network normalizers or poll fetchers yet.** Webhook
  envelopes for facebook/instagram/telegram persist and verify today;
  their content projection waits for the SOI-03 adapter normalizers
  (the envelope stays `received` with `normalizer-not-registered`
  recorded — durable and visible, not dropped). Poll sources
  likewise register in SOI-03/04.
- **Action intents are records, not yet sends.** The §5 state
  machine's storage and invariants ship here; the reply/moderation
  executor that moves intents is SOI-03 (adapters) + SOI-05 (inbox).
- **Attachment bytes** are not ingested (references only) — see above.
- **Q2 (X budget cap value)** remains an owner question; the gate
  exists and defaults closed.

## Recomposition record (2026-12-17)

PR #349 (ACQ-01G) merged as `840d20ca`; the dots' PR #348
(umlec17 moderation inbox notices) landed underneath it. SOI-02 was
recomposed onto that fresh main per the proven fresh-branch pattern
(the stacked branch was NOT fixed in place):

- **New branch:** `soi-02-inbound-runtime-main`, base `840d20ca`
  (tree `ac4ac5ea`). Source delta cherry-picked from `3c5f5e54`
  (stacked build on `7005e1cd`); applied mechanically, no conflicts.
- **Collision check:** #348 touched exactly 2 files
  (`src/modules/community/moderation-actions.ts` + the new umlec17
  integration test) — zero overlap with SOI-02's 24 files; the full
  diff between G-local `7005e1cd` and fresh main `840d20ca` is
  exactly those 2 files.
- **Delta confirmation:** the recomposed branch's diff vs fresh
  main is exactly SOI-02's 24 files — file list identical to the
  stacked build's delta (+5,231/−7 there; the only line-count
  difference here is this recomposition record itself).
- **Commit:** `8d1e8c93` (single local commit; this record amended
  in), tree recorded in the delivery report.
- **Full local gauntlet re-run on the recomposed tree** (base moved
  under the delivery, so the stacked build's numbers were not
  carried over): unit **5,101/5,101 passed (567 files)**;
  integration **35/35** on the migrations-built
  `soi02_release_acceptance` DB (SOI-02 12/12; neighbours csi03 7/7,
  csi04 4/4, acq01f 4/4, soi13a 8/8 = 23/23); `test:migrations:fresh`
  PASS; `test:migrations:upgrade` PASS (baseline → current, zero
  data loss); typecheck PASS; ESLint PASS (repo-wide,
  `--max-warnings=0`); repo-wide `format:check` clean; ratchets
  `check:boundaries` / `check:import-cycles` /
  `check:privileged-calls` / `check:regression` PASS (presentation
  bundles SKIP locally — no `.next` tree; CI is the arbiter).
  Production build + browser gate remain CI's job, per standing
  rule. Two VM replacements hit mid-lane; PostgreSQL and the
  acceptance DB were rebuilt from scratch and every number above is
  from the confirmed post-rebuild runs.
