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

export const AUDIENCE_EMAIL_DELIVERY_TASK = 'audience-email-delivery'

/**
 * HARD-07 F7-7: reserve operations-queue drain capacity per task
 * class. The operations drain was one FIFO batch of 10 per cycle for
 * every class, and `queueNewsletterDeliveries` enqueues one payload
 * job per recipient — a single large campaign could sit ahead of
 * editorial-publish, webhook-dispatch, execution-outbox and backup
 * jobs for hours. The drain is now two `runQueueOnce` calls under the
 * same per-queue lock key, in order: (1) every registered operations
 * task EXCEPT audience email delivery, limit 10; (2) audience email
 * delivery alone, limit 10. Non-email work gets a full batch every
 * cycle regardless of campaign backlog; email keeps its own batch
 * (plus the outbox sweep bypass in the worker). Lives here rather
 * than inline in the worker script so the composition is testable —
 * the worker is a self-executing script and cannot be imported.
 */
export async function runOperationsQueueOnce(
  payload: Payload,
  options: { where?: Where; beforeRun?: () => Promise<unknown> },
) {
  const withBase = (condition: Where): Where =>
    options.where ? { and: [options.where, condition] } : condition
  await runQueueOnce(payload, {
    queue: 'operations',
    limit: 10,
    sequential: true,
    where: withBase({ taskSlug: { not_equals: AUDIENCE_EMAIL_DELIVERY_TASK } }),
    beforeRun: options.beforeRun,
  })
  return runQueueOnce(payload, {
    queue: 'operations',
    limit: 10,
    sequential: true,
    where: withBase({ taskSlug: { equals: AUDIENCE_EMAIL_DELIVERY_TASK } }),
  })
}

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

async function readJob(payload: Payload, id: string | number) {
  try {
    return (await payload.findByID({
      collection: 'payload-jobs',
      id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Record<string, unknown> | null
  } catch {
    return null
  }
}

/**
 * Guarded single-job run. Resolve the queue, then decide eligibility
 * under its lock: a runner waiting for the lock must see completion
 * by the previous holder before invoking Payload's raw runByID.
 */
export async function runJobByIdOnce(
  payload: Payload,
  id: string | number,
): Promise<RunJobByIdOnceResult> {
  const initial = await readJob(payload, id)
  if (!initial) return { ran: false, reason: 'not-found' }
  const queue = typeof initial.queue === 'string' && initial.queue ? initial.queue : 'default'
  return withExecutionLock(payload, jobsRunLockKey(queue), async () => {
    const job = await readJob(payload, id)
    if (!job) return { ran: false, reason: 'not-found' }
    if (job.processing === true) return { ran: false, reason: 'already-claimed' }
    if (job.completedAt) return { ran: false, reason: 'already-completed' }
    if (job.hasError === true) return { ran: false, reason: 'terminal-error' }
    if (job.waitUntil && new Date(String(job.waitUntil)).getTime() > Date.now())
      return { ran: false, reason: 'not-due' }
    return { ran: true, result: await payload.jobs.runByID({ id, silent: true }) }
  })
}
