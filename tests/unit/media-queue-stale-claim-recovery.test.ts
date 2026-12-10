import { describe, expect, it, vi } from 'vitest'
import { MEDIA_QUEUE_STALE_CLAIM_FAMILIES, recoverStaleMediaQueueJobs } from '@/modules/media/tasks'

type JobDoc = Record<string, unknown>

/**
 * HARD-07 F7-2: every task family queued on the `media` queue gets the
 * standard stale-claim reconciler. A stranded processing row older than
 * the family threshold is reset once with an attempt consumed; at the
 * family's budget it goes `hasError`, which is exactly the state the
 * queue sites' dedupe check (`!job.hasError && !job.completedAt`)
 * treats as inactive — so a fresh queue is permitted afterwards.
 */
function stubPayload(docsBySlug: Record<string, JobDoc[]>) {
  const find = vi.fn(async (args: Record<string, unknown>) => {
    const where = JSON.stringify(args.where)
    for (const [slug, docs] of Object.entries(docsBySlug)) {
      if (where.includes(`"equals":"${slug}"`)) return { docs }
    }
    return { docs: [] as JobDoc[] }
  })
  const update = vi.fn(async (_args: Record<string, unknown>) => ({}))
  const payload = { find, update, collections: { 'payload-jobs': {} } } as never
  return { payload, find, update }
}

const stranded = (taskSlug: string, over: JobDoc = {}): JobDoc => ({
  id: `job-${taskSlug}`,
  taskSlug,
  processing: true,
  totalTried: 0,
  ...over,
})

describe('recoverStaleMediaQueueJobs (F7-2)', () => {
  it('covers every media-queue family that lacked a reconciler, with budgets mirroring task retries', () => {
    const bySlug = new Map(
      MEDIA_QUEUE_STALE_CLAIM_FAMILIES.map((family) => [family.taskSlug, family]),
    )
    for (const slug of [
      'media-import',
      'media-render',
      'media-transcribe',
      'media-tts',
      'podcast-import-media',
      'podcast-recording-finalize',
      'podcast-conform-track',
      'media-peaks',
      'audio-recipe-task',
      'media-usage-reconcile',
    ]) {
      expect(bySlug.get(slug)?.maxAttempts, slug).toBe(
        slug.startsWith('media-') &&
          ['media-import', 'media-render', 'media-transcribe', 'media-tts'].includes(slug)
          ? 4
          : 3,
      )
    }
    expect(bySlug.get('podcast-recording-cleanup')?.maxAttempts).toBe(2)
    // Long-running families never use a threshold below 30 minutes.
    for (const slug of ['media-import', 'media-render', 'podcast-import-media']) {
      expect(bySlug.get(slug)?.minStaleMs, slug).toBeGreaterThanOrEqual(30 * 60_000)
    }
  })

  it('queries every family slug with the standard stale-claim filter', async () => {
    const { payload, find } = stubPayload({})
    await recoverStaleMediaQueueJobs(payload, 60_000)
    expect(find.mock.calls).toHaveLength(MEDIA_QUEUE_STALE_CLAIM_FAMILIES.length)
    for (const call of find.mock.calls) {
      const where = JSON.stringify(call[0])
      expect(where).toContain('"processing":{"equals":true}')
      expect(where).toContain('"completedAt":{"exists":false}')
    }
    const queried = find.mock.calls.map((call) => JSON.stringify(call[0])).join(' ')
    for (const family of MEDIA_QUEUE_STALE_CLAIM_FAMILIES) {
      expect(queried).toContain(family.taskSlug)
    }
  })

  it('resets a stranded row once with an attempt consumed and exponential backoff', async () => {
    const { payload, update } = stubPayload({
      'media-render': [stranded('media-render', { totalTried: 2 })],
    })
    const before = Date.now()
    const recovered = await recoverStaleMediaQueueJobs(payload, 60_000)
    expect(recovered).toBe(1)
    expect(update.mock.calls).toHaveLength(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.totalTried).toBe(3)
    const wait = new Date(String(data.waitUntil)).getTime()
    expect(wait).toBeGreaterThanOrEqual(before + 4_000)
    expect(wait).toBeLessThan(before + 8_000)
  })

  it('marks a stranded row at its family budget hasError so the queue-site dedupe permits a fresh queue', async () => {
    const { payload, update } = stubPayload({
      'podcast-recording-cleanup': [stranded('podcast-recording-cleanup', { totalTried: 2 })],
      'media-usage-reconcile': [stranded('media-usage-reconcile', { totalTried: 3 })],
    })
    const recovered = await recoverStaleMediaQueueJobs(payload, 60_000)
    expect(recovered).toBe(2)
    for (const call of update.mock.calls) {
      const data = call[0].data as JobDoc
      expect(data.processing).toBe(false)
      expect(data.hasError).toBe(true)
      expect((data.error as JobDoc).name).toBe('StaleClaimRecoveryExhausted')
      // The dedupe predicate used at queue sites (render-service and
      // siblings): an active job is `!hasError && !completedAt`. The
      // terminal row no longer matches it, so a fresh queue is allowed.
      const rowAfter = { hasError: data.hasError, completedAt: undefined }
      expect(!rowAfter.hasError && !rowAfter.completedAt).toBe(false)
    }
  })

  it('applies the per-family threshold floor even when the caller threshold is smaller', async () => {
    const { payload, find } = stubPayload({})
    await recoverStaleMediaQueueJobs(payload, 60_000)
    const now = Date.now()
    for (const call of find.mock.calls) {
      const where = JSON.stringify(call[0])
      const match = where.match(/"updatedAt":\{"less_than_equal":"([^"]+)"\}/)
      expect(match, where).toBeTruthy()
      const thresholdAge = now - new Date(match![1]).getTime()
      // Every family floor is at least the 15-minute default; the
      // long-running families sit at 30 minutes.
      expect(thresholdAge).toBeGreaterThanOrEqual(15 * 60_000 - 5_000)
    }
    const renderCall = find.mock.calls.find((call) =>
      JSON.stringify(call[0]).includes('media-render'),
    )
    const renderThreshold = new Date(
      JSON.stringify(renderCall![0]).match(/"less_than_equal":"([^"]+)"/)![1],
    ).getTime()
    expect(now - renderThreshold).toBeGreaterThanOrEqual(30 * 60_000 - 5_000)
  })

  it('returns zero and queries nothing when the jobs collection is unavailable', async () => {
    const find = vi.fn(async () => ({ docs: [] }))
    const payload = { find, update: vi.fn(), collections: {} } as never
    await expect(recoverStaleMediaQueueJobs(payload)).resolves.toBe(0)
    expect(find).not.toHaveBeenCalled()
  })
})
