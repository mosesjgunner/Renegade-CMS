# CARP-02 — Guarded Atomic Enqueue — Result

**Pass:** CARP-02 (Agent A). Owner ruling implemented: a guarded atomic
enqueue wrapper on Payload 3.90.2 — NOT a framework upgrade — closing
the queue-cap bypass CARP-00 confirmed (105/105 jobs queued past a cap
of 100 on the real enqueue path).

**Base:** `8d2d9bcd92ff9421484723b468bf7dc6c9d67b8a` (main after PR
#445 CARP-01 and PR #446). Branch `carp-02-wrapper`, local commit only.

**Environment note:** the build VM was replaced mid-lane (~03:02 UTC
2026-12-30); PostgreSQL 16 was reinstalled and the acceptance
databases recreated before verification. All receipts below are from
the rebuilt environment against this tree.

## Verdicts per spec item (A02)

1. **Atomic admission wrapper — DONE.** `queueJobGuarded` in
   `src/modules/operations/job-admission.ts` is now the only production
   enqueue path. Inside one transaction it takes a per-queue advisory
   lock (`pg_advisory_xact_lock(hashtextextended('renegade.jobs-admission:<queue>', 0))`),
   counts pending rows, optionally dedupes on the caller's idempotency
   key, and enqueues through the transaction-bound payload. The
   pending job row itself is the reservation — no schema change, and a
   crashed admission rolls back leaving neither row nor reservation.
   The lock is transaction-scoped (held for count + insert only,
   milliseconds) and namespaced apart from the drain lock
   (`renegade.jobs-run:<queue>`). Callsites with an ambient transaction
   join it (the wrapper never begins/commits/rolls back a caller's
   transaction); all others get a wrapper-owned transaction. A missing
   Drizzle session fails closed as `queue_unavailable` instead of
   silently running unguarded (the adapter has a non-transactional
   fallback path; the wrapper asserts the session exists).
2. **Caps inside the reservation — DONE for count-based caps.**
   Queue cap (existing `JOBS_QUEUE_CAPS`), per-site share, and the
   critical reserve are all evaluated inside the lock against the same
   count the enqueue is checked with — no TOCTOU window remains on the
   `jobs.queue` path. Outstanding-cost / temp-byte caps are a named
   PARTIAL (decision e.2 below).
3. **Critical publishing never starved — DONE.** Six critical task
   slugs (`editorial-publish`, `social-publish`,
   `content-release-execute`, `operations-backup`,
   `execution-outbox-dispatch`, `execution-outbox-handle`) admit
   against the full queue cap; standard work admits only up to
   cap − reserve (`JOBS_QUEUE_CRITICAL_RESERVE`, operations default
   1000, env-overridable per queue). Proven by integration scenario 13.
4. **Idempotency — DONE (pending-state, in-lock).** When the enqueue
   args carry `input.idempotencyKey`, the wrapper searches pending
   rows for the same task/workflow + key inside the lock and returns
   the existing row instead of inserting a duplicate. Concurrent
   duplicates collapse to one row and one answer (scenario 3).
5. **Fenced leases / stale-reservation reconciliation — DONE via the
   existing machinery, now slot-honest.** Claimed rows hold their slot
   (they are part of the pending count) until the existing fenced
   reconciler (`recoverStaleOperationsJobs`, attempt-fenced by
   `executionToken`) terminal-errors them; live claims are untouched
   (scenarios 4+5). Retry mutates the same row, operator requeue and
   cancel are not enqueues and are never blocked by admission
   (scenarios 6, 8); force with a fresh key is a new enqueue and is
   refused at cap (scenario 7).
6. **Schedule path — GUARDED, bounded residual (decision e.3).** The
   framework's `handleSchedules` enqueues internally; no callsite can
   route it through the wrapper. `jobsQueueScheduleGuard` is attached
   to all 31 schedule configs (16 files): it runs the framework
   default first, then refuses to schedule at cap. The count is a
   pre-count, explicitly not atomic; the residual is bounded by the
   framework default itself (at most ~1 extra row per scheduled task
   per drain cycle).
7. **Diagnostics — DONE.** Every refusal emits the operational event
   `operations.jobs.admission` (outcome `failed`, errorCode
   `queue_at_cap` | `queue_unavailable`, detail: queue, task, cap,
   pending) and throws `JobsQueueAdmissionError` with a stable code.
   Three operator routes surface it as HTTP 503 with the message:
   social drafts publish, operations backup-run, audience retry.
   Existing depth assessment (`assessQueueDepths`) and the operations
   heartbeat/alerts are unchanged and now reflect guarded counts
   (scenario 10).

## Decisions on the brief's nine open questions

- **e.1 Per-site caps:** opt-in sub-count inside the lock. A callsite
  passes `options.siteId` (or the job input carries `siteId`); the
  wrapper counts that site's pending rows inside the same locked
  transaction. Default site cap = ⌊queue cap / 4⌋, env
  `JOBS_QUEUE_SITE_CAP_<QUEUE>`. There is no site column on
  payload-jobs, so the count matches on the job input — callsites that
  do not supply a site id are not site-capped (documented, not faked).
- **e.2 Outstanding-cost / temp-byte caps: DEFERRED as a named
  partial.** Job rows carry no cost or temp-byte fields; CARP-01
  budget hints live only in the policy layer. Inventing accounting
  fields was out of this pass's no-schema-change shape. Consequence:
  spec scenario 11 (exhausted disk) is **PARTIAL** — admission cannot
  see disk pressure today; the honest mitigation in place is that
  enqueue failures surface as typed `queue_unavailable` refusals
  instead of silent drops. Revisit when CARP-03 gives media jobs real
  byte budgets.
- **e.3 Schedule path:** guard + documented bounded residual (above).
  Rewriting the framework scheduler was rejected: it would fork
  Payload internals for a ≤1-row-per-task-per-cycle bound.
- **e.4 Dedupe scope:** pending-only, inside the wrapper. One callsite
  (`variants.ts`) keeps its any-state pre-check outside the wrapper;
  its semantics are unchanged.
- **e.5 Heavy-worker readiness at admission:** deferred. The v1
  contract is the typed at-cap refusal plus the existing depth
  assessor and alerts; admission does not probe worker health.
- **e.6 Lock contention:** the perf14 soak re-run is **NOT RUN** in
  this lane (the soak harness needs a dedicated scratch database
  provisioned for it; the lane's database was rebuilt mid-flight after
  the VM replacement and time went to the race suite). The advisory
  lock is held only for count + insert; contention is bounded by
  enqueue rate, and scenario 1/1b show correct behavior under 12-way
  and cross-process contention. Recorded as an open measurement, not a
  claim.
- **e.7 app-build queue:** wrapped, and given an explicit cap entry
  (`'app-build': 100` in `JOBS_QUEUE_CAPS`) instead of silently
  inheriting the default.
- **e.8 Quality hook callsite:** joins via `args.req` — the afterChange
  hook's req carries the create transaction, so the wrapper joins it
  and the enqueue is atomic with the content change.
- **e.9 Route surfacing:** the three routes listed in item 7 return
  503 with the refusal message; all other callsites let the typed
  error propagate to their existing error handling.

One further production note: if an operator sets a queue cap below
its critical reserve, the standard-class cap floors at 0 — standard
work is refused while critical work flows. That is the reserve working
as designed, and it is visible in the refusal detail (cap, pending).

## Fallbacks (deliberate, documented in the module header)

- `JOBS_ADMISSION_GUARD=off` (or per-queue `..._<QUEUE>`) delegates to
  the raw queue — the operator escape hatch.
- Payloads without a transaction manager (in-memory contract doubles,
  narrow store facades such as MediaPublishingStore) take the raw
  queue path, following the execution-lock module's precedent.
- The pre-existing beforeChange hook on payload-jobs remains as the
  direct-create seam (REST/admin creates); `payload.config.ts`
  comments now say plainly which seam guards which path. `runHooks`
  stays OFF.

## Migration

All 53 production `jobs.queue` callsites migrated to `queueJobGuarded`
(grouping per the groundwork brief). Scripts (group S) deliberately
remain raw — operator vehicles, documented in the boundary test. The
boundary is enforced by `tests/unit/carp02-boundary.test.ts`: no raw
`.jobs.queue(` in any migrated production file, every migrated file
references `queueJobGuarded(`, scripts remain the documented
exception, every schedule config carries the guard.

## Verification receipts

Environment: `18b-mig.env` + `ALLOW_FIXTURE_SEED=true`,
`UPGRADE_MIGRATION_DATABASE_URL` = DATABASE_URL with path
`/renegade_upgrade_acceptance`, PostgreSQL 16.16, suites run strictly
one at a time.

- Fresh migrations (`npm run test:migrations:fresh`): **PASS**.
- Seed (`npm run db:seed`): **PASS** (exit 0).
- Upgrade migrations (`npm run test:migrations:upgrade`): **PASS** —
  "zero data loss" (rc4-01 → current).
- CARP-02 race suite (`tests/integration/carp02-job-admission.integration.test.ts`,
  real Postgres, real enqueue path): **13/13 PASS** — parallel race at
  cap 5 admits exactly 5 with 7 typed refusals; cross-process race
  (child Payload process) admits exactly the remaining 2 of 6; two
  tenants; concurrent duplicate idempotency; killed-worker corpse +
  fenced reconciliation; retry/requeue/cancel/force; schedule guard;
  suspended worker; no leaked lock; critical reserve; raw-queue
  bypass truth (scenario 14 documents that the boundary is the
  wrapper, not a framework patch). Scenario 11 (exhausted disk) is
  absent by decision e.2 — PARTIAL, not faked. The suite is hermetic:
  operations-queue scenarios clear pre-existing pending rows first
  (a mid-lane run against a polluted database failed 3 scenarios
  before this fix and passes after; recorded here so the failure is
  not hidden).
- Regression integration (same runner): hard07-job-admission,
  operations-jobs, hard07-operations-fairness, hard07-job-actions
  **10/10 PASS**; rc415-jobs-webhooks-faults **7/7 PASS**; re-run
  after the CARP-02 suite in the same database: **17/17 PASS**.
- Unit: CARP-02 files — `carp02-job-admission` 15/15,
  `carp02-boundary` 4/4, `hard07-job-admission` 6/6.
- Full unit suite (`npm run test`): **PASS — 664 files / 6,093 tests,
  exit 0.** First run failed 2 tests in
  `rc414-privileged-calls.test.ts`: the RC4-14 ratchet flagged the
  wrapper's new `payload.db` transaction calls (5) and the raised
  `overrideAccess` count (1 → 5) in job-admission.ts. Accepted
  deliberately and minimally in `docs/rc4/privileged-call-baseline.json`
  (hand-edited entries with CARP-02 justifications, plus the
  payload.config.ts processEnv ratchet-down 4 → 3 caused by this
  pass's comment rewrite) rather than via a full baseline
  regeneration, which would have rewritten unrelated entries;
  `check:privileged-calls` is clean and the re-run suite is fully
  green.
- Format (`npx prettier --check .`): **PASS** (whole tree).
- Lint (`npm run lint`): **PASS** (exit 0). Note: with the generated
  SDK `dist/` present from a prior build, lint reports 2 errors in
  that gitignored generated `.d.ts`; on a clean tree (CI order: lint
  before the unit suite builds the SDK) it is clean.
- Typecheck (`npm run typecheck`): **PASS** (exit 0).
- Release checks / production build: **NOT RUN locally** — the
  production build is CI's job on this VM class (OOMs locally, per
  standing lane practice).

## Cross-lane handoff (for B)

Error contract: `JobsQueueAdmissionError` with `code` =
`queue_at_cap` | `queue_unavailable`, plus `queue`, and for at-cap
`cap` / `pending`. Operator routes surface it as HTTP 503 with the
message. Client work (05B+) should treat a 503 / `queue_at_cap` as
**defer with alternatives** (CARP-01 decision vocabulary), never as a
hard failure, and `queue_unavailable` as retry-later. No client
receipt may treat an admission refusal as a completed enqueue.

## Files

63 paths: the wrapper and its header docs
(`src/modules/operations/job-admission.ts`), 53 migrated callsites,
31 schedule configs across 16 files, 3 route surfaces, config/doc
comment fixes (`src/payload.config.ts`,
`tests/unit/hard07-job-admission.test.ts`,
`src/scripts/perf14-queue-soak.ts` header), the RC4-14 baseline
acceptance (`docs/rc4/privileged-call-baseline.json`), and 4 new
test/helper files (`tests/unit/carp02-job-admission.test.ts`,
`tests/unit/carp02-boundary.test.ts`,
`tests/integration/carp02-job-admission.integration.test.ts`,
`tests/helpers/carp02-admission-process.ts`) plus this record.
No schema change; no migration added.

## CI repair addendum (2026-12-30) — PR #447's first CI run on main

CI run 52800121286 on main `36be021f` (the #447 merge) FAILED at the
integration stage with exactly two failing tests. Both were
reproduced locally on clean `36be021f`, both PASS on the parent
`8d2d9bcd`, and both trace to the wrapper's new pending-only
idempotency dedupe in `queueJobGuarded` — two distinct mechanisms:

1. **rc318 video recovery** (`rc318-video-live.integration.test.ts`):
   the dedupe returned the stranded original job as the answer.
   `recoverStaleVideoJobs` resets a killed worker's job (claim
   released, one attempt consumed, backoff `waitUntil` set — still
   pending), then re-enqueues via `queueVideoProcessing` with the
   same idempotency key. The dedupe matched the reset original, so
   no replacement row was ever created ("Video recovery did not
   queue a replacement"). The pre-CARP-02 raw enqueue always created
   the replacement; work-level dedupe lives in the task handler by
   design.
2. **med-03 variant regeneration** (`med-03-variants.integration.
test.ts`): the dedupe query itself threw. The variants
   idempotency key embeds a comma-joined recipe-fingerprint list,
   and Payload's drizzle adapter rejects values outside
   `/^[\w @.\-+:]*$/` as JSON query values (APIError: "… is not
   allowed as a JSON query value"). Unhandled, it escaped the
   regeneration route as HTTP 500 where 202 was expected. The
   domain's own any-state pre-check uses the same query but swallows
   the error (`.catch(() => ({ docs: [] }))`), which is why the
   pre-wrapper flow never surfaced it.

**Fix** (`src/modules/operations/job-admission.ts`, repair branch
`carp-02-ci-fix`): the dedupe now (a) matches only a row exactly as
a fresh enqueue left it — `processing != true` and
`totalTried = 0` added to the match, so any runner/reconciler
contact makes a row ineligible and redelivery creates the new row
the domain contracts require (concurrent duplicate submissions of
a fresh row still collapse: scenario 3 unchanged); and (b) runs
only when the key is a valid JSON query value per the adapter's
allowlist (`isJsonQuerySafeValue`) — an unqueryable key skips the
dedupe instead of throwing. The per-site count got the same guard
for its `input.siteId` JSON-path query. Regression coverage:
integration scenarios 3b (reconciler-touched redelivery is a new
row) and 3c (comma-bearing key enqueues normally) in
`carp02-job-admission.integration.test.ts`, plus three unit tests.

**Repair verification** (local, this branch): the two failing
files PASS; the admission suite is 15/15 (13 original + 3b + 3c);
Batch A jobs/operations integration (hard07 admission + actions,
operations-jobs, rc415, hard07 fairness + media-render recovery,
hard14 queue alerts) green except rc415 (c) — see below; Batch B
media/enqueue-caller integration 8 passed / 1 skipped / 1
environmental failure (video-project-store's ffprobe fixture
assertion `144/5` vs `30/1`, unrelated to enqueueing); full unit
suite green (664 files — the 12 files that failed in a sparse
checkout were all ENOENT artifacts of missing on-disk paths and
pass with the paths present); fresh migrations, fixture seed and
upgrade migrations PASS; format PASS; typecheck PASS; regression
ratchets PASS; lint clean except the 2 known generated-SDK-dist
errors documented above (clean-tree CI order is unaffected).

**Not the fix's doing:** rc415 scenario (c) ("operations job
stranded by a mid-job kill") failed twice locally with "Worker
never entered the claimed handler" — the corpse there is queued
with the RAW `payload.jobs.queue` and claimed by a child process
via `runQueueOnce`; the wrapper is not in that path, the child's
stderr was empty (no error, just a slow boot), and the same test
passed on the pre-CARP-02 parent at 27.9s against its 30s marker
window on this 1.5-CPU box shared with a second lane. Recorded as
a load-sensitive child-boot race for CI (dedicated runner) to
arbitrate; not chased with code.
