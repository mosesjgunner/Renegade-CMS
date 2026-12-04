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
    // Forced requeue uses a fresh idempotency key so it is not deduped
    // against the dead worker's claim.
    expect(String((queuedArgs.input as Doc).idempotencyKey)).toContain(':regen:')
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
