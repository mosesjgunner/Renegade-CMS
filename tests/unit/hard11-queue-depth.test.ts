import { describe, expect, it } from 'vitest'

import {
  assessQueueDepths,
  parseQueueDepthRows,
  QUEUE_DEPTH_NEAR_CAP_FRACTION,
} from '../../src/modules/operations/job-admission'

describe('HARD-11 queue depth assessment', () => {
  it('judges pending depth against the same caps the admission hook enforces', () => {
    const assessed = assessQueueDepths(
      [
        { queue: 'media', pending: 4_999 },
        { queue: 'operations', pending: 100 },
        { queue: 'analytics', pending: 800 },
      ],
      { NODE_ENV: 'test' },
    )
    expect(assessed).toEqual([
      { queue: 'analytics', pending: 800, cap: 1_000, nearCap: true },
      { queue: 'media', pending: 4_999, cap: 5_000, nearCap: true },
      { queue: 'operations', pending: 100, cap: 20_000, nearCap: false },
    ])
  })

  it('flags near-cap exactly at the threshold fraction of the cap', () => {
    const cap = 1_000
    const threshold = Math.ceil(cap * QUEUE_DEPTH_NEAR_CAP_FRACTION)
    expect(
      assessQueueDepths([{ queue: 'analytics', pending: threshold }], { NODE_ENV: 'test' })[0]
        ?.nearCap,
    ).toBe(true)
    expect(
      assessQueueDepths([{ queue: 'analytics', pending: threshold - 1 }], { NODE_ENV: 'test' })[0]
        ?.nearCap,
    ).toBe(false)
  })

  it('honours the same per-queue env overrides as admission', () => {
    const assessed = assessQueueDepths([{ queue: 'media', pending: 10 }], {
      NODE_ENV: 'test',
      JOBS_QUEUE_CAP_MEDIA: '12',
    })
    expect(assessed[0]).toMatchObject({ cap: 12, nearCap: true })
  })

  it('falls back to the default cap for an unknown queue', () => {
    const assessed = assessQueueDepths([{ queue: 'something-new', pending: 0 }], {
      NODE_ENV: 'test',
    })
    expect(assessed[0]?.cap).toBe(100)
    expect(assessed[0]?.nearCap).toBe(false)
  })

  it('parses psql queue|pending rows and skips anything else', () => {
    expect(parseQueueDepthRows('media|42\noperations|7\n')).toEqual([
      { queue: 'media', pending: 42 },
      { queue: 'operations', pending: 7 },
    ])
    expect(parseQueueDepthRows('garbage\nmedia-heavy|3\r\n|9\nmedia|\n')).toEqual([
      { queue: 'media-heavy', pending: 3 },
    ])
    expect(parseQueueDepthRows('')).toEqual([])
  })
})
