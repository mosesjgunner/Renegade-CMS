import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('payload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('payload')>()
  return {
    ...actual,
    createLocalReq: vi.fn(async () => ({ user: null, context: {} })),
  }
})

import {
  CRITICAL_JOB_TASKS,
  JobsQueueAdmissionError,
  jobsAdmissionGuardEnabled,
  jobsQueueScheduleGuard,
  jobsQueueSiteCap,
  jobsQueueStandardCap,
  queueJobGuarded,
} from '@/modules/operations/job-admission'

/**
 * CARP-02: the guarded atomic enqueue wrapper, unit layer.
 *
 * The payload double models the transaction seam the wrapper relies
 * on (beginTransaction + db.sessions + the transaction-bound count /
 * find / jobs.queue the transactionPayload proxy produces). The
 * atomicity claims themselves are proven against real Postgres in
 * tests/integration/carp02-job-admission.integration.test.ts — these
 * tests pin the wrapper's decision logic: cap math (queue, critical
 * reserve, per-site share), dedupe, join-vs-begin, the rollback flag,
 * and the typed refusal contract.
 */
type DoubleOptions = {
  pending?: number
  sitePending?: number
  dedupeDoc?: Record<string, unknown> | null
  sessionMissing?: boolean
  beginThrows?: boolean
  noTransactions?: boolean
}

function makePayload(options: DoubleOptions = {}) {
  const execute = vi.fn(async () => [])
  const queue = vi.fn(async (args: Record<string, unknown>) => ({ id: 'job-new', ...args }))
  const count = vi.fn(async (args: { where: unknown }) => {
    const where = JSON.stringify(args.where)
    return {
      totalDocs: where.includes('input.siteId')
        ? (options.sitePending ?? 0)
        : (options.pending ?? 0),
    }
  })
  const find = vi.fn(async () => ({ docs: options.dedupeDoc ? [options.dedupeDoc] : [] }))
  const commitTransaction = vi.fn(async () => undefined)
  const rollbackTransaction = vi.fn(async () => undefined)
  const payload = {
    config: { jobs: { workflows: [{ slug: 'wf-probe', queue: 'operations' }] } },
    db: options.noTransactions
      ? {}
      : {
          beginTransaction: options.beginThrows
            ? vi.fn(async () => {
                throw new Error('connection refused')
              })
            : vi.fn(async () => 'tx-1'),
          commitTransaction,
          rollbackTransaction,
          sessions: options.sessionMissing ? {} : { 'tx-1': { db: { execute } } },
        },
    count,
    find,
    jobs: { queue },
  }
  return {
    payload: payload as never,
    execute,
    queue,
    count,
    find,
    commitTransaction,
    rollbackTransaction,
  }
}

const ENV_KEYS = [
  'JOBS_ADMISSION_GUARD',
  'JOBS_ADMISSION_GUARD_MEDIA_HEAVY',
  'JOBS_QUEUE_CAP_MEDIA_HEAVY',
  'JOBS_QUEUE_CAP_OPERATIONS',
  'JOBS_QUEUE_SITE_CAP_MEDIA_HEAVY',
  'JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS',
]

beforeEach(() => {
  process.env.JOBS_QUEUE_CAP_MEDIA_HEAVY = '5'
})

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key]
  vi.clearAllMocks()
})

describe('queueJobGuarded decision logic', () => {
  it('admits below the cap: lock, count and enqueue share one transaction, then commit', async () => {
    const d = makePayload({ pending: 4 })
    const job = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: { videoAssetId: 'v1' },
    })
    expect(job.id).toBe('job-new')
    expect(d.execute).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(d.execute.mock.calls[0])).toContain('pg_advisory_xact_lock')
    expect(d.queue).toHaveBeenCalledTimes(1)
    // The enqueue received the transaction-bound req.
    const queueArgs = d.queue.mock.calls[0][0] as { req?: { transactionID?: unknown } }
    expect(queueArgs.req?.transactionID).toBe('tx-1')
    expect(d.commitTransaction).toHaveBeenCalledWith('tx-1')
    expect(d.rollbackTransaction).not.toHaveBeenCalled()
  })

  it('refuses at the cap with a typed queue_at_cap error and rolls back (no row, no reservation)', async () => {
    const d = makePayload({ pending: 5 })
    const error = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: {},
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JobsQueueAdmissionError)
    expect((error as JobsQueueAdmissionError).code).toBe('queue_at_cap')
    expect((error as JobsQueueAdmissionError).cap).toBe(5)
    expect((error as JobsQueueAdmissionError).pending).toBe(5)
    expect((error as Error).message).toMatch(/admission cap/)
    expect(d.queue).not.toHaveBeenCalled()
    expect(d.rollbackTransaction).toHaveBeenCalledWith('tx-1')
    expect(d.commitTransaction).not.toHaveBeenCalled()
  })

  it('joins a caller transaction: no begin/commit/rollback of its own', async () => {
    const d = makePayload({ pending: 0 })
    const req = { transactionID: 'tx-1' } as never
    await queueJobGuarded(
      d.payload,
      { task: 'social-publish', queue: 'operations', input: {}, req },
      { req },
    )
    expect(d.commitTransaction).not.toHaveBeenCalled()
    expect(d.rollbackTransaction).not.toHaveBeenCalled()
    expect(d.queue).toHaveBeenCalledTimes(1)
  })

  it('a missing transaction session is queue_unavailable, never a silent unguarded enqueue', async () => {
    const d = makePayload({ sessionMissing: true })
    const req = { transactionID: 'tx-1' } as never
    const error = await queueJobGuarded(
      d.payload,
      { task: 'video-process', queue: 'media-heavy', input: {}, req },
      { req },
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JobsQueueAdmissionError)
    expect((error as JobsQueueAdmissionError).code).toBe('queue_unavailable')
    expect(d.queue).not.toHaveBeenCalled()
  })

  it('a failing beginTransaction is queue_unavailable with no row created', async () => {
    const d = makePayload({ beginThrows: true })
    const error = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: {},
    }).catch((e: unknown) => e)
    expect((error as JobsQueueAdmissionError).code).toBe('queue_unavailable')
    expect(d.queue).not.toHaveBeenCalled()
  })

  it('dedupes on the input idempotency key inside the lock: existing pending job returned, no new row', async () => {
    const existing = { id: 'job-existing' }
    const d = makePayload({ pending: 4, dedupeDoc: existing })
    const job = await queueJobGuarded(d.payload, {
      task: 'media-variant-generate',
      queue: 'media-heavy',
      input: { idempotencyKey: 'variants:a1:sum:fp' },
    })
    expect(job.id).toBe('job-existing')
    expect(d.queue).not.toHaveBeenCalled()
    // Dedupe is checked before the cap count: the find ran, count did not.
    expect(d.find).toHaveBeenCalledTimes(1)
    expect(d.count).not.toHaveBeenCalled()
  })

  it('dedupe matches only a fresh row: the where excludes claimed or attempted jobs', async () => {
    const d = makePayload({ pending: 4, dedupeDoc: { id: 'job-existing' } })
    await queueJobGuarded(d.payload, {
      task: 'media-variant-generate',
      queue: 'media-heavy',
      input: { idempotencyKey: 'variants:a1:sum:fp' },
    })
    expect(d.find).toHaveBeenCalledTimes(1)
    const where = JSON.stringify((d.find.mock.calls[0] as unknown as [{ where: unknown }])[0].where)
    // A row the runner or a stale-claim reconciler has touched is a
    // redelivery in progress; recovery's re-enqueue must create a new
    // row instead of collapsing into it (CARP-02 CI repair, rc318).
    expect(where).toContain('totalTried')
    expect(where).toContain('processing')
  })

  it('dedupe is skipped for a key outside the JSON query allowlist: no throw, enqueue proceeds', async () => {
    const d = makePayload({ pending: 0, dedupeDoc: { id: 'job-existing' } })
    const job = await queueJobGuarded(d.payload, {
      task: 'media-variant-generate',
      queue: 'media-heavy',
      // The real variants key embeds a comma-joined recipe
      // fingerprint list; the adapter throws on it as a JSON query
      // value (CARP-02 CI repair, med-03).
      input: { idempotencyKey: 'variants:a1:sha256:beef:fp1,fp2,fp3' },
    })
    expect(job.id).toBe('job-new')
    expect(d.find).not.toHaveBeenCalled()
    expect(d.queue).toHaveBeenCalledTimes(1)
  })

  it('per-site share is skipped for a site id outside the JSON query allowlist', async () => {
    process.env.JOBS_QUEUE_SITE_CAP_MEDIA_HEAVY = '2'
    const d = makePayload({ pending: 1, sitePending: 99 })
    const job = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: { siteId: 'site,with,commas' },
    })
    expect(job.id).toBe('job-new')
    // Only the queue-global count ran; the site count never queried.
    expect(d.count).toHaveBeenCalledTimes(1)
  })

  it('per-site share: a tenant at its site cap is refused even when the queue has room', async () => {
    process.env.JOBS_QUEUE_SITE_CAP_MEDIA_HEAVY = '2'
    const d = makePayload({ pending: 1, sitePending: 2 })
    const error = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: { siteId: 'site-a' },
    }).catch((e: unknown) => e)
    expect((error as JobsQueueAdmissionError).code).toBe('queue_at_cap')
    expect((error as JobsQueueAdmissionError).cap).toBe(2)
    expect(d.queue).not.toHaveBeenCalled()
  })

  it('critical class admits into the reserve while standard class is refused', async () => {
    process.env.JOBS_QUEUE_CAP_OPERATIONS = '10'
    // operations reserve is 1000 by table — shrink it via env for the test.
    process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS = '3'
    expect(jobsQueueStandardCap('operations')).toBe(7)
    const standard = makePayload({ pending: 7 })
    const refused = await queueJobGuarded(standard.payload, {
      task: 'audience-email-delivery',
      queue: 'operations',
      input: {},
    }).catch((e: unknown) => e)
    expect((refused as JobsQueueAdmissionError).code).toBe('queue_at_cap')

    const critical = makePayload({ pending: 7 })
    const job = await queueJobGuarded(critical.payload, {
      task: 'editorial-publish',
      queue: 'operations',
      input: {},
    })
    expect(job.id).toBe('job-new')
    expect(CRITICAL_JOB_TASKS.has('editorial-publish')).toBe(true)
    delete process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS
  })

  it('resolves the queue from the workflow default when no queue arg is given', async () => {
    process.env.JOBS_QUEUE_CAP_OPERATIONS = '3'
    const d = makePayload({ pending: 3 })
    const error = await queueJobGuarded(d.payload, {
      workflow: 'wf-probe',
      input: {},
    }).catch((e: unknown) => e)
    expect((error as JobsQueueAdmissionError).queue).toBe('operations')
  })

  it('falls back to the raw queue when the payload has no transaction manager (contract doubles)', async () => {
    const d = makePayload({ noTransactions: true, pending: 999 })
    const job = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: {},
    })
    expect(job.id).toBe('job-new')
    expect(d.queue).toHaveBeenCalledTimes(1)
  })

  it('the rollback flag delegates straight to the raw queue, per queue or globally', async () => {
    process.env.JOBS_ADMISSION_GUARD_MEDIA_HEAVY = 'off'
    expect(jobsAdmissionGuardEnabled('media-heavy')).toBe(false)
    expect(jobsAdmissionGuardEnabled('operations')).toBe(true)
    const d = makePayload({ pending: 999 })
    const job = await queueJobGuarded(d.payload, {
      task: 'video-process',
      queue: 'media-heavy',
      input: {},
    })
    expect(job.id).toBe('job-new')
    expect(d.execute).not.toHaveBeenCalled()
  })

  it('site cap defaults to a quarter of the queue cap', () => {
    expect(jobsQueueSiteCap('media-heavy')).toBe(1) // cap 5 → floor(5/4) = 1
    delete process.env.JOBS_QUEUE_CAP_MEDIA_HEAVY
    expect(jobsQueueSiteCap('media-heavy')).toBe(250) // cap 1000 → 250
  })
})

describe('jobsQueueScheduleGuard', () => {
  const guard = jobsQueueScheduleGuard
  if (!guard) throw new Error('jobsQueueScheduleGuard must be defined')
  const makeArgs = (pending: number) => {
    const defaultBeforeSchedule = vi.fn(async () => ({ shouldSchedule: true, input: {} }))
    return {
      defaultBeforeSchedule,
      jobStats: null,
      queueable: {
        scheduleConfig: { cron: '* * * * *', queue: 'media-heavy' },
        taskConfig: { slug: 'video-process' },
      },
      req: {
        payload: {
          count: vi.fn(async () => ({ totalDocs: pending })),
        },
      },
    }
  }

  it('passes the default decision through below the cap', async () => {
    const args = makeArgs(4)
    const decision = await guard(args as never)
    expect(decision.shouldSchedule).toBe(true)
  })

  it('refuses to schedule at the cap (bounded pre-count guard)', async () => {
    const args = makeArgs(5)
    const decision = await guard(args as never)
    expect(decision.shouldSchedule).toBe(false)
  })

  it('respects a default refusal without counting', async () => {
    const args = makeArgs(0)
    args.defaultBeforeSchedule.mockResolvedValue({ shouldSchedule: false, input: {} })
    const decision = await guard(args as never)
    expect(decision.shouldSchedule).toBe(false)
    expect(args.req.payload.count).not.toHaveBeenCalled()
  })
})
