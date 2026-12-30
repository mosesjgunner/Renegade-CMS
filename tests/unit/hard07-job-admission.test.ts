import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  JOBS_QUEUE_CAPS,
  jobsQueueAdmissionHook,
  jobsQueueCap,
} from '@/modules/operations/job-admission'

/**
 * HARD-07 F7-8: per-queue admission caps at the jobs-collection create
 * hook — the seam for direct `payload.create` creates of payload-jobs.
 * (The `payload.jobs.queue` path bypasses collection hooks on
 * Payload 3.90.2; CARP-02 guards it with the atomic wrapper —
 * see tests/unit/carp02-job-admission.test.ts.)
 */
function hookArgs(over: Record<string, unknown> = {}) {
  const count = vi.fn(async (_args: Record<string, unknown>) => ({ totalDocs: 0 }))
  const args = {
    collection: { slug: 'payload-jobs' },
    data: { queue: 'media', taskSlug: 'media-render' },
    operation: 'create',
    req: { payload: { count } },
    ...over,
  } as never
  return { args, count }
}

afterEach(() => {
  delete process.env.JOBS_QUEUE_CAP_MEDIA
})

describe('jobsQueueAdmissionHook (F7-8)', () => {
  it('(1) at cap, the create is rejected with a clear error and no row is created', async () => {
    const { args, count } = hookArgs()
    count.mockResolvedValue({ totalDocs: JOBS_QUEUE_CAPS.media })
    await expect(jobsQueueAdmissionHook(args)).rejects.toThrow(/admission cap/)
    await expect(jobsQueueAdmissionHook(args)).rejects.toThrow(/"media"/)
  })

  it('(2) below cap, the create proceeds with data unchanged', async () => {
    const { args, count } = hookArgs()
    count.mockResolvedValue({ totalDocs: JOBS_QUEUE_CAPS.media - 1 })
    await expect(jobsQueueAdmissionHook(args)).resolves.toEqual({
      queue: 'media',
      taskSlug: 'media-render',
    })
  })

  it('(3) completed and errored rows do not count toward the cap', async () => {
    const { args, count } = hookArgs()
    await jobsQueueAdmissionHook(args)
    const countArgs = count.mock.calls[0][0] as Record<string, unknown>
    const where = JSON.stringify(countArgs.where)
    expect(where).toContain('"queue":{"equals":"media"}')
    expect(where).toContain('"completedAt":{"exists":false}')
    expect(where).toContain('"hasError":{"not_equals":true}')
  })

  it('(4) the account-email path is unaffected: the hook only guards payload-jobs creates', async () => {
    // Account mail rides domain outbox rows (email-intents /
    // email-deliveries), never payload-jobs creates; a create on any
    // other collection passes through untouched, as do job updates.
    const other = hookArgs({ collection: { slug: 'email-deliveries' } })
    await expect(jobsQueueAdmissionHook(other.args)).resolves.toEqual({
      queue: 'media',
      taskSlug: 'media-render',
    })
    expect(other.count).not.toHaveBeenCalled()

    const update = hookArgs({ operation: 'update' })
    await expect(jobsQueueAdmissionHook(update.args)).resolves.toBeTruthy()
    expect(update.count).not.toHaveBeenCalled()
  })

  it('caps are env-tunable per queue, and unknown queues fall back to the default cap', async () => {
    process.env.JOBS_QUEUE_CAP_MEDIA = '7'
    expect(jobsQueueCap('media')).toBe(7)
    const { args, count } = hookArgs()
    count.mockResolvedValue({ totalDocs: 7 })
    await expect(jobsQueueAdmissionHook(args)).rejects.toThrow(/\(7 pending jobs\)/)
    expect(jobsQueueCap('some-future-queue')).toBe(JOBS_QUEUE_CAPS.default)
    expect(jobsQueueCap('default')).toBe(100)
  })

  it('a job created without an explicit queue counts against the tiny default cap', async () => {
    const { args, count } = hookArgs({ data: { taskSlug: 'operations-heartbeat' } })
    count.mockResolvedValue({ totalDocs: JOBS_QUEUE_CAPS.default })
    await expect(jobsQueueAdmissionHook(args)).rejects.toThrow(/"default"/)
    const where = JSON.stringify((count.mock.calls[0][0] as { where: unknown }).where)
    expect(where).toContain('"queue":{"equals":"default"}')
  })
})
