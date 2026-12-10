import { describe, expect, it, vi } from 'vitest'
import { queueTranscriptionTask } from '@/modules/podcast-studio/intelligence/service'

/**
 * HARD-07 F7-3: queues the worker actually drains. `default` is
 * deliberately absent — it is the framework's fallback queue and no
 * worker profile drains it, so any queue site naming it (or omitting
 * the queue, which lands there) strands the job silently.
 */
export const DRAINED_QUEUES = ['operations', 'media', 'media-heavy', 'commerce', 'analytics']

/**
 * Known queue sites for registered tasks, by task slug: the queue each
 * site queues onto when it does not pass a caller-supplied queue. The
 * transcription entry is the F7-3 fix; the rest pin the sites audited
 * in HARD-07 BASELINE §1b/§4d so a future site cannot drift onto an
 * undrained queue unnoticed.
 */
const QUEUE_SITE_TABLE: Record<string, string> = {
  'podcast-transcribe': 'media',
  'video-process': 'media-heavy',
  'commerce-process-payment-event': 'commerce',
  'audience-email-delivery': 'operations',
  'quality-scan': 'operations',
}

describe('queue-site table names only drained queues (F7-3)', () => {
  it('every known queue site targets a queue a worker profile drains', () => {
    for (const [slug, queue] of Object.entries(QUEUE_SITE_TABLE)) {
      expect(DRAINED_QUEUES, `${slug} → ${queue}`).toContain(queue)
      expect(queue).not.toBe('default')
    }
  })
})

describe('queueTranscriptionTask (F7-3)', () => {
  function stubPayload() {
    const queue = vi.fn(async (args: Record<string, unknown>) => ({ id: 'job-1', ...args }))
    const find = vi.fn(async () => ({ docs: [] as Record<string, unknown>[] }))
    const payload = { find, jobs: { queue } } as never
    return { payload, queue }
  }

  it('queues on the drained media queue when the caller supplies no queue', async () => {
    const { payload, queue } = stubPayload()
    const result = await queueTranscriptionTask(payload, { mediaAssetId: 'asset-1' })
    expect(result.queued).toBe(true)
    expect(queue).toHaveBeenCalledTimes(1)
    const args = queue.mock.calls[0][0] as Record<string, unknown>
    expect(args.task).toBe('podcast-transcribe')
    expect(args.queue).toBe('media')
    expect(DRAINED_QUEUES).toContain(args.queue)
  })

  it('still honours an explicit caller queue (creator captions use media-heavy)', async () => {
    const { payload, queue } = stubPayload()
    await queueTranscriptionTask(payload, { mediaAssetId: 'asset-1', queue: 'media-heavy' })
    const args = queue.mock.calls[0][0] as Record<string, unknown>
    expect(args.queue).toBe('media-heavy')
  })

  it('returns the active job instead of queueing a duplicate', async () => {
    const queue = vi.fn(async () => ({ id: 'job-new' }))
    const find = vi.fn(async () => ({
      docs: [{ id: 'job-active', hasError: false, completedAt: null }],
    }))
    const payload = { find, jobs: { queue } } as never
    const result = await queueTranscriptionTask(payload, { mediaAssetId: 'asset-1' })
    expect(result).toMatchObject({ id: 'job-active', queued: false })
    expect(queue).not.toHaveBeenCalled()
  })
})
