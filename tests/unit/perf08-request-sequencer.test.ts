import { describe, expect, it } from 'vitest'

import { createRequestSequencer } from '@/modules/admin/request-sequencer'

/**
 * PERF-08: latest-wins sequencing used by the Audience CRM loader,
 * the Telemetry dashboard loader and the Release detail loader so a
 * slower earlier response can never overwrite newer state.
 */
describe('PERF-08 request sequencer', () => {
  it('only the most recent token is latest', () => {
    const sequencer = createRequestSequencer()
    const first = sequencer.begin()
    expect(sequencer.isLatest(first)).toBe(true)
    const second = sequencer.begin()
    expect(sequencer.isLatest(first)).toBe(false)
    expect(sequencer.isLatest(second)).toBe(true)
  })

  it('an out-of-order resolution is rejected for the stale request', () => {
    const sequencer = createRequestSequencer()
    const applied: string[] = []
    const complete = (token: number, value: string) => {
      if (sequencer.isLatest(token)) applied.push(value)
    }
    const slowToken = sequencer.begin()
    const fastToken = sequencer.begin()
    // Newer request resolves first, then the stale one lands.
    complete(fastToken, 'newer')
    complete(slowToken, 'stale')
    expect(applied).toEqual(['newer'])
  })

  it('invalidate() rejects every outstanding token', () => {
    const sequencer = createRequestSequencer()
    const token = sequencer.begin()
    sequencer.invalidate()
    expect(sequencer.isLatest(token)).toBe(false)
    const next = sequencer.begin()
    expect(sequencer.isLatest(next)).toBe(true)
  })

  it('token 0 is never latest (no request begun)', () => {
    const sequencer = createRequestSequencer()
    expect(sequencer.isLatest(0)).toBe(false)
  })
})
