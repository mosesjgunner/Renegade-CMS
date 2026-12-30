import {
  createLocalReq,
  type Payload,
  type PayloadRequest,
  type TaskConfig,
  type Where,
} from 'payload'
import { sql } from '@payloadcms/db-postgres'
import type { CollectionBeforeChangeHook } from 'payload'

import { transactionPayload } from '../core/transaction-payload'
import { logOperationalEvent } from '../core/observability'

/**
 * Jobs admission: per-queue caps enforced at enqueue time.
 *
 * Two seams, because Payload 3.90.2 has two enqueue paths:
 *
 * 1. `jobsQueueAdmissionHook` (HARD-07 F7-8) — a beforeChange hook on
 *    the payload-jobs collection. It fires on direct
 *    `payload.create({ collection: 'payload-jobs' })` calls only:
 *    `payload.jobs.queue` creates the row through the direct DB path
 *    and bypasses collection hooks unless `jobs.runHooks` is enabled,
 *    and enabling runHooks in this tree breaks the runner (claimed
 *    jobs never complete; the operations-jobs integration suite fails
 *    2/3 with runHooks alone, no custom hook involved). runHooks
 *    therefore stays OFF. CARP-00 proved the consequence: 105 jobs
 *    queued past a cap of 100 through `payload.jobs.queue`, zero
 *    refusals.
 *
 * 2. `queueJobGuarded` (CARP-02) — the guarded atomic enqueue wrapper
 *    every production `jobs.queue` callsite now routes through. It
 *    closes the bypass on the real queue path: inside one transaction
 *    it takes a per-queue advisory lock
 *    (`pg_advisory_xact_lock`, key `renegade.jobs-admission:<queue>`),
 *    counts pending rows, optionally dedupes on the caller's
 *    idempotency key, and enqueues through the transaction-bound
 *    payload — so count and insert are atomic, and the pending job row
 *    itself is the reservation (a crashed admission rolls back and
 *    leaves neither row nor reservation). The lock is
 *    transaction-scoped: it is held only for count + insert
 *    (milliseconds), never during job execution, and it is a different
 *    key namespace from the drain lock (`renegade.jobs-run:<queue>`),
 *    which admission never takes.
 *
 * A job counts as pending while it has no `completedAt` and is not
 * `hasError`; completed and dead-lettered rows are retained evidence
 * (F7-10 prunes them on age) and never block new work. A claimed row
 * whose worker died stays pending — and keeps counting — until the
 * per-family stale-claim reconcilers release it through the claim
 * state machine (processing flag + updatedAt freshness + totalTried
 * proxy fencing). Admission never reaps pending rows itself.
 *
 * Refusal throws a typed `JobsQueueAdmissionError`
 * (`queue_at_cap` / `queue_unavailable`) — never a silent drop.
 * Accepted work is never dropped by the wrapper: refusal happens
 * before acceptance. Rollback: `JOBS_ADMISSION_GUARD=off` (globally
 * or per queue via `JOBS_ADMISSION_GUARD_<QUEUE>`) makes the wrapper
 * delegate straight to `payload.jobs.queue`, restoring the previous
 * behavior per queue without touching callsites; the collection hook
 * above remains the direct-create seam throughout.
 *
 * Critical publishing (b.5 of the CARP-02 brief): the operations cap
 * is queue-global, and `audience-email-delivery` is enqueued per
 * recipient, so a campaign burst could consume the whole cap and make
 * editorial/social/release admissions refuse. Standard-class work on
 * a queue with a configured critical reserve is therefore admitted
 * only up to `cap − reserve`; critical-class tasks (see
 * CRITICAL_JOB_TASKS) admit up to the full cap. Drain-side fairness
 * (HARD-07 F7-7) is unchanged.
 *
 * Index note (design: verify first): the framework jobs collection
 * already indexes `queue` and `completedAt` individually, but has no
 * composite (queue, completedAt) index. Adding one would require a
 * migration, so the count runs on the existing single-field indexes;
 * revisit if the count ever shows up in production query profiles.
 */
export const JOBS_QUEUE_CAPS: Readonly<Record<string, number>> = {
  operations: 20_000,
  media: 5_000,
  'media-heavy': 1_000,
  commerce: 5_000,
  analytics: 1_000,
  // CARP-02 (brief e.7): the app-build queue previously fell through
  // to the default cap. The value is unchanged (100) — build *runs*
  // keep their own admission in app-builder/build-intents.ts — but
  // the cap is now explicit instead of accidental.
  'app-build': 100,
  // Deliberately tiny: F7-3 makes `default` a should-never-happen
  // queue (no worker profile drains it), so admission there should
  // fail loudly almost immediately.
  default: 100,
}

function envKeyFor(queue: string): string {
  return queue.toUpperCase().replace(/-/g, '_')
}

export function jobsQueueCap(queue: string, env: NodeJS.ProcessEnv = process.env): number {
  const envKey = `JOBS_QUEUE_CAP_${envKeyFor(queue)}`
  const raw = env[envKey]
  if (raw) {
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return JOBS_QUEUE_CAPS[queue] ?? JOBS_QUEUE_CAPS.default
}

/**
 * Payload's drizzle adapter builds JSON-path queries — the wrapper's
 * dedupe and per-site counts query `input.<field>` — with a strict
 * value allowlist (SAFE_STRING_REGEX in @payloadcms/drizzle's
 * escapeSQLValue / createJSONQuery: word characters, space, and
 * `@ . - + :`). A value outside it makes the adapter throw an
 * APIError ("… is not allowed as a JSON query value") at query-build
 * time. The media-variant idempotency key embeds a comma-joined
 * recipe-fingerprint list, so it can never be matched through a
 * JSON-path query; the wrapper must skip such queries instead of
 * letting the adapter's validation error escape as an enqueue
 * failure (the CARP-02 CI repair: med-03's regeneration route
 * answered 500 where the pre-wrapper flow answered 202).
 */
const JSON_QUERY_SAFE_VALUE = /^[\w @.\-+:]*$/

export function isJsonQuerySafeValue(value: string): boolean {
  return JSON_QUERY_SAFE_VALUE.test(value)
}

/** The one pending definition shared by the hook, the wrapper and the depth assessor. */
export function jobsPendingWhere(queue: string): Where {
  return {
    and: [
      { queue: { equals: queue } },
      { completedAt: { exists: false } },
      { hasError: { not_equals: true } },
    ],
  }
}

export const jobsQueueAdmissionHook: CollectionBeforeChangeHook = async ({
  collection,
  data,
  operation,
  req,
}) => {
  if (operation !== 'create') return data
  if (collection?.slug && collection.slug !== 'payload-jobs') return data
  const queue =
    typeof (data as { queue?: unknown })?.queue === 'string' && (data as { queue?: string }).queue
      ? (data as { queue: string }).queue
      : 'default'
  const cap = jobsQueueCap(queue)
  const { totalDocs } = await req.payload.count({
    collection: 'payload-jobs',
    where: jobsPendingWhere(queue),
    overrideAccess: true,
  } as never)
  if (totalDocs >= cap)
    throw new Error(
      `Jobs queue "${queue}" is at its admission cap (${cap} pending jobs); refusing to queue more work until the backlog drains.`,
    )
  return data
}

/* ------------------------------------------------------------------ */
/* CARP-02: guarded atomic enqueue wrapper                             */
/* ------------------------------------------------------------------ */

export type JobsQueueAdmissionErrorCode = 'queue_at_cap' | 'queue_unavailable'

/**
 * Typed admission refusal. `queue_at_cap` carries the queue, the cap
 * that was hit and the pending count observed under the lock;
 * `queue_unavailable` means no reservation could be made at all
 * (transaction/session/database failure) and no row was created, so
 * the caller may retry. Routes map `queue_at_cap` to an explicit
 * 503/defer response instead of a 500.
 */
export class JobsQueueAdmissionError extends Error {
  readonly code: JobsQueueAdmissionErrorCode
  readonly queue: string
  readonly cap?: number
  readonly pending?: number

  constructor(
    code: JobsQueueAdmissionErrorCode,
    queue: string,
    detail: { cap?: number; pending?: number } = {},
  ) {
    super(
      code === 'queue_at_cap'
        ? `Jobs queue "${queue}" is at its admission cap (${detail.cap} pending jobs); refusing to queue more work until the backlog drains.`
        : `Jobs queue "${queue}" admission is unavailable; no job was queued.`,
    )
    this.name = 'JobsQueueAdmissionError'
    this.code = code
    this.queue = queue
    this.cap = detail.cap
    this.pending = detail.pending
  }
}

/**
 * Tasks whose admission must not be starved by bulk work sharing
 * their queue. Membership is by task slug; callers may also pass
 * `criticality` explicitly per call.
 */
export const CRITICAL_JOB_TASKS: ReadonlySet<string> = new Set([
  'editorial-publish',
  'social-publish',
  'content-release-execute',
  'operations-backup',
  'execution-outbox-dispatch',
  'execution-outbox-handle',
])

/**
 * Pending slots reserved for the critical class, per queue. Only
 * `operations` mixes a per-recipient flood source
 * (audience-email-delivery) with critical publishing today.
 * Env override: `JOBS_QUEUE_CRITICAL_RESERVE_<QUEUE>`.
 */
export const JOBS_QUEUE_CRITICAL_RESERVE: Readonly<Record<string, number>> = {
  operations: 1_000,
}

export function jobsQueueCriticalReserve(
  queue: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[`JOBS_QUEUE_CRITICAL_RESERVE_${envKeyFor(queue)}`]
  if (raw) {
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed >= 0) return parsed
  }
  return JOBS_QUEUE_CRITICAL_RESERVE[queue] ?? 0
}

/** Cap applied to standard-class admissions: full cap minus the critical reserve. */
export function jobsQueueStandardCap(queue: string, env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(0, jobsQueueCap(queue, env) - jobsQueueCriticalReserve(queue, env))
}

/**
 * Per-site (tenant) share of a queue's cap, applied when the caller
 * supplies a site (option or `input.siteId`). Default: one quarter of
 * the queue cap, so no single tenant can hold more than 25% of a
 * queue's pending slots. Env override: `JOBS_QUEUE_SITE_CAP_<QUEUE>`.
 */
export function jobsQueueSiteCap(queue: string, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[`JOBS_QUEUE_SITE_CAP_${envKeyFor(queue)}`]
  if (raw) {
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return Math.max(1, Math.floor(jobsQueueCap(queue, env) / 4))
}

/** Feature flag / rollback switch for the guarded path (see header). */
export function jobsAdmissionGuardEnabled(
  queue: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const perQueue = env[`JOBS_ADMISSION_GUARD_${envKeyFor(queue)}`]
  if (perQueue) return perQueue.toLowerCase() !== 'off'
  const global = env.JOBS_ADMISSION_GUARD
  if (global) return global.toLowerCase() !== 'off'
  return true
}

export const jobsAdmissionLockKey = (queue: string): string => `renegade.jobs-admission:${queue}`

export type QueueJobGuardedArgs = {
  task?: string
  workflow?: string
  input?: unknown
  queue?: string
  waitUntil?: Date | string
  meta?: unknown
  req?: PayloadRequest
  overrideAccess?: boolean
}

export type QueueJobGuardedOptions = {
  /** Caller's request, when not already carried on `args.req`. */
  req?: PayloadRequest
  /** Defaults to CRITICAL_JOB_TASKS membership by task slug. */
  criticality?: 'critical' | 'standard'
  /** Defaults to `args.input.idempotencyKey` when that is a string. */
  idempotencyKey?: string
  /** Defaults to `args.input.siteId` when that is a string. */
  siteId?: string
}

type TransactionSession = { execute: (query: unknown) => Promise<unknown> }

/**
 * The Drizzle session bound to a transaction, or undefined. The
 * adapter's getTransaction silently falls back to the
 * non-transactional instance when the session is missing, so the
 * wrapper must assert the session exists before trusting that its
 * count and enqueue run inside the transaction.
 */
function transactionSession(
  payload: Payload,
  transactionID: string | number,
): TransactionSession | undefined {
  const sessions = (payload.db as unknown as { sessions?: Record<string, { db?: unknown }> })
    .sessions
  const db = sessions?.[String(transactionID)]?.db as { execute?: unknown } | undefined
  return db && typeof db.execute === 'function' ? (db as TransactionSession) : undefined
}

function inputString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const value = (input as Record<string, unknown>)[key]
  return typeof value === 'string' && value ? value : undefined
}

/**
 * The structural minimum the wrapper needs. Most callsites pass a
 * full Payload; narrow store facades (e.g. MediaPublishingStore)
 * satisfy this shape too — they carry no transaction manager, so the
 * wrapper takes its documented unguarded fallback for them.
 */
export type QueueJobGuardedPayload = {
  config?: Payload['config']
  db?: Payload['db']
  jobs: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    queue: (args: any) => Promise<any>
  }
}

/** Mirror the framework's queue resolution (localAPI): explicit arg, then the workflow's default queue, then 'default'. */
function resolveQueue(payload: QueueJobGuardedPayload, args: QueueJobGuardedArgs): string {
  if (args.queue) return args.queue
  if (args.workflow) {
    const workflows = (payload.config?.jobs?.workflows ?? []) as Array<{
      slug: string
      queue?: string
    }>
    const workflow = workflows.find((entry) => entry.slug === args.workflow)
    if (workflow?.queue) return workflow.queue
  }
  return 'default'
}

function emitAdmissionRefusal(error: JobsQueueAdmissionError, taskSlug: string | undefined): void {
  try {
    logOperationalEvent({
      actorClass: 'system',
      operation: 'operations.jobs.admission',
      outcome: 'failed',
      errorCode: error.code,
      detail: {
        queue: error.queue,
        task: taskSlug ?? null,
        cap: error.cap ?? null,
        pending: error.pending ?? null,
      },
    })
  } catch {
    // Diagnostics must never break admission.
  }
}

/**
 * Guarded atomic enqueue — the CARP-02 replacement for raw
 * `payload.jobs.queue` at production callsites. See the file header
 * for the design. Returns the queued job row (or the existing pending
 * row when the idempotency key dedupes). Throws
 * `JobsQueueAdmissionError` on refusal.
 */
export async function queueJobGuarded(
  payload: QueueJobGuardedPayload,
  args: QueueJobGuardedArgs,
  options: QueueJobGuardedOptions = {},
  // The framework's queue() return type is generic over the typed
  // jobs registry; callsites treat the row structurally (id, state).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const queue = resolveQueue(payload, args)
  const rawQueue = () => payload.jobs.queue(args as never)
  if (!jobsAdmissionGuardEnabled(queue)) return rawQueue()
  // In-memory contract doubles have no transaction manager; the
  // execution-lock module sets the same precedent (run unguarded
  // rather than throw where no pool exists).
  if (!payload.db?.beginTransaction) return rawQueue()

  const callerReq = options.req ?? args.req
  const taskSlug = args.task
  const criticality =
    options.criticality ?? (taskSlug && CRITICAL_JOB_TASKS.has(taskSlug) ? 'critical' : 'standard')
  const cap = criticality === 'critical' ? jobsQueueCap(queue) : jobsQueueStandardCap(queue)
  const idempotencyKey = options.idempotencyKey ?? inputString(args.input, 'idempotencyKey')
  const siteId = options.siteId ?? inputString(args.input, 'siteId')

  const joining = callerReq?.transactionID != null
  let transactionID: string | number
  let txReq: PayloadRequest
  if (joining) {
    transactionID = callerReq.transactionID as string | number
    txReq = callerReq
  } else {
    let begun: string | number | undefined
    try {
      begun = (await payload.db.beginTransaction()) ?? undefined
    } catch {
      begun = undefined
    }
    if (!begun) {
      const error = new JobsQueueAdmissionError('queue_unavailable', queue)
      emitAdmissionRefusal(error, taskSlug)
      throw error
    }
    transactionID = begun
    txReq = await createLocalReq(
      { user: callerReq?.user ?? undefined, context: callerReq?.context },
      payload as Payload,
    )
    txReq.transactionID = transactionID
  }

  const session = transactionSession(payload as Payload, transactionID)
  if (!session) {
    if (!joining) await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    const error = new JobsQueueAdmissionError('queue_unavailable', queue)
    emitAdmissionRefusal(error, taskSlug)
    throw error
  }

  const tx = transactionPayload(payload as Payload, txReq)
  try {
    await session.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${jobsAdmissionLockKey(queue)}, 0))`,
    )

    // Idempotency: an identical pending job is the caller's answer,
    // not new work. Pending-only on purpose — dedupe against
    // completed work stays a domain decision (variants keep their
    // any-state pre-check outside this call).
    //
    // Two bounds, both from the CARP-02 CI repair:
    // - Fresh-row only: the match must be a row exactly as a fresh
    //   enqueue left it (never claimed, never attempted). A row the
    //   runner or a stale-claim reconciler has touched — claimed,
    //   attempted, or reset with a backoff `waitUntil` — is a
    //   redelivery in progress, and the domain contracts (video
    //   stale-claim recovery, PERF-10/11) require a NEW row there:
    //   collapsing recovery's re-enqueue into the stranded original
    //   queued no replacement at all. Work-level dedupe for the
    //   second row lives in the task handlers, as it did before
    //   CARP-02.
    // - JSON-safe keys only: a key outside the adapter's JSON query
    //   allowlist can never match through this query and makes the
    //   adapter throw instead (see isJsonQuerySafeValue) — skip the
    //   query and let admission proceed to the count + enqueue.
    if (idempotencyKey && isJsonQuerySafeValue(idempotencyKey) && (taskSlug || args.workflow)) {
      const existing = await tx.find({
        collection: 'payload-jobs',
        where: {
          and: [
            ...((jobsPendingWhere(queue) as { and: Where[] }).and ?? []),
            taskSlug
              ? { taskSlug: { equals: taskSlug } }
              : { workflowSlug: { equals: args.workflow } },
            { 'input.idempotencyKey': { equals: idempotencyKey } },
            { processing: { not_equals: true } },
            { totalTried: { equals: 0 } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      const found = (existing as { docs?: unknown[] }).docs?.[0]
      if (found) {
        if (!joining) await payload.db.commitTransaction(transactionID)
        return found
      }
    }

    const { totalDocs: pending } = await tx.count({
      collection: 'payload-jobs',
      where: jobsPendingWhere(queue),
      overrideAccess: true,
    } as never)
    if (pending >= cap) throw new JobsQueueAdmissionError('queue_at_cap', queue, { cap, pending })

    // Same JSON-path constraint as the dedupe: an unqueryable site
    // id skips the per-site share (the queue-global cap above still
    // applies) rather than failing the enqueue on adapter validation.
    if (siteId && isJsonQuerySafeValue(siteId)) {
      const siteCap = jobsQueueSiteCap(queue)
      const { totalDocs: sitePending } = await tx.count({
        collection: 'payload-jobs',
        where: {
          and: [
            ...((jobsPendingWhere(queue) as { and: Where[] }).and ?? []),
            { 'input.siteId': { equals: siteId } },
          ],
        },
        overrideAccess: true,
      } as never)
      if (sitePending >= siteCap)
        throw new JobsQueueAdmissionError('queue_at_cap', queue, {
          cap: siteCap,
          pending: sitePending,
        })
    }

    const job = await tx.jobs.queue({ ...args, req: txReq } as never)
    if (!joining) await payload.db.commitTransaction(transactionID)
    return job
  } catch (error) {
    if (!joining) await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    if (error instanceof JobsQueueAdmissionError && error.code === 'queue_at_cap')
      emitAdmissionRefusal(error, taskSlug)
    throw error
  }
}

/* ------------------------------------------------------------------ */
/* CARP-02: framework schedule path guard                              */
/* ------------------------------------------------------------------ */

type ScheduleBeforeScheduleFn = NonNullable<
  NonNullable<NonNullable<TaskConfig['schedule']>[number]['hooks']>['beforeSchedule']
>

/**
 * The framework's `handleSchedules` enqueues internally with the
 * drain's req — no callsite can route it through `queueJobGuarded`.
 * This guard is attached to every schedule config instead: it runs
 * the framework default first (max 1 running/scheduled instance per
 * task per queue), then refuses to schedule when the queue is at its
 * admission cap. The count is a pre-count, explicitly NOT atomic —
 * the residual race is bounded by the default constraint itself (at
 * most one extra row per scheduled task per drain cycle), and the
 * disposition is recorded in the CARP-02 evidence record. A failed
 * count fails open to the default decision: scheduling must not
 * break on a diagnostics error.
 */
export const jobsQueueScheduleGuard: ScheduleBeforeScheduleFn = async (args) => {
  const decision = await args.defaultBeforeSchedule(args)
  if (!decision.shouldSchedule) return decision
  const queue = args.queueable.scheduleConfig.queue ?? 'default'
  try {
    const { totalDocs } = await args.req.payload.count({
      collection: 'payload-jobs',
      where: jobsPendingWhere(queue),
      overrideAccess: true,
    } as never)
    if (totalDocs >= jobsQueueCap(queue)) return { ...decision, shouldSchedule: false }
  } catch {
    // Fail open to the framework default (see header).
  }
  return decision
}

/**
 * HARD-11 / HC-103: queue occupancy as an operator-visible signal.
 * The caps above bound growth, but before this nothing reported depth
 * against them — a backlog building toward a cap was invisible until
 * rejections started. `status:operational` feeds live pending counts
 * (same pending definition as the hook: no completedAt, not hasError)
 * through this assessment; a queue at or beyond
 * QUEUE_DEPTH_NEAR_CAP_FRACTION of its cap is flagged `nearCap` so
 * the operator sees the wall before work starts hitting it.
 */
export const QUEUE_DEPTH_NEAR_CAP_FRACTION = 0.8

export type QueueDepth = {
  queue: string
  pending: number
  cap: number
  nearCap: boolean
}

export function assessQueueDepths(
  rows: readonly { queue: string; pending: number }[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): QueueDepth[] {
  return rows
    .map((row) => {
      const cap = jobsQueueCap(row.queue, env as NodeJS.ProcessEnv)
      return {
        queue: row.queue,
        pending: row.pending,
        cap,
        nearCap: row.pending >= Math.ceil(cap * QUEUE_DEPTH_NEAR_CAP_FRACTION),
      }
    })
    .sort((a, b) => a.queue.localeCompare(b.queue))
}

/** Parse `queue|pending` lines (psql -At output) for the depth probe. */
export function parseQueueDepthRows(text: string): { queue: string; pending: number }[] {
  const rows: { queue: string; pending: number }[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^|]+)\|(\d+)$/.exec(line.trim())
    if (match) rows.push({ queue: match[1], pending: Number(match[2]) })
  }
  return rows
}
