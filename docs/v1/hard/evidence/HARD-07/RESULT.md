# V1-HARD-07 — Worker durability, resource and abuse controls — RESULT

## Verdict

HARD-07 is **complete on its scoped surface, with one named partial**.
The lane inventoried the PostgreSQL job infrastructure end to end
(Payload 3.90.2 jobs framework + the repo's worker, reconcilers and
domain task machines) against the plan's checklist. The framework's
retry bounds, drain serialization, reserved capacity, kill-switch
recheck at handoff (the HARD-03 interaction this lane owed), handler
replay-safety for money/email/media paths, worker shutdown and
heartbeat were all **verified sound with file:line evidence**
(`BASELINE.md`, control matrix HC-20…HC-40). Three **P1** gaps of
one root shape — a job whose worker dies mid-run (or which is routed
to a queue nobody drains) could be lost silently and permanently,
with its concurrency key poisoned — are **fixed** (F7-1…F7-3), as
are four P2s and two P3s. One P2 is **partially fixed**: F7-8's
admission caps are built and enforced on the collection-create seam,
but enforcement on the `payload.jobs.queue` path is blocked on a
verified framework interaction (below) and is filed forward, not
claimed. **No P0 findings exist on this surface; no P1 remains
open.**

- Base candidate: GitHub main `e951ec0` (Merge PR #237, HARD-05).
  Pre-flight spot-checks on the base: HARD-04's enforcement intact
  (agent-runtime keyless-`required` refusal; gateway rate-limit
  refusal); HARD-06 confirmed **not** in main (parked) — this lane
  neither needed nor used any HARD-06 content.
- Branch: `v1-hard-07-worker-durability`. One local commit; **not
  pushed** (pushes happen only on the owner's word; merges are the
  owner's).
- Method: analysis first (Worker A — `SCOPE.md` + `BASELINE.md` +
  `control-matrix.csv`, every inherited claim verified against code
  and the installed framework dist), then implementation (Worker B —
  F7-1…F7-10 per SCOPE's decided designs, a negative test per fix),
  then the coordinator's own gauntlet on the final tree (below).
  Coordinator corrections to the delivered work are recorded where
  they belong (F7-2 boundary fix, F7-10 migration, Gauntlet).

## Closure per item

### F7-1 (P1) — video-process: reset the stranded payload job — FIXED

`recoverStaleVideoJobs` re-queued at the asset level but never reset
the stranded `payload-jobs` row; with the task's constant global
concurrency key (`media.video-process:global`), one worker death
excluded **every** later video-process job from Payload's claim
query forever — all video processing halted permanently. The sweep
now first resets the stranded job (attempt consumed, exponential
`waitUntil`; `hasError`/`StaleClaimRecoveryExhausted` at the task's
declared budget of 4, with no replacement queued), then re-queues
via the existing force-key path. Proof:
`tests/unit/media-stale-video-recovery.test.ts` — three new tests
(reset-then-requeue; at-budget terminal with no replacement; a live
young claim untouched), 6/6 with the pre-existing three.

### F7-2 (P1) — media queue: one reconciler for every family — FIXED

Only `media-variant-generate` had stale-claim recovery;
`recoverStalePodcastRenderJobs` existed but had **no production
caller**, and 11 other media families wedged permanently on a
stranded claim (their queue sites dedupe on the stranded "active"
job). The reconciler body is now one shared helper parameterised by
`(taskSlug, maxAttempts, staleMs)`; `recoverStaleMediaQueueJobs`
covers all 11 families with per-family thresholds (≥30 min for
long-running import/render/transcribe/tts/finalize/conform, 15 min
floor otherwise), wired into the media drain's `beforeRun` inside
the advisory lock, and the podcast-render reconciler is wired in
beside it. Proof: `tests/unit/media-queue-stale-claim-recovery.test.ts`
(6/6) and `tests/integration/hard07-media-render-recovery.integration.test.ts`
— a stranded render job is recovered, drained, and produces exactly
one render record and one output set.

**Coordinator correction:** Worker B's wiring imported
`../modules/podcast-studio/render/render-service` directly from the
worker script — a new cross-domain internal edge that failed the
PERF-02 boundary ratchet (shrink-only; accepting a new edge requires
a PERF review, not this lane's call). The worker now imports through
a new root-level public-surface module,
`src/modules/podcast-studio/render-recovery.ts`, which re-exports
the reconciler. The boundary baseline is untouched (130 edges) and
the ratchet passes.

### F7-3 (P1) — transcription must not queue onto `default` — FIXED

The episode transcription route queued `podcast-transcribe` with no
queue argument, landing it on the framework's `default` queue, which
**no worker profile drains** — the route returned `queued: true` for
a job that would never execute. `queueTranscriptionTask` now
defaults to the `media` queue (explicit overrides, e.g. creator
captions' `media-heavy`, preserved). No `default` drain was added —
`default` stays a should-never-happen queue (and F7-8 caps it at
100). Proof: `tests/unit/hard07-queue-sites.test.ts` (4/4, including
a queue-site table naming only worker-drained queues).

### F7-4 (P2) — analytics stale-claim recovery — FIXED

New `recoverStaleAnalyticsJobs` (standard reconciler, attempts 2,
15 min) wired as the analytics drain's `beforeRun`. One stranded
claim previously poisoned the fixed keys `analytics.retention` /
`analytics.rollup` permanently. Proof:
`tests/unit/analytics-stale-jobs.test.ts` (4/4).

### F7-5 (P2) — commerce reset consumes budget and terminates — FIXED

The commerce payload-jobs reset wrote only `{ processing: false }` —
no attempt consumed, no backoff, no terminal state — so a
process-killing poison job looped forever and each reset queued a
duplicate replacement. The reset now mirrors the operations
reconciler (attempt + exponential `waitUntil`; `hasError` /
`StaleClaimRecoveryExhausted` at the per-slug budget — payment-event
5, reconcilers 3 — with replacements stopped); the inbox
`processingState` reset itself is unchanged. Proof: extended
`tests/unit/commerce-stale-jobs.test.ts` (5/5). One existing test's
assertion was updated: it pinned the old defective update shape
exactly; it now asserts the budget-consuming shape (its slug-filter
assertion is unchanged) — disclosed here and in the lane log.

### F7-6 (P2) — operator cancellation + dead-letter requeue — FIXED

The framework's cancel API and the repo's `runJobByIdOnce` had zero
production callers; a `hasError` job could be seen in diagnostics
but never acted on except via domain-specific retry routes or DB
edits. New owner-gated route
`POST /api/operations/jobs/[jobId]` (`{ action: 'cancel' | 'requeue' }`,
`isOperator` gate, both actions audit-log operator id + job id) over
`src/modules/operations/job-actions.ts`: cancel via
`payload.jobs.cancelByID` with the honest semantics stated in the
response (a queued job never runs; a running handler is not
interrupted mid-handler — the framework's cancelled flag wins at
its completion write); requeue clears `hasError`/`error`,
`totalTried`, `waitUntil` for `hasError` jobs only and refuses
unregistered task slugs (422). Proof:
`tests/integration/hard07-job-actions.integration.test.ts` (5/5:
queued cancel never executes; running cancel lands cancelled, not
completed; requeue runs exactly once on the next drain; unregistered
slug refused; non-operator 403 on both actions).

### F7-7 (P2) — operations drain reserves capacity per class — FIXED

The operations drain was one FIFO batch of 10/cycle for every class;
`queueNewsletterDeliveries` enqueues one job per recipient, so one
campaign delayed editorial-publish, webhook dispatch, the execution
outbox and backups behind it for hours. The drain is now two
`runQueueOnce` batches under the same `'operations'` lock
(`runOperationsQueueOnce`): non-email classes first (limit 10), then
`audience-email-delivery` (limit 10); email additionally keeps its
outbox sweep bypass. Proof:
`tests/integration/hard07-operations-fairness.integration.test.ts`
— 50 older email jobs + 1 younger publish job: one cycle executes
the publish job and attempts at most one batch of email jobs.

### F7-8 (P2) — admission bounds per queue — PARTIAL (framework-blocked)

Caps are built exactly as designed (`src/modules/operations/job-admission.ts`:
operations 20,000 / media 5,000 / media-heavy 1,000 / commerce
5,000 / analytics 1,000 / default 100; `JOBS_QUEUE_CAP_<QUEUE>`
env-tunable; pending = no `completedAt` and not `hasError`;
rejection is a thrown error, never a silent drop) and registered as
a `beforeChange` hook on the jobs collection via
`jobsCollectionOverrides`. The hook **does** enforce on direct
collection creates — proven against the real DB by
`tests/integration/hard07-job-admission.integration.test.ts` (100
probe rows → the 101st create is rejected and no row is created;
completing one frees a slot) and `tests/unit/hard07-job-admission.test.ts`
(6/6).

**The design's central premise was wrong, and this is recorded
plainly:** on Payload 3.90.2, `payload.jobs.queue` does **not** pass
through collection hooks unless `jobs.runHooks` is enabled — and
enabling `runHooks` in this tree breaks the runner (Worker B
verified experimentally: with `runHooks: true` and the admission
hook removed, claimed jobs never complete and the existing
`operations-jobs` integration suite fails 2/3). `runHooks`
therefore stays **off** (documented in `payload.config.ts`,
`job-admission.ts` and `docs/operations/jobs.md`), and per-queue
admission is **not yet enforced on the queue path**. Also recorded:
the framework indexes `queue` and `completedAt` individually but
has no composite `(queue, completedAt)` index; the count runs on
the existing indexes and no migration was created for one. This
item stays open as a P2 with a named blocker (below).

### F7-9 (P3) — permanent-error differentiation, plain handlers — FIXED (scoped)

`editorial-publish` (missing contract / article mismatch) and
`quality-scan` (deleted scan record) now complete with a failure
output instead of burning the framework retry ladder; transient
deferrals still throw. Proof:
`tests/unit/hard07-permanent-errors.test.ts` (5/5, including the
specified negative: a deleted contract resolves in one attempt,
`totalTried` stays 1, no `waitUntil`). **Scope note (Worker B,
accepted):** for commerce only the missing-inbox-row case was
converted — the inbox `failed` state is the handler's transient-error
landing state (its catch sets it, then rethrows), so converting it
would silently break transient retries; no other inbox state is
unambiguously permanent.

### F7-10 (P3) — payload-jobs retention — FIXED (with migration)

New scheduled task `operations-jobs-retention` (daily, operations
queue) running `pruneExpiredPayloadJobs`: deletes completed rows
older than 90 days and errored rows older than 180 days
(env-tunable), in batches of 500, never touching pending/processing
rows. Registration-expectation updates shipped in the same change
(`tests/fixtures/perf02-registration-golden.json`,
`tests/unit/module-registry.test.ts`,
`tests/unit/payload-domains.test.ts`). Proof:
`tests/unit/hard07-jobs-retention.test.ts` (3/3).

**Coordinator correction — a migration WAS required:** SCOPE marked
F7-10 "Migration: N", but a new task slug is a new value of the
Postgres enum `enum_payload_jobs_task_slug`, and the RC4-15 jobs
fault suite caught the omission on the coordinator's gauntlet
(SQLSTATE 22P02 on leg (c) against a base-schema database). The
lane ships `src/migrations/20261209_120000_hard07_jobs_retention_task.ts`
(hand-written on the RC4-13 `operations-backup` template — the same
enum situation — after `payload migrate:create` hung past ten
minutes and was killed with no output; both jobs enums gain the
value, `down` intentionally leaves them) registered in
`src/migrations/index.ts` (193 migrations total), and
`src/payload-types.ts` regenerated (diff exactly +15 lines: the new
task's slug entries + `TaskOperationsJobsRetention`, zero drift).
With the migration applied, the RC4-15 suite passes 7/7.

## Verified sound (no change; evidence in BASELINE.md)

Framework retry/backoff/max-attempts for every task (HC-20); drain
serialization and duplicate-worker safety (HC-21, RC4-15 legs
(a)/(a2)/(f) re-run green in this lane's gauntlet); stale-claim
recovery for operations, media variants and creator captions/exports
(HC-22); dead-letter terminal state and diagnostics visibility
(HC-28); reserved operational capacity (HC-32); **kill-switch /
pause / suppression recheck at handoff** — the adapter is re-selected
inside the handler per attempt and pause/suppression are re-read
immediately before dispatch, so a halt set after enqueue blocks
retries (HC-33, the HARD-03 acceptance cross-reference); retry
differentiation at the domain machines — email permanent/unknown/
retryable with reconcile-before-resend, social kind-gated under
`MAX_PROVIDER_ATTEMPTS`, webhooks dead-letter at the failure limit,
execution-outbox dead-letter (HC-34); handler replay-safety for
payment/email/media/render/refund paths (HC-36,
verified-with-limitations as recorded); SIGTERM graceful shutdown
with a 25 s deadline (HC-37); heartbeat + docker healthcheck
(HC-38); provider timeouts and partial-output cleanup (HC-39).

## Findings register

| ID    | Sev | Owner   | Finding                                                                                                                                                                                              |
| ----- | --- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F7-1  | P1  | HARD-07 | video-process stranded claim poisoned the global concurrency key — one worker death halted all video processing permanently — **FIXED**.                                                             |
| F7-2  | P1  | HARD-07 | 11 media-queue families had no stale-claim recovery; the podcast-render reconciler had no production caller — **FIXED**.                                                                             |
| F7-3  | P1  | HARD-07 | Episode transcription queued onto the undrained `default` queue and reported `queued: true` — **FIXED**.                                                                                             |
| F7-4  | P2  | HARD-07 | Analytics queue had no stale-claim recovery; fixed concurrency keys poisoned by one stranded claim — **FIXED**.                                                                                      |
| F7-5  | P2  | HARD-07 | Commerce claim reset consumed no attempt and queued duplicate replacements — poison jobs looped forever — **FIXED**.                                                                                 |
| F7-6  | P2  | HARD-07 | No operator cancellation or dead-letter requeue for payload-jobs — **FIXED**.                                                                                                                        |
| F7-7  | P2  | HARD-07 | Operations FIFO let a campaign email flood starve every other operations class — **FIXED**.                                                                                                          |
| F7-8  | P2  | HARD-07 | No admission bound at any queue site — **PARTIAL**: caps built and enforced on collection creates; the `payload.jobs.queue` path is blocked on the `runHooks` framework interaction (filed forward). |
| F7-9  | P3  | HARD-07 | Plain framework handlers burned the full retry ladder on permanent errors — **FIXED (scoped; commerce missing-inbox case only)**.                                                                    |
| F7-10 | P3  | HARD-07 | payload-jobs rows/logs never pruned — **FIXED** (retention sweep + enum migration).                                                                                                                  |

Filed forward (not this lane): the `runHooks` framework interaction
— on Payload 3.90.2 in this tree, enabling `jobs.runHooks` leaves
claimed jobs stuck `processing=true` (completion updates inside the
runner never land); it needs its own investigation (framework issue
or tree interaction) before the F7-8 admission hook can guard
`payload.jobs.queue`. Replay-safety tracing for quality-scan,
content-release-execute and network-delivery handlers (HC-36's
recorded limitation) remains available for a later lane. No owner
decision-register item was touched; no intersection was found.

## What changed

Source (modified): `src/modules/media/video-workflow.ts` (F7-1);
`src/modules/media/tasks.ts`, `src/scripts/run-jobs-worker.ts`
(F7-2, F7-4, F7-7 wiring); `src/modules/podcast-studio/intelligence/service.ts`
(F7-3); `src/modules/analytics/tasks.ts` (F7-4);
`src/modules/commerce/tasks.ts` (F7-5, F7-9);
`src/modules/operations/job-runner.ts` (F7-7),
`src/modules/operations/tasks.ts` (F7-10);
`src/modules/editorial/tasks.ts`, `src/modules/quality/tasks.ts`
(F7-9); `src/payload.config.ts` (F7-8 hook registration);
`src/payload-types.ts` (regenerated, +15 lines, F7-10);
`src/migrations/index.ts` (registration).
Source (new): `src/modules/operations/job-actions.ts`,
`src/modules/operations/job-admission.ts`,
`src/app/(frontend)/api/operations/jobs/[jobId]/route.ts` (F7-6,
F7-8), `src/modules/podcast-studio/render-recovery.ts` (F7-2
public-surface re-export),
`src/migrations/20261209_120000_hard07_jobs_retention_task.ts`
(F7-10).

Tests (new): `tests/unit/media-queue-stale-claim-recovery.test.ts`,
`tests/unit/hard07-queue-sites.test.ts`,
`tests/unit/analytics-stale-jobs.test.ts`,
`tests/unit/hard07-job-admission.test.ts`,
`tests/unit/hard07-permanent-errors.test.ts`,
`tests/unit/hard07-jobs-retention.test.ts`,
`tests/integration/hard07-media-render-recovery.integration.test.ts`,
`tests/integration/hard07-job-actions.integration.test.ts`,
`tests/integration/hard07-operations-fairness.integration.test.ts`,
`tests/integration/hard07-job-admission.integration.test.ts`.
Tests (extended/updated): `tests/unit/media-stale-video-recovery.test.ts`,
`tests/unit/commerce-stale-jobs.test.ts` (F7-5, one assertion
updated as disclosed), `tests/fixtures/perf02-registration-golden.json`,
`tests/unit/module-registry.test.ts`,
`tests/unit/payload-domains.test.ts` (F7-10 registration counts).

Docs/evidence: `docs/operations/jobs.md` (caps documented),
`docs/rc4/privileged-call-baseline.json` (surgical update, below),
and this evidence directory (`SCOPE.md`, `BASELINE.md`,
`control-matrix.csv`, `RESULT.md`).

Privileged-call baseline: updated **in place** (a full
`--write-baseline` was rejected for the known content-free em-dash
serialization rewrite, per the HARD-06 precedent): 589 → 592
entries — new files `job-actions.ts` (overrideAccess 2, F7-6),
`job-admission.ts` (overrideAccess 1, F7-8), `quality/tasks.ts`
(overrideAccess 1, F7-9); count bumps with justifications appended:
analytics/tasks 7→9 (F7-4), media/video-workflow 12→14 (F7-1),
operations/tasks overrideAccess 8→10 and processEnv 1→2 (F7-10).
The boundary baseline was **not** changed (130 edges; the F7-2 edge
was avoided via the public surface, above).

## Gauntlet (coordinator-run on the final tree, solo, serial)

Environment notes: (1) the canonical typecheck OOM-aborted twice at
the default ~2 GB V8 heap (zero TS errors emitted; the compiler died
in GC on this ~6 GB VM) and passed with
`NODE_OPTIONS=--max-old-space-size=4096` — an environment
accommodation only; CI arbitrates the canonical run. (2) A VM
replacement (~02:58 CT) wiped PostgreSQL mid-gauntlet; the
coordinator rebuilt it (PG 16 install after killing a mirror-stalled
provisioning `apt-get update`; role and both acceptance databases
recreated from `18b-mig.env`) and re-ran every database leg on the
final tree afterward. The pre-replacement migration/seed/upgrade
passes were on the same code except the F7-10 migration, and all
were re-confirmed post-rebuild as listed below. (3) PERF-07 was
guard-stopped at setup and parked all night — no heavy-run
contention arose; the serialization rule was still observed.

- **Fresh migrations: PASS** — the fresh-migration acceptance
  applies all **193** migrations including
  `20261209_120000_hard07_jobs_retention_task`; **seed: PASS**
  (`db:seed` with fixture seed allowed, on the rebuilt cluster).
- **Upgrade rehearsal: PASS** — `test:migrations:upgrade`: rc3 and
  rc4-01 frozen states upgrade to current with zero data loss
  (post-rebuild run, `rc118b_upgrade_acceptance`).
- **format:check: PASS** — repo-wide `prettier --check .` clean
  (Worker A's evidence docs needed one `--write` pass).
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0 (final tree).
- **typecheck: PASS** — `node scripts/typecheck.mjs` exit 0 with
  the heap accommodation noted above (final tree; the script's
  `next-env.d.ts` churn was reverted, as in prior lanes).
- **unit: PASS** — full suite on the final tree: **448 files /
  3,716 tests, all passing** (coordinator re-run). The first full
  run (pre-coordinator-fixes) failed exactly three ratchet tests on
  the lane's own changes — the privileged-call and boundary
  ratchets — resolved as recorded above and re-verified
  (ratchet unit files 8/8; scanner/boundary/import-cycle CLIs PASS).
- **integration (targeted): PASS** — six files, **18/18** on the
  final tree against the rebuilt acceptance DB:
  `hard07-media-render-recovery` (F7-2),
  `hard07-job-actions` (F7-6), `hard07-operations-fairness` (F7-7),
  `hard07-job-admission` (F7-8), `operations-jobs` (regression
  surface for the runHooks experiment), and
  `rc415-jobs-webhooks-faults` — the RC4-15 fault-injection suite,
  7/7 including leg (c), the stranded-claim reclaim whose first run
  caught the F7-10 enum defect.
- **Privileged-call scanner: PASS** (592 entries, above);
  **boundaries: PASS** (130 edges, baseline unchanged);
  **import cycles: PASS** (no new cycles).
- **Production build: NOT RUN** — the single solo attempt was
  OOM-killed at "Creating an optimized production build …" (kernel
  OOM on this ~6 GB VM; the standing local phenomenon every recent
  lane records). Per lane discipline it is not retried locally; CI
  arbitrates.
- **Browser gate / smoke: NOT RUN** — they depend on the production
  build; CI arbitrates. The full integration suite is likewise CI's
  `verify:release` scope; the lane ran its targeted files.

## NOT RUN / limits

- Production build, browser gate, smoke: **NOT RUN locally** (build
  OOM, above) — CI is the arbiter, as for every sibling lane on this
  VM.
- Live-provider legs were not exercised — owner-gated, unchanged;
  all proof is on fixtures/sinks and the local database.
- F7-8's queue-path enforcement is **not** claimed (see the partial
  above): until the `runHooks` interaction is resolved, per-queue
  pending caps bind only direct collection creates, not
  `payload.jobs.queue` calls.
- HC-36 replay-safety remains verified-with-limitations (three
  handler families not exhaustively traced — BASELINE §9).
