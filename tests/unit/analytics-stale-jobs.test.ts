import { describe, expect, it, vi } from 'vitest'
import { recoverStaleAnalyticsJobs } from '@/modules/analytics/tasks'

type JobDoc = Record<string, unknown>

function stubPayload(docs: JobDoc[]) {
  const find = vi.fn(async (_args: Record<string, unknown>) => ({ docs }))
  const update = vi.fn(async (_args: Record<string, unknown>) => ({}))
  const payload = { find, update, collections: { 'payload-jobs': {} } } as never
  return { payload, find, update }
}

const stranded = (over: JobDoc = {}): JobDoc => ({
  id: 'job-analytics-1',
  taskSlug: 'analytics-retention-cleanup',
  queue: 'analytics',
  processing: true,
  totalTried: 0,
  ...over,
})

/**
 * HARD-07 F7-4: a stranded analytics claim poisons the fixed
 * `analytics.retention` / `analytics.rollup` concurrency keys, so the
 * daily successors can never be claimed. The reconciler must reset it
 * with budget consumed, terminate it at budget, and thereby leave the
 * next scheduled job with the same key claimable.
 */
describe('recoverStaleAnalyticsJobs (F7-4)', () => {
  it('only looks for stale processing jobs on the analytics queue', async () => {
    const { payload, find } = stubPayload([])
    await recoverStaleAnalyticsJobs(payload, 60_000)
    const where = JSON.stringify(find.mock.calls[0][0])
    expect(where).toContain('"queue":{"equals":"analytics"}')
    expect(where).toContain('"processing":{"equals":true}')
    expect(where).toContain('"completedAt":{"exists":false}')
  })

  it('resets a stranded job with one attempt consumed and a future waitUntil', async () => {
    const { payload, update } = stubPayload([stranded({ totalTried: 1 })])
    const before = Date.now()
    const recovered = await recoverStaleAnalyticsJobs(payload, 60_000)
    expect(recovered).toBe(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.totalTried).toBe(2)
    const wait = new Date(String(data.waitUntil)).getTime()
    expect(wait).toBeGreaterThan(before)
    expect(wait).toBeLessThan(before + 5_000)
    // Claimability: Payload's claim filter requires processing=false,
    // hasError != true, completedAt absent and waitUntil past — after
    // the backoff the next scheduled job with the same concurrency key
    // is claimable again.
    expect(data.hasError).toBeUndefined()
  })

  it('marks a stranded job at the 2-attempt budget hasError instead of resetting forever', async () => {
    const { payload, update } = stubPayload([stranded({ totalTried: 2 })])
    const recovered = await recoverStaleAnalyticsJobs(payload, 60_000)
    expect(recovered).toBe(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.hasError).toBe(true)
    expect((data.error as JobDoc).name).toBe('StaleClaimRecoveryExhausted')
  })

  it('returns zero when the jobs collection is unavailable', async () => {
    const find = vi.fn(async () => ({ docs: [stranded()] }))
    const payload = { find, update: vi.fn(), collections: {} } as never
    await expect(recoverStaleAnalyticsJobs(payload)).resolves.toBe(0)
    expect(find).not.toHaveBeenCalled()
  })
})
