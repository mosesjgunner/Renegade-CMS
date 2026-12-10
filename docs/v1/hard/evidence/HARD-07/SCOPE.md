# HARD-07 — Scope, dispositions, and ordered fix list for Worker B

Program: V1-HARD-01, lane HARD-07 — "Worker durability, resource and
abuse controls" (adopted plan, 2026-12-05).
Tree: `v1-hard-07-worker-durability` at base `e951ec0` (GitHub main,
merge PR #237). Payload framework version in tree: **3.90.2**
(`node_modules/payload/package.json`).
Worker A = analysis only (this document + BASELINE.md +
control-matrix.csv). Worker B implements the fixes below. Full
evidence for every disposition is in `BASELINE.md` (same directory);
section references below point there.

## Scope as adopted

- Extend PostgreSQL job infrastructure; inventory lease duration,
  heartbeat, timeout, retry/backoff, max attempts, dead-letter/manual
  review, idempotency, priority/fairness and cancellation.
- Bound all queue admission and execution (upload, render, email, AI,
  indexing, social, webhooks). Prevent a tenant, provider or task
  class monopolizing the appliance. Reserve essential operational
  capacity.
- Test worker termination before work, during lease, after commit but
  before acknowledgement, after provider handoff and on restart.
  Explicitly distinguish exactly-once database effects from
  at-least-once delivery and uncertain external effects.
- Ensure retries are bounded and differentiated for transient errors,
  permanent invalid input and authorization failures. Never retry
  revoked permissions or exhausted budgets endlessly.
- Test queue backlog, expired leases, duplicate workers, process
  cancellation, partial media output cleanup and provider timeouts.
- Acceptance: recoverable jobs resume or enter an honest
  terminal/review state; no silent loss, duplicated financial effect
  or unbounded retry. Capacity and kill-switch controls survive
  multiple workers.

## Exclusions (filed, not absorbed)

- HARD-03 owns kill-switch/quota semantics; HARD-04 owns AI execution
  governance. This lane verifies only the job-lifecycle interaction:
  whether a queued/retried job re-checks those controls at handoff
  time (BASELINE §7 — VERIFIED).
- PERF-10/11/12 own measured efficiency of the same workloads;
  HARD-08 owns migration/lock resilience; HARD-12 owns
  observability/runbooks (dead-letter _visibility_ plumbing beyond
  the existing diagnostics surface is HARD-12's; the missing operator
  _action_ on dead letters is this lane's, F7-6).
- Owner decision register items (A09, Neo4j, import collisions,
  standing enforcement, federation labeling): no intersection with
  this lane's findings; untouched.

## Per-item disposition (summary; evidence in BASELINE.md)

| Item                                                                               | Disposition                                                                                                                               |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Framework retry/backoff/max-attempts (Payload 3.90.2)                              | VERIFIED — every task bounded (BASELINE §2)                                                                                               |
| Drain serialization / duplicate workers (advisory lock)                            | VERIFIED (BASELINE §3; RC4-15 fault-injection receipts)                                                                                   |
| Stale-claim recovery — operations queue                                            | VERIFIED (BASELINE §4a)                                                                                                                   |
| Stale-claim recovery — media-variant-generate                                      | VERIFIED (BASELINE §4a)                                                                                                                   |
| Stale-claim recovery — commerce payment lane                                       | VERIFIED-WITH-GAP → F7-5 (P2)                                                                                                             |
| Stale-claim recovery — creator captions/exports (media-heavy)                      | VERIFIED (BASELINE §4a)                                                                                                                   |
| Stale-claim recovery — video-process                                               | **GAP P1** (BASELINE §4b) → fix F7-1                                                                                                      |
| Stale-claim recovery — rest of media queue                                         | **GAP P1** (BASELINE §4c) → fix F7-2                                                                                                      |
| Queue assignment — episode transcription lands on undrained `default` queue        | **GAP P1** (BASELINE §4d) → fix F7-3                                                                                                      |
| Stale-claim recovery — analytics queue                                             | **GAP P2** (BASELINE §4e) → fix F7-4                                                                                                      |
| Dead-letter state (hasError terminal + diagnostics visibility)                     | VERIFIED as state; **GAP P2** for operator action (BASELINE §5) → fix F7-6                                                                |
| Cancellation of queued/running jobs                                                | **GAP P2** — framework API exists, zero production callers (BASELINE §5) → fix F7-6                                                       |
| Admission bounds at enqueue                                                        | **GAP P2** — no pending-depth cap anywhere (BASELINE §6) → fix F7-8                                                                       |
| Fairness — operations queue FIFO vs campaign email flood                           | **GAP P2** (BASELINE §6) → fix F7-7                                                                                                       |
| Reserved capacity (account profile, transactional-first sweep, profile separation) | VERIFIED (BASELINE §6)                                                                                                                    |
| Retry differentiation (transient/permanent/auth/unknown)                           | VERIFIED at domain machines (email, social, webhooks, execution outbox); RESIDUAL P3 at plain framework handlers (BASELINE §8) → fix F7-9 |
| Kill-switch / pause / suppression re-check on retry (HARD-03 interaction)          | VERIFIED (BASELINE §7)                                                                                                                    |
| Handler replay-safety (commit-before-ack) for money/email/media/render             | VERIFIED (BASELINE §9)                                                                                                                    |
| Worker shutdown (SIGTERM/SIGINT)                                                   | VERIFIED (BASELINE §10)                                                                                                                   |
| Worker heartbeat + healthcheck                                                     | VERIFIED (BASELINE §10)                                                                                                                   |
| Provider timeouts; partial media output cleanup                                    | VERIFIED (BASELINE §11)                                                                                                                   |
| payload-jobs row retention (no pruning)                                            | RESIDUAL P3 (BASELINE §12) → fix F7-10                                                                                                    |

Three P1 findings, all the same root shape: **a job whose worker dies
mid-run (or which is routed to a queue nobody drains) can be lost
silently and permanently, with its concurrency key poisoned** — the
exact failure the operations/media-variant/commerce reconcilers were
built to prevent, present in the families those reconcilers do not
cover.

---

## Ordered fix list for Worker B

Order is by severity, then by dependency. Each fix names files, the
change, the negative test to add, and whether a migration is needed.
All fixes reuse the existing stale-claim reconciler pattern
(`recoverStaleOperationsJobs`, operations/tasks.ts:290-371;
`recoverStaleMediaVariantJobs`, media/tasks.ts:183-248) — do not
invent a parallel mechanism.

### F7-1 (P1) — video-process: reset the stranded payload job, not just the asset

Files: `src/modules/media/video-workflow.ts`
(`recoverStaleVideoJobs`, L175-190), `src/scripts/run-jobs-worker.ts`
(no change expected — the media-heavy profile already calls it).

Change: `recoverStaleVideoJobs` currently re-queues a fresh
`video-process` job for each stale `video-assets` row but never
touches the stranded `payload-jobs` row. Because the task's
concurrency key is the constant `media.video-process:global`
(media/tasks.ts, video-process task config), the stranded
`processing=true` row excludes **every** later video-process job from
Payload's claim query forever. Extend the sweep: for each stale
asset, first find `payload-jobs` rows with
`taskSlug = 'video-process'`, `processing = true`,
`completedAt` absent, `updatedAt` older than the same stale
threshold, and apply the standard reconciler update — reset
`processing=false`, consume one attempt (`totalTried + 1`,
exponential `waitUntil`), or mark `hasError` with
`StaleClaimRecoveryExhausted` once `totalTried >= 4` (the task's
declared attempts). Only then re-queue via `queueVideoProcessing`
(its force-key already makes the replacement distinct). Keep the
asset-level heartbeat logic unchanged.

Negative tests: unit (fake payload, pattern of
`tests/unit/commerce-stale-jobs.test.ts`) — (1) a stale asset plus a
stranded processing payload job → job reset with attempt consumed,
replacement queued; (2) stranded job at `totalTried >= 4` → job
`hasError`, no replacement queued for that claim; (3) a _live_
processing job younger than the threshold → untouched.
Existing test that must stay green:
`tests/unit/commerce-stale-jobs.test.ts` (pattern reference).

Migration needed: **N**.

### F7-2 (P1) — Media queue: one stale-claim reconciler for every media-queue task family

Files: `src/modules/media/tasks.ts` (generalize
`recoverStaleMediaVariantJobs` L183-248 into a shared helper),
`src/modules/podcast-studio/render/render-service.ts`
(`recoverStalePodcastRenderJobs` L687-751 — already written, never
wired), `src/scripts/run-jobs-worker.ts` (`runMediaQueue` beforeRun,
L83-108).

Change:

1. Extract the per-slug reconciler body (find stale processing rows →
   budget-checked reset or terminal `hasError`) into one helper
   parameterised by `(taskSlug, maxAttempts, staleMs)`, mirroring
   each task's declared `retries.attempts`.
2. Wire it in `runMediaQueue`'s `beforeRun` (inside the advisory
   lock, beside the existing variant sweep) for every task family
   actually queued on the `media` queue that lacks coverage:
   `media-import`, `media-render`, `media-transcribe`, `media-tts`
   (attempts 4, per-asset keys), `podcast-import-media`,
   `podcast-recording-finalize`, `podcast-conform-track`,
   `media-peaks`, `audio-recipe-task`, `media-usage-reconcile`
   (attempts 3), `podcast-recording-cleanup` (attempts 2). Use a
   per-family stale threshold at least as large as the family's
   longest legitimate handler runtime (the operations reconciler's
   backup carve-out at operations/tasks.ts:287-289 is the precedent:
   long-running families get their own threshold entry, e.g.
   renders/imports ≥ 30 min).
3. Call the already-existing `recoverStalePodcastRenderJobs` from
   the same `beforeRun` (it is dead code in production wiring today;
   only its unit test calls it).

Negative tests: unit per family pattern — a stranded processing row
older than threshold is reset once with attempt consumed; at budget
it goes `hasError` and the family's queue-site dedupe
(e.g. render-service.ts:661 `!job.hasError && !job.completedAt`)
then permits a fresh queue. Integration (rc415 style): kill a
worker mid-render, assert the render completes after recovery with
exactly one output asset.

Migration needed: **N**.

### F7-3 (P1) — Episode transcription must not queue onto the undrained `default` queue

Files: `src/modules/podcast-studio/intelligence/service.ts`
(`queueTranscriptionTask`, L376-427),
`src/app/(frontend)/api/podcast-studio/episodes/[episodeId]/transcribe/route.ts`
(caller at L68-72).

Change: `queueTranscriptionTask` spreads `input.queue` only when the
caller supplies one; the episode route does not, so the job is
created with the jobs-collection default queue `'default'`
(framework collection defaultValue, BASELINE §4d), which **no worker
profile drains** (worker drains operations/media/media-heavy/
commerce/analytics only). Give `queueTranscriptionTask` a required
default: when `input.queue` is absent, queue on `'media'` (the queue
every other podcast task uses, and the one F7-2 makes
stale-claim-safe). Do not add a `default`-queue drain to the worker —
`default` should stay a bug-magnet that fails loudly, not a silent
second media queue. Add a startup/test assertion that every
registered task's known queue sites name a drained queue (the
worker already computes `registeredJobs` from config; a unit test
over the queue-site table is enough).

Negative test: unit — `queueTranscriptionTask` without a queue
argument creates the job with `queue: 'media'`; the episode route's
queued transcription is claimable by a media-queue drain.

Migration needed: **N**.

### F7-4 (P2) — Analytics queue stale-claim recovery

Files: new `recoverStaleAnalyticsJobs` beside
`src/modules/analytics/tasks.ts`, wired in
`src/scripts/run-jobs-worker.ts` before the analytics
`runQueueOnce` (L200).

Change: apply the standard reconciler to queue `'analytics'`
(both tasks, attempts 2, stale threshold 15 min — both handlers are
short batch jobs). Today a stranded claim permanently poisons the
fixed concurrency keys `analytics.retention` / `analytics.rollup`,
so the daily retention cleanup and rollup silently never run again.

Negative test: unit — stranded processing analytics job older than
threshold → reset with attempt consumed; at budget → `hasError`;
the next scheduled job with the same concurrency key is claimable.

Migration needed: **N**.

### F7-5 (P2) — Commerce stale-claim reset must consume budget and terminate

Files: `src/modules/commerce/tasks.ts` (`recoverStaleCommerceJobs`,
L919-1024; payload-jobs reset loop at L976-1019).

Change: the payload-jobs reset currently writes only
`{ processing: false }` — no `totalTried` increment, no `waitUntil`
backoff, no terminal state. A job whose handler kills the worker
process (poison payload) is reset and re-executed every sweep
(≥10 min cadence) **forever**, and the webhook-event branch queues a
fresh replacement job on every reset. Mirror the operations
reconciler: consume one attempt per reset with exponential
`waitUntil`; at the task's declared attempts
(`commerce-process-payment-event` 5, reconcilers 3) mark `hasError`
(`StaleClaimRecoveryExhausted`) and stop re-queueing replacements
for that event (the inbox row's own state machine remains the
operator-visible record). Keep the payment-webhook-events
`processingState` reset itself — only its budget behaviour changes.

Negative tests: extend `tests/unit/commerce-stale-jobs.test.ts` —
(1) reset of a job at budget → `hasError`, no new job queued;
(2) reset below budget → `totalTried` incremented and `waitUntil`
in the future; existing three tests stay green.

Migration needed: **N**.

### F7-6 (P2) — Operator cancellation + dead-letter requeue for payload-jobs

Files: new owner-gated route beside
`src/app/(frontend)/api/operations/` (e.g.
`api/operations/jobs/[jobId]/route.ts`), using
`src/modules/operations/job-runner.ts` conventions; framework APIs:
`payload.jobs.cancelByID` and a requeue update (Payload 3.90.2
localAPI, BASELINE §5).

Change: today the framework's cancellation API and this repo's
`runJobByIdOnce` have **zero production callers**, the jobs
collection is admin-hidden with all API access `false`, and a
`hasError` job can be _seen_ (operations diagnostics: failed count +
25 recent failures) but never _acted on_ except via domain-specific
retry routes (audience email, commerce webhooks). Add one
owner/operator-gated route with two actions on a single job id:

1. **Cancel** — `payload.jobs.cancelByID({ id })` for a queued or
   processing job. Honest semantics, stated in the response: a
   queued job will never run; a _running_ single-task handler is not
   interrupted mid-handler — the framework's cancelled flag wins at
   its completion write (beforeChange hook forces
   `hasError`/`processing=false`, drops `completedAt`), and the
   domain row (delivery/queue item) remains the operator's record.
2. **Requeue** — for a `hasError` job only: clear `hasError`/`error`,
   set `processing=false`, `totalTried=0`, `waitUntil=null`, so the
   next drain of its queue claims it. Refuse requeue for jobs whose
   task slug is unregistered in the current config (they would
   terminal-fail again instantly; the worker deliberately leaves
   those queued for module re-enable).

Both actions audit-log the acting operator id and job id. No new
collection, no admin-UI work in this fix (UX owns presentation).

Negative tests: integration — (1) cancel a queued job → it never
executes, row shows `error.cancelled`; (2) cancel a running job →
handler completes its in-flight write but the job lands cancelled,
not completed; (3) requeue a `hasError` job → it runs once on the
next drain; (4) requeue of an unregistered-slug job → refused;
(5) non-operator caller → 403 for both actions.

Migration needed: **N**.

### F7-7 (P2) — Reserve operations-queue drain capacity per task class

Files: `src/scripts/run-jobs-worker.ts` (default/audience profile
operations drain, L164-178).

Change: the operations drain is one FIFO (`processingOrder:
'createdAt'`) sequential batch of 10 per cycle for every operations
task class. `queueNewsletterDeliveries`
(audience/service.ts:1113ff) enqueues **one payload job per
recipient** on this queue, so one large campaign creates a backlog
that delays editorial-publish, webhook-delivery-dispatch,
execution-outbox and operations-backup jobs behind it for hours
(drain ≈ 60 jobs/min best case). Split the drain into two
`runQueueOnce` calls under the same `'operations'` lock key, in
this order: (1) `where` = registeredJobs AND
`taskSlug != 'audience-email-delivery'`, limit 10, sequential;
(2) `where` = registeredJobs AND
`taskSlug = 'audience-email-delivery'`, limit 10, sequential.
Non-email operations work thereby gets a full batch every cycle
regardless of campaign backlog; email keeps its own batch plus the
existing outbox sweep bypass (recoverEmailOutbox calls the handler
directly, limit 100/cycle, transactional first). Do not change
queue names or the reconciler's queue filter.

Negative test: integration — seed 50 queued email-delivery jobs
older than one editorial-publish job; after one worker cycle the
publish job has executed and at most one batch of email jobs has.

Migration needed: **N**.

### F7-8 (P2) — Bound payload-jobs admission per queue

Files: `src/payload.config.ts` `jobsCollectionOverrides`
(L119-127) — add a `beforeChange` create hook on the jobs
collection (the one seam every `payload.jobs.queue` call passes
through; ~41 direct queue sites make per-site caps unenforceable).

Change: on create, count pending rows (`completedAt` absent,
`hasError` not true) for the job's queue; reject the create with a
clear error when the queue is at its cap. Caps (initial, env-tunable
via `JOBS_QUEUE_CAP_<QUEUE>`): operations 20,000; media 5,000;
media-heavy 1,000; commerce 5,000; analytics 1,000; default 100
(deliberately tiny — F7-3 makes `default` a should-never-happen
queue). Scheduled jobs (handleSchedules creates) count too, so a
runaway scheduler is also bounded. Rejection must surface to the
queueing caller as an error, never a silent drop: domain queue
sites that dedupe on an existing active job are unaffected (they
don't create). Document the caps beside the worker profile docs.

Negative tests: unit/integration — (1) at cap, `payload.jobs.queue`
rejects and no row is created; (2) below cap, queue succeeds;
(3) completed/errored rows do not count toward the cap;
(4) the account-email path (domain outbox rows, not payload jobs)
is unaffected.

Migration needed: **N** (a supporting index on
`(queue, completedAt)` may already exist via the framework's queue
index; verify before adding one).

### F7-9 (P3) — Framework-level permanent-error differentiation for plain handlers

Files: task handlers that throw on permanent conditions without a
domain state machine — at minimum `editorial-publish`
(editorial/tasks.ts:32-60: missing contract / article mismatch),
`quality-scan` (quality/tasks.ts), `commerce-process-payment-event`
permanent inbox states (commerce/tasks.ts:183ff).

Change: Payload's runner retries **any** thrown error identically
until attempts are spent (BASELINE §2); differentiation today exists
only inside domain machines. For the named handlers, convert
permanent failures (record gone, contract mismatch, invalid input)
into a completed output carrying the failure (the media podcast
tasks' established pattern, media/tasks.ts:318/499/576) or a
domain terminal state, so retries are spent only on transient
errors. Bounded today (attempts 2–5), so this is waste/observability
hygiene, not a correctness fix: a permanently-failing job currently
occupies its concurrency key and retry window for the full backoff
ladder and lands in the same `hasError` state either way.

Negative test: unit — editorial-publish with a deleted
scheduled-publish contract completes in one attempt with a failure
output and creates no retry (`totalTried` stays 1, no `waitUntil`).

Migration needed: **N**.

### F7-10 (P3) — payload-jobs retention

Files: new scheduled sweep task on the operations queue beside
`operations-heartbeat` (operations/tasks.ts), or a clause in
`recoverStaleOperationsJobs`'s module — B's choice, one place only.

Change: `deleteJobOnComplete: false` (payload.config.ts:118) keeps
every completed/errored job row and its full `log` array forever;
nothing prunes them. Add a bounded daily sweep deleting
`payload-jobs` rows with `completedAt` older than 90 days and
`hasError` rows older than 180 days (env-tunable), in batches of
500, never touching pending/processing rows. Dead-letter _review_
(F7-6) operates well inside the errored retention window.

Negative test: unit — sweep deletes only rows past their window;
pending, processing and recent terminal rows survive.

Migration needed: **N**.

---

## Out of scope for Worker B (do not expand)

- AI job execution timeouts/budgets — HARD-04 (the AI surfaces in
  this tree run through the integrations agent seams, not the
  Payload task queue; verified no AI task slug is registered).
- Indexing runs through the execution outbox
  (`execution-outbox-handle` → `processIndexingExecutionEvent`),
  whose dead-letter machine is verified in BASELINE §8; no separate
  indexing queue exists to bound.
- Calendar scheduled publishing rides `scheduled-publish-jobs` +
  `editorial-publish` (verified lease/reclaim in BASELINE §4a);
  calendar _move_ conflict handling is HARD-06/calendar scope.
- Live-provider delivery proof — owner-gated, unchanged.
- Worker process supervision/restarts (compose/systemd) — HARD-10/11.
