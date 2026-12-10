import { describe, expect, it, vi } from 'vitest'
import { recoverStaleCommerceJobs } from '../../src/modules/commerce/tasks'

describe('Commerce Stale Job Recovery', () => {
  it('identifies and resets stale processing payment webhook events', async () => {
    const updatedEvents: any[] = []
    const queuedJobs: any[] = []

    const mockPayload = {
      collections: {
        'payment-webhook-events': {},
      },
      find: vi.fn().mockResolvedValue({
        docs: [
          {
            id: 'evt-stale-1',
            processingState: 'processing',
            updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          },
          {
            id: 'evt-stale-2',
            processingState: 'processing',
            updatedAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
          },
        ],
      }),
      update: vi.fn().mockImplementation(async ({ collection, id, data }: any) => {
        updatedEvents.push({ collection, id, data })
        return { id, ...data }
      }),
      jobs: {
        queue: vi.fn().mockImplementation(async (job: any) => {
          queuedJobs.push(job)
          return { id: 'job-new' }
        }),
      },
    }

    const recovered = await recoverStaleCommerceJobs(mockPayload, 10 * 60 * 1000)

    expect(recovered).toBe(2)
    expect(updatedEvents).toHaveLength(2)
    expect(updatedEvents[0]).toEqual({
      collection: 'payment-webhook-events',
      id: 'evt-stale-1',
      data: { processingState: 'received' },
    })
    expect(queuedJobs).toHaveLength(2)
    expect(queuedJobs[0]).toEqual({
      task: 'commerce-process-payment-event',
      input: { webhookEventId: 'evt-stale-1' },
      queue: 'commerce',
    })
  })

  it('releases the orphaned payment-event job lease so the concurrency lane cannot deadlock', async () => {
    const updates: any[] = []
    const mockPayload = {
      collections: {
        'payment-webhook-events': {},
        'payload-jobs': {},
      },
      find: vi.fn().mockImplementation(async ({ collection }: any) => {
        if (collection === 'payload-jobs')
          return {
            docs: [
              {
                id: 'job-orphan',
                taskSlug: 'commerce-process-payment-event',
                processing: true,
                updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
              },
            ],
          }
        return { docs: [] }
      }),
      update: vi.fn().mockImplementation(async (args: any) => {
        updates.push(args)
        return { id: args.id, ...args.data }
      }),
      jobs: { queue: vi.fn() },
    }

    const recovered = await recoverStaleCommerceJobs(mockPayload, 10 * 60 * 1000)

    expect(recovered).toBe(1)
    // HARD-07 F7-5: the reset now consumes budget — totalTried + 1 with
    // an exponential waitUntil — instead of the old bare
    // { processing: false } that let a poison job loop forever.
    expect(updates).toHaveLength(1)
    expect(updates[0].collection).toBe('payload-jobs')
    expect(updates[0].id).toBe('job-orphan')
    expect(updates[0].overrideAccess).toBe(true)
    expect(updates[0].data.processing).toBe(false)
    expect(updates[0].data.totalTried).toBe(1)
    expect(new Date(updates[0].data.waitUntil).getTime()).toBeGreaterThan(Date.now())
    // The stale-lease query must include the payment-event task; without it a
    // killed worker's row blocks the whole commerce.payment-events lane.
    const jobsQuery = mockPayload.find.mock.calls.find(
      ([args]: any) => args.collection === 'payload-jobs',
    )?.[0]
    const slugFilter = JSON.stringify(jobsQuery.where)
    expect(slugFilter).toContain('commerce-process-payment-event')
  })

  it('F7-5: reset below budget increments totalTried and sets a future waitUntil', async () => {
    const updates: any[] = []
    const mockPayload = {
      collections: { 'payload-jobs': {} },
      find: vi.fn().mockImplementation(async ({ collection }: any) => {
        if (collection === 'payload-jobs')
          return {
            docs: [
              {
                id: 'job-poison',
                taskSlug: 'commerce-process-payment-event',
                processing: true,
                totalTried: 2,
                updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
                input: { webhookEventId: 'evt-poison' },
              },
            ],
          }
        return { docs: [] }
      }),
      update: vi.fn().mockImplementation(async (args: any) => {
        updates.push(args)
        return { id: args.id, ...args.data }
      }),
      jobs: { queue: vi.fn() },
    }

    const before = Date.now()
    const recovered = await recoverStaleCommerceJobs(mockPayload, 10 * 60 * 1000)

    expect(recovered).toBe(1)
    expect(updates).toHaveLength(1)
    expect(updates[0].data.processing).toBe(false)
    expect(updates[0].data.totalTried).toBe(3)
    const wait = new Date(updates[0].data.waitUntil).getTime()
    expect(wait).toBeGreaterThanOrEqual(before + 4_000)
    expect(wait).toBeLessThan(before + 8_000)
    expect(updates[0].data.hasError).toBeUndefined()
  })

  it('F7-5: reset at budget marks hasError and queues no replacement for that event', async () => {
    const updates: any[] = []
    const queuedJobs: any[] = []
    const mockPayload = {
      collections: { 'payment-webhook-events': {}, 'payload-jobs': {} },
      find: vi.fn().mockImplementation(async ({ collection }: any) => {
        if (collection === 'payload-jobs')
          return {
            docs: [
              {
                id: 'job-doomed',
                taskSlug: 'commerce-process-payment-event',
                processing: true,
                totalTried: 5, // the task's declared attempts budget
                updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
                input: { webhookEventId: 'evt-doomed' },
              },
            ],
          }
        if (collection === 'payment-webhook-events')
          return {
            docs: [
              {
                id: 'evt-doomed',
                processingState: 'processing',
                updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
              },
            ],
          }
        return { docs: [] }
      }),
      update: vi.fn().mockImplementation(async (args: any) => {
        updates.push(args)
        return { id: args.id, ...args.data }
      }),
      jobs: {
        queue: vi.fn().mockImplementation(async (job: any) => {
          queuedJobs.push(job)
          return { id: 'job-new' }
        }),
      },
    }

    await recoverStaleCommerceJobs(mockPayload, 10 * 60 * 1000)

    const jobUpdate = updates.find((entry) => entry.collection === 'payload-jobs')
    expect(jobUpdate.data.processing).toBe(false)
    expect(jobUpdate.data.hasError).toBe(true)
    expect(jobUpdate.data.error.name).toBe('StaleClaimRecoveryExhausted')
    // The inbox row is still reset to 'received' (the operator-visible
    // record), but no fresh replacement job is queued for the event.
    const eventUpdate = updates.find((entry) => entry.collection === 'payment-webhook-events')
    expect(eventUpdate.data).toEqual({ processingState: 'received' })
    expect(queuedJobs).toHaveLength(0)
  })

  it('ignores when collection is not configured', async () => {
    const mockPayload = {
      collections: {},
    }
    const recovered = await recoverStaleCommerceJobs(mockPayload)
    expect(recovered).toBe(0)
  })
})
