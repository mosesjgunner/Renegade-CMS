# HARD-07 — Baseline evidence (Worker A, analysis only)

Tree: `v1-hard-07-worker-durability` at base `e951ec0` (GitHub main
merge PR #237). Payload **3.90.2** (installed `node_modules`,
`npm ci` completed during this lane). Code reading throughout;
framework claims are from the installed 3.90.2 dist source, cited by
path. Two existing unit suites were run read-only as a spot check
(§13). No product code or tests were changed.

Dispositions used: **VERIFIED** (control exists in code + named test
evidence), **GAP** (severity + exact failure scenario), **RESIDUAL**
(control exists, hardening missing), **OUT-OF-SCOPE** (reason).

---

## 1. Inventory — queues, tasks, worker

### 1a. Framework configuration

`src/payload.config.ts:111-129`: jobs access `queue`/`run`/`cancel`
all owner-only; `deleteJobOnComplete: false`;
`enableConcurrencyControl: true`; `processingOrder: 'createdAt'`
(one global FIFO order, not per-queue); tasks =
`domainRegistrations.tasks + optionalPublicExportTasks()`.

### 1b. Queues and who drains them

Five queues are used — `operations` (incl. `EXECUTION_QUEUE`,
execution/contracts.ts:6), `media`, `media-heavy`, `commerce`,
`analytics` — plus the framework default queue `'default'`, which
**no worker profile drains** (§4d). The worker
(`src/scripts/run-jobs-worker.ts`) polls every
`WORKER_POLL_INTERVAL_MS` (default 10 s, validated 1–60 s, L13-19)
and drains through `runQueueOnce` only:

| Queue       | Drained by profile                                   | Batch                                                 | Order          |
| ----------- | ---------------------------------------------------- | ----------------------------------------------------- | -------------- |
| operations  | default, audience (not commerce-only)                | limit 10, sequential                                  | createdAt FIFO |
| media       | default (unless `WORKER_DELEGATE_MEDIA=true`), media | limit 2, sequential                                   | createdAt FIFO |
| media-heavy | media-heavy                                          | limit `VIDEO_JOB_CONCURRENCY` (1–4, validated L36-42) | createdAt FIFO |
| commerce    | default, commerce-only                               | limit 1                                               | createdAt FIFO |
| analytics   | default, commerce-only                               | limit 1                                               | createdAt FIFO |
| default     | **nobody**                                           | —                                                     | —              |

Production compose runs four worker services (default, account,
media, media-heavy): `compose.production.yaml:139,165,189,223`.
The `account` profile runs **only** the account email outbox sweep
(worker L117-126) — reserved capacity for account/recovery mail,
isolated from audience incidents by construction.

Schedules are handled inside each drain (`runQueueOnce` →
`payload.jobs.handleSchedules`, job-runner.ts:52), so scheduled
tasks exist only for queues that are drained.

### 1c. Task inventory (slug — queue(s) — retries)

Every registered task declares `retries` or inherits the framework
default of **0** (§2). Attempts below are Payload `retries.attempts`
(additional tries after the first run, per §2 semantics):

- **operations**: operations-heartbeat (0), operations-forced-failure
  (2, retry-proof fixture), operations-backup (0),
  execution-outbox-dispatch (2), execution-outbox-handle (2),
  webhook-delivery-dispatch (2), editorial-publish (2),
  audience-email-delivery (3), audience-newsletter-dispatch (3),
  audience-automation-resume (3), audience-form-intake (3),
  audience-telecom-delivery (3), audience-telecom-dispatch (3),
  social-publish (0 — own domain attempt machine, §8),
  network-delivery (MAX_ATTEMPTS−1, network/tasks.ts:23),
  renegade-delivery (same), quality-scan (2),
  content-release-execute (2), community-email-dispatch (**none
  declared → 0**), rc411-public-export-sweep (**none declared → 0**,
  only registered when IPFS env configured, ipfs/task.ts:15-17).
- **media**: media-import / media-render / media-variant-generate /
  media-transcribe / media-tts (4, shared factory, media/tasks.ts:42-60),
  video-process is queued on media-heavy (4), media-usage-reconcile (3),
  podcast-import-media (3), podcast-recording-finalize (3),
  podcast-conform-track (3), podcast-render (3),
  podcast-transcribe (3), podcast-recording-cleanup (2),
  media-peaks (3), audio-recipe-task (3).
- **media-heavy**: creator-media-export (**none declared → 0**),
  creator-synthetic-dub (**none → 0**), creator-transcript-assist
  (**none → 0**), media-peaks and podcast-transcribe also land here
  via creator-studio queue sites.
- **commerce**: commerce-abandon-checkouts (2),
  commerce-process-payment-event (5), commerce-reconcile-payments (3),
  commerce-reconcile-subscriptions (3), commerce-reconcile-referrals (3).
- **analytics**: analytics-retention-cleanup (2),
  analytics-rollup-aggregation (2).
- **AI**: no AI task slug is registered; AI execution rides the
  integrations agent seams (HARD-04 scope, verified absent here).
- **Indexing**: no queue; runs inside `execution-outbox-handle`
  (`processIndexingExecutionEvent`, operations/tasks.ts:122).

Concurrency keys: most tasks declare a `concurrency` function
(per-delivery, per-asset, per-event, or fixed singleton keys such as
`media.video-process:global`, `analytics.retention`). This matters
for §4: Payload's claim query excludes any job whose concurrencyKey
matches a currently-`processing` job's key (framework runJobs,
§3), across **all** queues.

---

## 2. Framework semantics — Payload 3.90.2 (installed dist)

Read in `node_modules/payload/dist/queues/`:

- **No lease, no heartbeat, no execution timeout.** A claim is the
  boolean `processing=true` on the job row
  (`operations/runJobs/index.js`: claim filter requires
  `processing=false`, `hasError != true`, `completedAt` absent,
  `waitUntil` absent or past). Nothing in the framework ever expires
  a claim; the row is not touched while a handler runs. All lease
  behaviour in this product is application-level (§4).
- **Retry semantics** (`errors/handleTaskError.js`): on handler
  throw, if `totalTried >= maxRetries` the job is terminal —
  `hasError=true, processing=false`, error JSON recorded, task log
  appended. Otherwise `waitUntil` is set from the task's backoff
  (`errors/calculateBackoffWaitUntil.js`: exponential =
  `delay × 2^totalTried`) and the job becomes claimable again.
  `maxRetries` = the task's `retries.attempts`; **a task with no
  `retries` config gets maxRetries 0 — its first failure is
  terminal.** No framework path retries forever or hot-loops:
  backoff always sets a future `waitUntil` when attempts remain.
- **No error-class differentiation in the framework.** Any thrown
  error follows the identical retry path; the only special case is
  `JobCancelledError`. Differentiation exists only where handlers or
  domain machines implement it (§8).
- **Unregistered slug = permanent failure if run**: runJobs marks a
  job whose task/workflow slug is not in config `hasError` with
  "not registered" (runJobs/index.js, workflowConfig-missing
  branch). The repo's worker defends against this by filtering every
  drain with `registeredJobs` (worker L51-61), so jobs of a disabled
  module stay queued and resume on re-enable — **VERIFIED** design.
- **Cancellation exists in the framework**: `jobs.cancel` /
  `jobs.cancelByID` (localAPI.js:199-285) set
  `error.cancelled=true, hasError=true, processing=false`. A running
  job is not interrupted mid-handler; the runner's update wrapper
  throws `JobCancelledError` when it next writes the job
  (`operations/runJobs/runJob/getUpdateJobFunction.js:35-38`), and
  the collection beforeChange hook forces a cancelled job to stay
  `hasError` and drops `completedAt` (config/collection.js:256-267)
  — a cancel landing during a run wins over the completion write.
- **Claim is not atomic**: `database/defaultUpdateJobs.js` finds
  matching rows then updates them one by one (no FOR UPDATE / SKIP
  LOCKED) — the repo's own documented RC4-16 finding
  (job-runner.ts:5-20). Mitigation is §3.
- The jobs collection's REST endpoints (`run`, `handleSchedules`)
  are gated by the owner-only jobs access above; collection CRUD
  access is all `false` and the collection is admin-hidden
  (payload.config.ts:119-127 override changes only admin grouping).

---

## 3. Duplicate workers / drain serialization — VERIFIED

- `runQueueOnce` (operations/job-runner.ts:48-57) serializes every
  drain of a queue across processes/profiles behind a per-queue
  PostgreSQL advisory lock (`withExecutionLock`), running the
  caller's `beforeRun` reconciler inside the lock before schedules
  and the drain. All production drains go through it (worker is the
  only production caller of `payload.jobs.run`; grep over `src/`
  finds no other).
- `runJobByIdOnce` (job-runner.ts:86-113) refuses claimed, completed,
  terminal and not-yet-due jobs under the same lock — but has **no
  production caller** (see §5).
- Receipts: RC4-15 fault-injection integration suite
  (`tests/integration/rc415-jobs-webhooks-faults.integration.test.ts`):
  (a) exactly-once under two concurrent in-process runners, (a2)
  exactly-once across two OS processes, (c) stranded operations job
  reclaimed and its concurrency key un-poisoned, (f) runByID guard
  refusals. Read, not re-run in this lane (integration suite needs a
  live PostgreSQL; see §13).

Residual: the lock is conventional. An owner-only REST `run` call
(payload-jobs endpoint) bypasses `runQueueOnce`; with access
owner-only this is an accepted operator action, not a tenant path.

---

## 4. Lease / stale-claim recovery — the coverage map

Payload has no lease (§2), so each family needs its own reconciler
that resets `processing=true` rows older than a threshold. The
established pattern (operations, media variants) consumes one
attempt per reset with exponential `waitUntil`, and marks the job
`hasError` (`StaleClaimRecoveryExhausted`) at budget — an honest
terminal state instead of an infinite reset loop.

### 4a. Covered families — VERIFIED

- **Operations queue** — `recoverStaleOperationsJobs`
  (operations/tasks.ts:290-371), run as the operations drain's
  `beforeRun` inside the lock (worker L164-178). Threshold 15 min
  (`OPERATIONS_STALE_CLAIM_MS`), 6 h carve-out for
  operations-backup; uniform budget 4 (rationale documented
  L279-289: heartbeat/backup declare `retries: 0`, so mirroring task
  config would give the longest-side-effect tasks no budget).
- **media-variant-generate** — `recoverStaleMediaVariantJobs`
  (media/tasks.ts:183-248), run in `runMediaQueue`'s `beforeRun`;
  budget 4 mirroring the task config; the doc comment (L166-182)
  records why: the queue-site idempotency check keeps returning the
  stuck job, so without this the asset's variants never finish.
- **Creator captions family** (media-heavy) —
  `recoverCreatorCaptionJobs` (caption-worker-recovery.ts:6-60):
  podcast-transcribe, media-peaks, creator-transcript-assist,
  creator-synthetic-dub; 35 min cutoff (above the 30 min ASR
  deadline), budget via `totalTried`, terminal `hasError`
  (`CreatorCaptionClaimExpired`) past 2 prior tries; re-checks the
  row under an upload lock before resetting.
- **Creator media exports** — `recoverCreatorMediaExports`
  (media-edit-exports.ts:384-445): stale domain rows are marked
  `failed` with an operator-readable error ("The worker was
  interrupted. Retry this export.") and a still-processing payload
  job is forced `hasError` — honest terminal, user retries manually.
- **Commerce domain rows** — `recoverStaleCommerceJobs`
  (commerce/tasks.ts:919ff) resets stale
  `payment-webhook-events.processingState` to `received` and
  re-queues the event (idempotent handler: a processed inbox returns
  early), and reconciles outstanding fulfillment. Payload-jobs side
  has a defect — §4f.
- **Email outboxes (domain rows, not payload jobs)** —
  `recoverEmailOutbox` (audience/tasks.ts:588ff) re-drives
  `email-deliveries` in `queued`, plus `sending` rows whose
  `leaseUntil` expired; the delivery row carries its own lease,
  attempt count and dead-letter state (§8). `recoverAccountEmailOutbox`
  (email/outbox.ts:411) is the account-boundary equivalent;
  `recoverSocialOutbox` (social/tasks.ts:801) the social one.
- **Scheduled publishing** — `reconcileScheduleWorkerJobs`
  (editorial/scheduler.ts:276ff) reclaims `scheduled-publish-jobs`
  whose `leaseExpiresAt` passed (`reclaimedStaleLeases` counter).
- **Video assets (domain rows)** — `recoverStaleVideoJobs`
  (video-workflow.ts:175-190) re-queues assets stuck in
  probing/processing past their `heartbeatAt` — but see §4b: it does
  not reset the payload job.

### 4b. GAP (P1) — video-process: re-queue without claim reset blocks all video work

`queueVideoProcessing` (video-workflow.ts:147-173) queues
`video-process` on `media-heavy`; the task's concurrency key is the
constant `media.video-process:global` (media/tasks.ts video-process
config). Scenario: the media-heavy worker is killed mid-process.
The asset row goes stale; `recoverStaleVideoJobs` (media-heavy
profile only, worker L144) queues a replacement job — but the
stranded payload-jobs row still has `processing=true` and the
global concurrency key, so Payload's claim query excludes the
replacement (and every other video-process job, forever) and the
stranded row itself is never claimable. No other code resets
`video-process` payload rows (grep: no taskSlug filter for it
outside migrations/types). **One worker death permanently halts all
video processing until manual database intervention** — silent
(the asset shows `queued` again after each futile re-queue).
Fix F7-1.

### 4c. GAP (P1) — media queue: most families have no payload-jobs reconciler

The media drain's only `beforeRun` reconciler is
`recoverStaleMediaVariantJobs`, scoped to the single slug
`media-variant-generate` (media/tasks.ts:196-207). Queued on
`media` with **no** stale-claim path: media-import, media-render,
media-transcribe, media-tts (per-asset concurrency keys),
podcast-import-media, podcast-recording-finalize,
podcast-conform-track, podcast-render, media-peaks,
audio-recipe-task, media-usage-reconcile, podcast-recording-cleanup.
Sharpest evidence: `recoverStalePodcastRenderJobs`
(render-service.ts:687-751) implements exactly the standard pattern
for podcast-render — and has **no production caller** (grep: only
`tests/unit/podcast-studio-render.test.ts:262,274` call it; the
worker never imports it). For every one of these families the
failure shape is the one the variant reconciler's own comment
describes: the queue sites dedupe on an "active" job
(`!hasError && !completedAt` — render-service.ts:661,
intelligence/service.ts:407, conform-service.ts:520,
finalize.ts:731, import-media.ts:393), so a stranded claim is
returned to every later request as if it were live work; the item
wedges permanently and silently. Fix F7-2.

### 4d. GAP (P1) — episode transcription queues onto the undrained `default` queue

`queueTranscriptionTask` (intelligence/service.ts:409-412) passes a
queue only when its caller supplies one. The podcast-studio episode
route's default POST path (transcribe/route.ts:68-72) supplies
none, so the job is created with the jobs collection's
`defaultValue: 'default'` for the queue field (framework
config/collection.js:204-211). No worker profile drains `default`
(§1b), no schedule targets it. The route returns
`{ jobId, queued: true }` for a job that will never execute; the
creator-studio caption path is unaffected (it passes
`mediaEditQueue` explicitly, media-edit-captions.ts:119ff). This is
silent non-delivery of a user-requested transcription. Fix F7-3.

### 4e. GAP (P2) — analytics queue has no reconciler

Nothing resets stale claims for queue `analytics` (grep: no
recover function references it). Both analytics tasks have fixed
singleton concurrency keys (`analytics.retention`,
`analytics.rollup`, analytics/tasks.ts:22,76). A worker killed
mid-run strands the claim; every daily scheduled successor carries
the same key and is excluded by the claim query — retention cleanup
(expired-event deletion) and rollups stop permanently and silently.
Lower impact than §4b/§4c (internal reporting/retention, no user
work product lost mid-flight), hence P2. Fix F7-4.

### 4f. GAP (P2) — commerce payload-jobs reset has no budget

`recoverStaleCommerceJobs`' payload-jobs branch
(commerce/tasks.ts:976-1019) resets stale processing rows for
commerce-reconcile-subscriptions / -referrals /
commerce-process-payment-event with `data: { processing: false }`
only — no attempt consumption, no backoff, no terminal state, and
the webhook-event branch queues a fresh replacement job on every
pass. A handler that kills the worker process (poison payload)
loops forever at the 10-minute sweep cadence, never reaching the
honest terminal state the other reconcilers produce. The money
effects stay safe (handler idempotency, HARD-06 §1b) — this is a
durability/abuse gap, not a double-charge path. Fix F7-5.

---

## 5. Dead-letter and cancellation — state VERIFIED, operator action GAP (P2)

- **Terminal state exists and is honest**: exhausted jobs land at
  `hasError=true` with the error JSON and a full per-attempt `log`;
  `deleteJobOnComplete: false` keeps completed and failed rows as
  the durable record.
- **Visibility exists**: operations diagnostics counts failed jobs
  and lists up to 25 recent failures with their last failed log
  entry (operations/diagnostics.ts:157-167, 285-287).
- **Domain dead-letters exist** where the domain owns the row:
  email deliveries (`dead-letter` status, audience/tasks.ts:361),
  execution events (`dead-letter` state, operations/tasks.ts:139),
  webhook deliveries (dead-letter at `WEBHOOK_FAILURE_LIMIT = 5`,
  subscription disabled, manual redeliver —
  integrations/service.ts:256, contracts.ts:3,
  reconciliation.ts:130-140), social queue items (§8).
- **GAP**: for payload-jobs themselves there is **no operator
  action**: `payload.jobs.cancel`/`cancelByID` have zero callers in
  `src/` (grep), `runJobByIdOnce` has zero production callers, the
  collection is admin-hidden with CRUD access all `false`, and no
  route requeues a `hasError` job. An operator who finds a dead
  letter in diagnostics can act only through domain-specific retry
  routes (audience email retry, commerce webhook retry) or direct
  database edits. The plan's "dead-letter/manual review" inventory
  item is therefore half-met: review yes, manual recovery no.
  Fix F7-6.

---

## 6. Admission, fairness, reserved capacity

- **Admission — GAP (P2)**: no enqueue-time bound exists anywhere.
  Grep finds no queue-depth/pending-count check at any of the ~41
  `payload.jobs.queue` call sites, and the framework has none. What
  bounds growth today is indirect: most queue sites dedupe on an
  existing active job or a domain idempotency key (media, podcast,
  email deliveries via `deliveryIdempotencyKey`), concurrency keys
  collapse same-key work at claim time, and drain batches are
  bounded per cycle. A tenant who can create _distinct_ work
  (uploads, renders, a large campaign) can still grow the backlog
  without limit; the appliance degrades by latency, not by a safe
  rejection. Fix F7-8 (single seam: jobs-collection create hook).
- **Fairness — GAP (P2)**: within the operations queue, one FIFO
  order serves every class. `queueNewsletterDeliveries`
  (audience/service.ts:1192-1199 and list path) creates **one
  payload job per recipient**; the operations drain is sequential,
  limit 10 per ~10 s cycle. A 10k-recipient campaign therefore
  occupies the queue for hours ahead of later editorial-publish,
  webhook-dispatch, execution-outbox and backup jobs (all younger,
  all behind it in createdAt order). Mitigations that keep this P2
  rather than P1: sends also flow through `recoverEmailOutbox`,
  which calls the delivery handler directly (limit 100/cycle,
  transactional before marketing, audience/tasks.ts:617-622), and
  account mail has its own profile (§1b). The _non-email_
  operations classes have no such bypass. Fix F7-7.
- **Reserved capacity — VERIFIED**: account profile isolation
  (worker L117-126); transactional-before-marketing ordering in the
  audience sweep; media / media-heavy profile separation with
  `VIDEO_JOB_CONCURRENCY` capped 1–4; commerce and analytics drains
  are separate queues with their own locks, so an operations flood
  cannot starve payment-event processing.
- **Per-class execution caps**: drain limits in §1b are the only
  caps; there is no per-task-class concurrency limit inside a queue
  beyond Payload concurrency keys (which serialize same-key work —
  e.g. singleton keys make heartbeat/backup/outbox-dispatch
  effectively single-flight).

---

## 7. Kill-switch interaction (HARD-03 cross-reference) — VERIFIED

The lifecycle question owned here: does a job that was queued
_before_ a halt, and retries _after_ it, re-check the switch at
handoff? Yes, on every send family, because the check sits at
adapter selection / attempt execution inside the handler, not at
enqueue:

- Email: `selectEmailAdapterForBoundary` returns the disabled
  adapter when `messagingHalted()` (email/delivery.ts:362) and is
  called inside the delivery handler per attempt
  (audience/tasks.ts:124). The handler also re-reads pauses
  immediately before dispatch (audience/tasks.ts:158-190) and
  re-checks suppression/eligibility per attempt (L84-119) — a late
  unsubscribe or pause wins over the queued snapshot.
- Telecom: adapter factory returns the disabled adapter under halt
  (telecom/tasks.ts:77).
- Social: the publish attempt checks `messagingHalted()` and
  refuses with an operator-readable reason (social/tasks.ts:457-459).
- Account outbox runs on its own profile, so an audience-side halt
  response (profile shutdown) cannot take account mail with it.

Kill-switch _semantics_ themselves are HARD-03's, closed there;
nothing in the job lifecycle caches a pre-halt adapter across
retries.

---

## 8. Retry differentiation — VERIFIED at domain machines, RESIDUAL (P3) at plain handlers

Framework retries are error-blind (§2). The domain machines that
own external effects implement the required differentiation:

- **Email deliveries** (audience/tasks.ts:340-525): failure kinds
  `permanent → failed` (no retry), `unknown → unknown` state +
  provider reconcile by idempotency key before any resend,
  `retryable → queued` with exponential `nextAttemptAt`; cycle
  attempt cap 4 → `dead-letter`. Interrupted `sending` rows become
  `unknown` ("provider acceptance requires reconciliation"),
  never blindly resent (L127-156).
- **Social publish** (social/tasks.ts): task retries 0; the domain
  machine retries only error kinds safe to repeat (transient,
  rate-limit), bounded by `MAX_PROVIDER_ATTEMPTS`; unknown remote
  outcome is reconcile-only, never blind-retried, including via the
  operator retry gate (L84-115, `canOperatorRetrySocialQueueItem`).
- **Webhooks** (operations/tasks.ts:168-210 dispatch +
  integrations): bounded by `WEBHOOK_FAILURE_LIMIT`; failure
  classification separates transient network (backoff) from
  dead-letter (subscription disabled, manual redeliver).
- **Execution outbox** (operations/tasks.ts:107-165):
  `ExecutionError.retryable` decides `retrying` vs `dead-letter`
  with `lastError` recorded.
- **Media podcast tasks**: permanent errors are converted to
  completed outputs so framework retries are spent only on
  transient fetch/network errors (media/tasks.ts:318, 499, 576
  comments and handlers).
- **Revoked permissions / exhausted budgets are not retried
  endlessly**: send paths re-check halt/pause/suppression per
  attempt (§7); commerce/AI budget enforcement is HARD-03/HARD-04
  scope and is re-evaluated inside handlers per attempt by the same
  adapter-selection pattern.

RESIDUAL (P3): plain handlers without a domain machine
(editorial-publish on a deleted contract, quality-scan,
commerce-process-payment-event permanent inbox states) throw
permanent errors into the framework ladder — bounded (attempts
2–5, exponential backoff) and terminal, but wasteful and
indistinguishable in the dead-letter list. Fix F7-9. Tasks with no
declared retries (creator-media-export, creator-synthetic-dub,
creator-transcript-assist, community-email-dispatch,
rc411-public-export-sweep) terminal-fail on the _first_ error,
transient included; for the creator family the domain recoveries
in §4a convert that to an honest user-visible failure, and the two
scheduled sweeps are re-created by their next cron tick — bounded
and honest, recorded here as the reason no separate fix is filed.

---

## 9. Failure modes (plan bullet 3) — synthesis

| Moment of worker death                               | Mechanism                                                                                   | Effect class                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before claim                                         | Job stays queued; drain claims only `processing=false` rows                                 | No effect; exactly-once preserved                                                                                                                                                                                                                                                                                                                                                                                                              |
| During run (claim held)                              | Row stranded `processing=true`; family reconciler (§4) resets with budget or terminal-marks | At-least-once execution; handlers must be replay-safe (below)                                                                                                                                                                                                                                                                                                                                                                                  |
| After handler DB commit, before job completion write | Job re-runs from the top                                                                    | Safe only where handlers are replay-safe — VERIFIED for: payment events (processed-inbox early return + dedupe, HARD-06 §1b), email deliveries (terminal-state early return + lease + idempotency key), media variants (ready variants preserved, per-asset key), podcast render (render-record idempotency key completes in place, render-service.ts:687-696), refunds (HARD-06 §1c), editorial publish (domain job row + lease in scheduler) |
| After provider handoff, before local record          | Uncertain external effect                                                                   | Email → `unknown` + reconcile-before-resend; social → unknown-outcome reconcile-only; commerce → provider inbox/webhook truth re-driven. No blind resend found on any send path read                                                                                                                                                                                                                                                           |
| On restart                                           | Worker resumes polling; schedules re-handled inside the next drain; stranded claims per §4  | Recovery latency = poll interval + stale threshold (15 min default)                                                                                                                                                                                                                                                                                                                                                                            |

Replay-safety was **not** exhaustively verified for every one of
the ~40 handlers (see §13 limitations): quality-scan,
content-release-execute and the network delivery tasks were read
for bounds but their commit-before-ack replay behaviour was not
fully traced.

---

## 10. Worker lifecycle — VERIFIED

- **Shutdown**: `process.once('SIGTERM'/'SIGINT')` → stop accepting
  cycles, await the in-flight cycle, `payload.destroy()`, exit 0;
  a 25 s deadline forces exit 1 (worker L230-248). A handler longer
  than the deadline is abandoned mid-run — by design, landing in
  the §4 recovery paths (which is why §4b–§4e matter).
- **Heartbeat**: every profile writes
  `/tmp/renegade-worker/heartbeat.json` (observedAt, pid, profile)
  at the end of each cycle (worker L68-74). Consumer:
  `docker/worker-healthcheck.mjs` — exit 1 when the file is missing
  or older than `WORKER_HEARTBEAT_MAX_AGE_MS` (default 45 s).
  Operations diagnostics separately derives worker health from the
  operations-heartbeat job's completion age
  (diagnostics.ts:190-196). The heartbeat is liveness only; it
  triggers no recovery itself — recovery is poll-driven by
  whichever workers are alive.

---

## 11. Provider timeouts; partial output cleanup — VERIFIED

- Outbound HTTP goes through `safeFetch` with
  `AbortSignal.timeout` (core/external-boundary.ts:141-145);
  SMTP carries connection/greeting/socket timeouts from config
  (email/delivery.ts:268-270); webhook failure classification
  treats timeout/599 as transient with a 10 s threshold
  (integrations/service.ts:240-249). AI provider timeouts are
  HARD-04 scope.
- Partial media output: render workdir is removed in a `finally`
  (render-service.ts:624); creator export temp directories are
  removed in `finally` (media-edit-exports.ts:365); variant
  generation preserves already-ready variants on re-run
  (media/tasks.ts §4a comment); the media factory handler returns
  `completed:false` without side effects for cancelled jobs and
  tombstoned assets (media/tasks.ts:74-118).

---

## 12. Retention — RESIDUAL (P3)

`deleteJobOnComplete: false` and no pruning anywhere (grep: no
delete path for payload-jobs in `src/`): job rows and their `log`
arrays grow without bound. Diagnostics reads bounded windows
(250 latest / 25 failures), so this is a slow storage/ hygiene
residual, not a correctness gap. Fix F7-10.

---

## 13. Method, tests read/run, limitations

- Read in full: payload.config jobs block; run-jobs-worker.ts;
  operations/job-runner.ts; operations/tasks.ts; media/tasks.ts
  (factory + variant reconciler); commerce/tasks.ts recovery;
  audience/tasks.ts (delivery handler, outbox, dispatch);
  social/tasks.ts retry gates; Payload 3.90.2 dist queues sources
  (runJobs, handleTaskError, calculateBackoffWaitUntil,
  getUpdateJobFunction, localAPI cancel/queue, collection config,
  defaultUpdateJobs).
- Read targeted sections of every other task file, queue site and
  recovery function cited above.
- Tests read: rc415 fault-injection suite (legs a/a2/b/c/f),
  commerce-stale-jobs, podcast-studio-render recovery tests.
- Tests **run** (read-only, after `npm ci` completed):
  `tests/unit/commerce-stale-jobs.test.ts` +
  `tests/unit/podcast-studio-render.test.ts` — 16/16 pass. This
  proves the commerce reset and the (unwired) render reconciler
  behave as their code reads; it does not prove any §4 gap leg.
- **NOT EXAMINED / limitations**: (1) the rc415 integration suite
  and any live-PostgreSQL leg — not run (no isolated DB provisioned
  for this analysis lane); duplicate-worker and kill-mid-run claims
  rest on code + the suite's recorded legs at its own candidate.
  (2) Replay-safety tracing for quality-scan,
  content-release-execute, network-delivery/renegade-delivery
  handlers (§9). (3) Whether compose's media profile and default
  profile both draining `media` can double-run the variant
  reconciler — the drain lock serializes the drains themselves and
  the reconciler runs inside it, so this was closed by reading
  job-runner.ts, not by a live two-worker run. (4) HARD-03/HARD-04
  internals beyond the §7 interaction seam, per scope.
