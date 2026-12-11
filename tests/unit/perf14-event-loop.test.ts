import { describe, expect, it } from 'vitest'

import { eventLoopSnapshot, resetEventLoopStats } from '../../src/modules/core/event-loop'

describe('PERF-14 event-loop delay instrumentation', () => {
  it('reports a well-formed snapshot with ordered percentiles', async () => {
    // The histogram needs its first sample before a reading exists;
    // poll briefly rather than assuming one has landed.
    let snapshot = eventLoopSnapshot()
    for (let i = 0; i < 50 && !snapshot.available; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      snapshot = eventLoopSnapshot()
    }
    expect(snapshot.available).toBe(true)
    for (const value of [
      snapshot.meanMs,
      snapshot.p50Ms,
      snapshot.p95Ms,
      snapshot.p99Ms,
      snapshot.maxMs,
    ]) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
    }
    expect(snapshot.p99Ms).toBeGreaterThanOrEqual(snapshot.p50Ms)
    expect(snapshot.maxMs).toBeGreaterThanOrEqual(snapshot.p99Ms)
  })

  it('observes a real stall: a synchronous block shows up in maxMs', async () => {
    resetEventLoopStats()
    // Let the histogram collect a quiet baseline first.
    await new Promise((resolve) => setTimeout(resolve, 60))
    const quiet = eventLoopSnapshot()
    // Block the loop well past the 20 ms sampling resolution.
    const until = Date.now() + 80
    while (Date.now() < until) {
      // Deliberate busy-wait: the stall under measurement.
    }
    await new Promise((resolve) => setTimeout(resolve, 60))
    const stalled = eventLoopSnapshot()
    expect(stalled.maxMs).toBeGreaterThan(40)
    expect(stalled.maxMs).toBeGreaterThan(quiet.maxMs)
  })
})
