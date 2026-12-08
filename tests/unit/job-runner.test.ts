import { beforeEach, describe, expect, it, vi } from 'vitest'

const lockKeys: string[] = []

vi.mock('../../src/modules/operations/execution-lock', () => ({
  withExecutionLock: async (_payload: unknown, key: string, execute: () => Promise<unknown>) => {
    lockKeys.push(key)
    return execute()
  },
  tryWithExecutionLock: async (
    _payload: unknown,
    _key: string,
    execute: () => Promise<unknown>,
  ) => ({ acquired: true, value: await execute() }),
}))

import { runJobByIdOnce, runQueueOnce } from '../../src/modules/operations/job-runner'

type JobDoc = Record<string, unknown>

function stubPayload(jobDoc?: JobDoc | null) {
  const order: string[] = []
  const payload = {
    findByID: vi.fn(async () => {
      if (jobDoc === null || jobDoc === undefined) throw new Error('NotFound: payload-jobs')
      return jobDoc
    }),
    jobs: {
      handleSchedules: vi.fn(async () => {
        order.push('handleSchedules')
      }),
      run: vi.fn(async (args: Record<string, unknown>) => {
        order.push('run')
        return { args }
      }),
      runByID: vi.fn(async (args: Record<string, unknown>) => {
        order.push('runByID')
        return { args }
      }),
    },
  }
  return { payload: payload as never, order, findByID: payload.findByID, jobs: payload.jobs }
}

const dueJob = (over: JobDoc = {}): JobDoc => ({
  id: 'job-1',
  queue: 'operations',
  processing: false,
  completedAt: null,
  hasError: false,
  waitUntil: null,
  totalTried: 0,
  ...over,
})

/**
 * RC4-16 (area #83): the sanctioned job entry points. Queue drains are
 * serialized per queue (beforeRun → handleSchedules → run, in that
 * order, inside the advisory lock), and the single-job guard refuses
 * claimed/completed/terminal/not-due/missing jobs without ever calling
 * Payload's claim-bypassing runByID.
 */
describe('runQueueOnce', () => {
  beforeEach(() => {
    lockKeys.length = 0
  })

  it('runs beforeRun, then handleSchedules, then run — forwarding the drain args', async () => {
    const { payload, order, jobs } = stubPayload()
    const where = { id: { in: ['a', 'b'] } }
    const result = await runQueueOnce(payload, {
      queue: 'operations',
      limit: 10,
      sequential: true,
      where: where as never,
      beforeRun: async () => {
        order.push('beforeRun')
      },
    })
    expect(order).toEqual(['beforeRun', 'handleSchedules', 'run'])
    expect(lockKeys).toEqual(['renegade.jobs-run:operations'])
    expect(jobs.run).toHaveBeenCalledTimes(1)
    expect(jobs.run.mock.calls[0][0]).toEqual({
      queue: 'operations',
      limit: 10,
      sequential: true,
      where,
    })
    expect(result).toEqual({ args: jobs.run.mock.calls[0][0] })
  })

  it('skips handleSchedules when schedules: false (media-heavy behavior)', async () => {
    const { payload, order, jobs } = stubPayload()
    await runQueueOnce(payload, { queue: 'media-heavy', limit: 1, schedules: false })
    expect(order).toEqual(['run'])
    expect(jobs.handleSchedules).not.toHaveBeenCalled()
    expect(lockKeys).toEqual(['renegade.jobs-run:media-heavy'])
  })
})

describe('runJobByIdOnce', () => {
  beforeEach(() => {
    lockKeys.length = 0
  })

  it('refuses a claimed job without calling runByID', async () => {
    const { payload, jobs } = stubPayload(dueJob({ processing: true }))
    await expect(runJobByIdOnce(payload, 'job-1')).resolves.toEqual({
      ran: false,
      reason: 'already-claimed',
    })
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('refuses a completed job without calling runByID', async () => {
    const { payload, jobs } = stubPayload(
      dueJob({ completedAt: new Date().toISOString(), totalTried: 1 }),
    )
    await expect(runJobByIdOnce(payload, 'job-1')).resolves.toEqual({
      ran: false,
      reason: 'already-completed',
    })
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('refuses a terminal-error job without calling runByID', async () => {
    const { payload, jobs } = stubPayload(dueJob({ hasError: true }))
    await expect(runJobByIdOnce(payload, 'job-1')).resolves.toEqual({
      ran: false,
      reason: 'terminal-error',
    })
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('refuses a not-yet-due job without calling runByID', async () => {
    const { payload, jobs } = stubPayload(
      dueJob({ waitUntil: new Date(Date.now() + 60_000).toISOString() }),
    )
    await expect(runJobByIdOnce(payload, 'job-1')).resolves.toEqual({
      ran: false,
      reason: 'not-due',
    })
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('reports a missing job as not-found without calling runByID', async () => {
    const { payload, jobs } = stubPayload(null)
    await expect(runJobByIdOnce(payload, 'job-missing')).resolves.toEqual({
      ran: false,
      reason: 'not-found',
    })
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('rechecks under the queue lock when a competing runner has already completed the job', async () => {
    const { payload, findByID, jobs } = stubPayload(dueJob())
    findByID
      .mockResolvedValueOnce(dueJob())
      .mockResolvedValueOnce(dueJob({ completedAt: new Date().toISOString() }))

    await expect(runJobByIdOnce(payload, 'job-1')).resolves.toEqual({
      ran: false,
      reason: 'already-completed',
    })
    expect(lockKeys).toEqual(['renegade.jobs-run:operations'])
    expect(jobs.runByID).not.toHaveBeenCalled()
  })

  it('runs an unclaimed due job exactly once, under the per-queue lock', async () => {
    const { payload, jobs } = stubPayload(dueJob())
    const outcome = await runJobByIdOnce(payload, 'job-1')
    expect(outcome.ran).toBe(true)
    expect(jobs.runByID).toHaveBeenCalledTimes(1)
    expect(jobs.runByID.mock.calls[0][0]).toEqual({ id: 'job-1', silent: true })
    expect(lockKeys).toEqual(['renegade.jobs-run:operations'])
  })
})
