import { describe, expect, it, vi } from 'vitest'
import { recoverStaleVideoJobs } from '@/modules/media/video-workflow'

type Doc = Record<string, unknown>

/**
 * RC4-06 WS-8(a): recoverStaleVideoJobs (video-workflow.ts) is wired
 * into the jobs worker (run-jobs-worker.ts) but, unlike the variant
 * path (media-stale-claim-recovery.test.ts), had NO dedicated test.
 * A video job claimed by a worker that died (processingState
 * probing/processing with a stale heartbeat) must be requeued through
 * queueVideoProcessing; fresh or finished jobs must be left alone.
 *
 * queueVideoProcessing requires payload.jobs.queue and flips the
 * record back to 'queued' — the stub below records both effects.
 */
function stubPayload(docs: Doc[]) {
  const find = vi.fn(async (_args: Record<string, unknown>) => ({ docs }))
  const findByID = vi.fn(async (args: Record<string, unknown>) => {
    const doc = docs.find((item) => String(item.id) === String(args.id))
    if (!doc) throw new Error('not found')
    return doc
  })
  const update = vi.fn(async (_args: Record<string, unknown>) => ({}))
  const queue = vi.fn(async (args: Record<string, unknown>) => ({ id: 'queued-1', ...args }))
  const payload = {
    find,
    findByID,
    update,
    jobs: { queue },
  } as never
  return { payload, find, findByID, update, queue }
}

const staleVideoAsset = (over: Doc = {}): Doc => ({
  id: 'video-asset-1',
  processingState: 'processing',
  heartbeatAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  sourceAsset: 'source-1',
  ...over,
})

describe('recoverStaleVideoJobs', () => {
  it('only looks for probing/processing assets with a stale heartbeat', async () => {
    const { payload, find } = stubPayload([])
    const recovered = await recoverStaleVideoJobs(payload, 60_000)
    expect(recovered).toBe(0)
    const where = JSON.stringify(find.mock.calls[0][0])
    expect(where).toContain('video-assets')
    expect(where).toContain('probing')
    expect(where).toContain('processing')
    expect(where).toContain('heartbeatAt')
    expect(where).toContain('less_than')
  })

  it('requeues a stale-claimed video job and resets it to queued', async () => {
    const { payload, queue, update } = stubPayload([staleVideoAsset()])
    const recovered = await recoverStaleVideoJobs(payload, 60_000)
    expect(recovered).toBe(1)
    expect(queue).toHaveBeenCalledTimes(1)
    const queuedArgs = queue.mock.calls[0][0] as Doc
    expect(queuedArgs.task).toBe('video-process')
    expect(queuedArgs.queue).toBe('media-heavy')
    expect((queuedArgs.input as Doc).videoAssetId).toBe('video-asset-1')
    // A recovery requeues ordinary work without forcing a second encode.
    expect(queuedArgs.input).toMatchObject({ force: false })
    expect(String((queuedArgs.input as Doc).idempotencyKey)).not.toContain(':regen:')
    const reset = update.mock.calls.find((call) => (call[0] as Doc).collection === 'video-assets')
    expect(reset).toBeTruthy()
    expect((reset![0] as Doc).data).toMatchObject({
      processingState: 'queued',
      progress: 0,
      cancelRequested: false,
    })
  })

  it('recovers every stale asset the lookup returns', async () => {
    const { payload, queue } = stubPayload([
      staleVideoAsset({ id: 'video-asset-1' }),
      staleVideoAsset({ id: 'video-asset-2', processingState: 'probing' }),
    ])
    await expect(recoverStaleVideoJobs(payload, 60_000)).resolves.toBe(2)
    expect(queue).toHaveBeenCalledTimes(2)
  })
})

/**
 * HARD-07 F7-1: the stranded payload-jobs row itself must be reset —
 * its constant concurrency key (`media.video-process:global`) otherwise
 * excludes every replacement job from Payload's claim query forever.
 */
describe('recoverStaleVideoJobs payload-job claim reset (F7-1)', () => {
  function stubWithJobs(assets: Doc[], jobs: Doc[]) {
    const find = vi.fn(async (args: Record<string, unknown>) => ({
      docs: args.collection === 'payload-jobs' ? jobs : assets,
    }))
    const findByID = vi.fn(async (args: Record<string, unknown>) => {
      const doc = assets.find((item) => String(item.id) === String(args.id))
      if (!doc) throw new Error('not found')
      return doc
    })
    const update = vi.fn(async (_args: Record<string, unknown>) => ({}))
    const queue = vi.fn(async (args: Record<string, unknown>) => ({ id: 'queued-1', ...args }))
    const payload = {
      find,
      findByID,
      update,
      jobs: { queue },
      collections: { 'payload-jobs': {} },
    } as never
    return { payload, find, update, queue }
  }

  const strandedJob = (over: Doc = {}): Doc => ({
    id: 'job-stranded',
    taskSlug: 'video-process',
    processing: true,
    totalTried: 1,
    updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    input: { videoAssetId: 'video-asset-1' },
    ...over,
  })

  it('resets the stranded processing job with an attempt consumed, then queues the replacement', async () => {
    const { payload, update, queue } = stubWithJobs([staleVideoAsset()], [strandedJob()])
    const before = Date.now()
    await recoverStaleVideoJobs(payload, 60_000)
    const jobUpdate = update.mock.calls.find(
      (call) => (call[0] as Doc).collection === 'payload-jobs',
    )
    expect(jobUpdate).toBeTruthy()
    const data = (jobUpdate![0] as Doc).data as Doc
    expect(data.processing).toBe(false)
    expect(data.totalTried).toBe(2)
    expect(new Date(String(data.waitUntil)).getTime()).toBeGreaterThanOrEqual(before + 2_000)
    expect(queue).toHaveBeenCalledTimes(1)
  })

  it('marks a stranded job at budget hasError and queues no replacement for that claim', async () => {
    const { payload, update, queue } = stubWithJobs(
      [staleVideoAsset()],
      [strandedJob({ totalTried: 4 })],
    )
    await recoverStaleVideoJobs(payload, 60_000)
    const jobUpdate = update.mock.calls.find(
      (call) => (call[0] as Doc).collection === 'payload-jobs',
    )
    const data = (jobUpdate![0] as Doc).data as Doc
    expect(data.processing).toBe(false)
    expect(data.hasError).toBe(true)
    expect((data.error as Doc).name).toBe('StaleClaimRecoveryExhausted')
    expect(queue).not.toHaveBeenCalled()
  })

  it('leaves a live processing job younger than the threshold untouched', async () => {
    // The reconciler's find is server-filtered by updatedAt; emulate the
    // filter outcome: a young claim never reaches the reset loop.
    const young = strandedJob({ updatedAt: new Date().toISOString() })
    const { payload, find, update, queue } = stubWithJobs([staleVideoAsset()], [])
    // Re-run with a find that honours the threshold like Postgres does.
    ;(find as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: Record<string, unknown>) => {
        if (args.collection !== 'payload-jobs') return { docs: [staleVideoAsset()] }
        const where = JSON.stringify(args.where)
        expect(where).toContain('video-process')
        expect(where).toContain('"processing":{"equals":true}')
        const cutoff = Date.now() - 60_000
        return {
          docs: [young].filter((job) => new Date(String(job.updatedAt)).getTime() <= cutoff),
        }
      },
    )
    await recoverStaleVideoJobs(payload, 60_000)
    const jobUpdates = update.mock.calls.filter(
      (call) => (call[0] as Doc).collection === 'payload-jobs',
    )
    expect(jobUpdates).toHaveLength(0)
    expect(queue).toHaveBeenCalledTimes(1)
  })
})
