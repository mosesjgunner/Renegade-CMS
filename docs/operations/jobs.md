# Background jobs

Payload Jobs stores Renegade's M02 queue in PostgreSQL. The web process never starts an in-process autorunner. A dedicated process runs the same application image and configuration:

```powershell
npm run jobs:worker
```

The worker checks the `operations` queue every ten seconds, handles recurring schedules and processes retained jobs FIFO. Run one cycle for diagnostics with:

```powershell
npm run payload -- jobs:run --queue operations --handle-schedules
```

The harmless `operations-heartbeat` task is scheduled every five minutes. `operations-forced-failure` exists only as a proof fixture: it records three attempts with 100 ms exponential backoff and ends in a visible failed state. Do not queue it in routine production operation.

The Payload admin shows **System → Payload Jobs** to authenticated staff. Successful jobs are retained for operational evidence. Queue, run and cancellation HTTP operations require authentication; product actions must enforce owner/capability policy before calling Local API, which overrides access by default.

Concurrency keys are the M02 idempotency boundary. Later external tasks must also store provider-specific idempotency and reconciliation data. Queued jobs may be cancelled. A running task is cancelled only at documented safe checkpoints; terminating a worker relies on persisted state and task idempotency during recovery.

## Queue admission caps (HARD-07 F7-8)

A `beforeChange` hook on the jobs collection counts the queue's pending rows (no `completedAt`, not `hasError`) and rejects the create with a clear error once the queue is at its cap. The rejection surfaces to the creating caller; it is never a silent drop.

**Framework limitation (verified on Payload 3.90.2):** `payload.jobs.queue` creates rows through the framework's direct DB path and does not run collection hooks unless `jobs.runHooks` is enabled — and enabling `runHooks` currently breaks the job runner in this tree (claimed jobs never complete), so it stays off. Until that framework interaction is resolved, the hook fires on direct `payload.create` creates of `payload-jobs` only; the caps below are the designed values, ready to take effect on the queue path the moment the seam is unblocked. Initial caps, each tunable via `JOBS_QUEUE_CAP_<QUEUE>` (upper-cased, dashes as underscores):

| Queue       | Cap    |
| ----------- | ------ |
| operations  | 20,000 |
| media       | 5,000  |
| media-heavy | 1,000  |
| commerce    | 5,000  |
| analytics   | 1,000  |
| default     | 100    |

The `default` cap is deliberately tiny: no worker profile drains that queue, so anything landing there is a bug and should fail loudly. Completed and errored rows do not count toward a cap; they are retained evidence, pruned by age under the F7-10 retention sweep.
