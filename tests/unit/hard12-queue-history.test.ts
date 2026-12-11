import { describe, expect, it, vi } from 'vitest'
import {
  assessQueueHistory,
  parseQueueSampleRows,
  recordQueueDepthSamples,
  type QueueDepthSample,
} from '@/modules/operations/queue-history'

/**
 * HARD-12 / HC-111: queue-depth history assessment + sampler.
 * Caps come from JOBS_QUEUE_CAPS (media = 5000): near-cap at 80% = 4000.
 */
const NOW = new Date('2026-12-10T12:00:00.000Z')
const sample = (minutesAgo: number, pending: number, queue = 'media'): QueueDepthSample => ({
  sampledAt: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
  queue,
  pending,
  cap: 5000,
})

describe('assessQueueHistory', () => {
  it('reports none for a quiet queue', () => {
    const [row] = assessQueueHistory([sample(0, 12), sample(5, 9)], NOW, {})
    expect(row.alert).toBe('none')
    expect(row.latestPending).toBe(12)
    expect(row.maxPendingLastHour).toBe(12)
  })

  it('flags near-cap on the latest sample only', () => {
    const [row] = assessQueueHistory([sample(10, 20), sample(5, 30), sample(0, 4200)], NOW, {})
    expect(row.alert).toBe('near-cap')
    expect(row.nearCap).toBe(true)
  })

  it('flags sustained near-cap across the last three samples', () => {
    const [row] = assessQueueHistory([sample(10, 4100), sample(5, 4500), sample(0, 4300)], NOW, {})
    expect(row.alert).toBe('sustained-near-cap')
  })

  it('flags at-cap above every other state', () => {
    const [row] = assessQueueHistory([sample(10, 4600), sample(5, 4800), sample(0, 5000)], NOW, {})
    expect(row.alert).toBe('at-cap')
  })

  it('windows the maxima by hour and day', () => {
    const [row] = assessQueueHistory(
      [sample(60 * 26, 4900), sample(90, 4600), sample(30, 100), sample(0, 50)],
      NOW,
      {},
    )
    expect(row.maxPendingLastHour).toBe(100)
    expect(row.maxPendingLastDay).toBe(4600)
    expect(row.sampleCount).toBe(4)
  })

  it('parses psql sample rows and ignores noise', () => {
    const rows = parseQueueSampleRows(
      '2026-12-10T11:55:00.000Z|media|42|5000\nnot a row\n2026-12-10T12:00:00.000Z|operations|3|20000\n',
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ queue: 'media', pending: 42, cap: 5000 })
  })
})

describe('recordQueueDepthSamples', () => {
  it('records one sample per queue and prunes past the window', async () => {
    const create = vi.fn(async () => ({}))
    const find = vi.fn(async () => ({ docs: [] }))
    const payload = {
      collections: { 'operations-queue-samples': {} },
      db: {
        pool: {
          query: vi.fn(async () => ({
            rows: [
              { queue: 'media', pending: '42' },
              { queue: 'operations', pending: '1' },
            ],
          })),
        },
      },
      create,
      find,
      delete: vi.fn(async () => ({})),
    }
    const result = await recordQueueDepthSamples(payload as never, NOW, process.env)
    expect(result.sampled).toHaveLength(2)
    expect(result.sampled[0]).toMatchObject({ queue: 'media', pending: 42 })
    expect(create).toHaveBeenCalledTimes(2)
    expect(result.pruned).toBe(0)
  })

  it('is a no-op before the samples collection is registered', async () => {
    const payload = { collections: {}, db: { pool: { query: vi.fn() } } }
    const result = await recordQueueDepthSamples(payload as never, NOW, process.env)
    expect(result).toEqual({ sampled: [], pruned: 0 })
  })
})
