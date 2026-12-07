import type { Payload, Where } from 'payload'

import { withExecutionLock } from './execution-lock'

/**
 * RC4-16 (area #83): raw `payload.jobs.run` / `payload.jobs.runByID` are
 * NOT concurrency-safe. Payload 3.90.2 claims jobs with a SELECT followed
 * by per-row updates (no FOR UPDATE / SKIP LOCKED), and its claim,
 * release and completion writers lock rows in inconsistent orders, so
 * two concurrent runners on one queue can deadlock in Postgres (40P01)
 * — proven by RC4-15's fault-injection legs. `runByID` is worse: it
 * bypasses every claim check and will re-execute claimed, completed and
 * terminal jobs.
 *
 * The two functions below are the only sanctioned production-shaped
 * entry points for draining queues and running single jobs:
 *
 * - `runQueueOnce` serializes every drain of a queue — across worker
 *   processes and profiles — behind the existing advisory-lock
 *   primitive (`withExecutionLock`, pg_advisory_lock on a dedicated
 *   pooled client), keyed per queue. Inside the lock it runs the
 *   caller's `beforeRun` hook (e.g. a stale-claim reconciler) first,
 *   then schedule handling, then the queue run itself.
 * - `runJobByIdOnce` refuses, without calling `runByID`, any job that
 *   is missing, already claimed, already completed, terminally errored
 *   or not yet due, and otherwise runs it under the same per-queue lock.
 *
 * The guard is conventional, not enforced: the raw Payload jobs API
 * remains available upstream (tests and operator tooling may still use
 * it deliberately). Production queue drains and single-job runs go
 * through this module.
 */

export type RunQueueOnceOptions = {
  queue: string
  limit?: number
  sequential?: boolean
  where?: Where
  /** Runs inside the lock, before schedules and the drain itself. */
  beforeRun?: () => Promise<unknown>
  /**
   * Schedule handling is part of a queue drain by default. Pass
   * `schedules: false` for queues whose current drain never handled
   * schedules (e.g. the media-heavy worker profile) to preserve that
   * behavior exactly.
   */
  schedules?: boolean
}

export const jobsRunLockKey = (queue: string): string => `renegade.jobs-run:${queue}`

export async function runQueueOnce(payload: Payload, options: RunQueueOnceOptions) {
  const { queue, limit, sequential, where, beforeRun, schedules } = options
  return withExecutionLock(payload, jobsRunLockKey(queue), async () => {
    await beforeRun?.()
    if (schedules !== false) await payload.jobs.handleSchedules({ queue })
    return payload.jobs.run({ queue, limit, sequential, where })
  })
}

export type RunJobByIdRefusal =
  | 'not-found'
  | 'already-claimed'
  | 'already-completed'
  | 'terminal-error'
  | 'not-due'

export type RunJobByIdOnceResult =
  | { ran: true; result: Awaited<ReturnType<Payload['jobs']['runByID']>> }
  | { ran: false; reason: RunJobByIdRefusal }

/**
 * Guarded single-job run. The refusal checks never call `runByID` and
 * never throw: a missing row (Payload's findByID throws NotFound) and
 * every claim-state refusal resolve to `{ ran: false, reason }`.
 */
export async function runJobByIdOnce(
  payload: Payload,
  id: string | number,
): Promise<RunJobByIdOnceResult> {
  let job: Record<string, unknown> | null
  try {
    job = (await payload.findByID({
      collection: 'payload-jobs',
      id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Record<string, unknown> | null
  } catch {
    return { ran: false, reason: 'not-found' }
  }
  if (!job) return { ran: false, reason: 'not-found' }
  if (job.processing === true) return { ran: false, reason: 'already-claimed' }
  if (job.completedAt) return { ran: false, reason: 'already-completed' }
  if (job.hasError === true) return { ran: false, reason: 'terminal-error' }
  if (job.waitUntil && new Date(String(job.waitUntil)).getTime() > Date.now())
    return { ran: false, reason: 'not-due' }

  const queue = typeof job.queue === 'string' && job.queue ? job.queue : 'default'
  const result = await withExecutionLock(payload, jobsRunLockKey(queue), () =>
    payload.jobs.runByID({ id, silent: true }),
  )
  return { ran: true, result }
}
