import { describe, expect, it } from 'vitest'
import { createVfrSourceClock } from '../../src/modules/creator-studio/video-project/source-time'

describe('VideoProject v2 variable-frame-rate source clock', () => {
  it('resolves a half-open clip through real presentation intervals, not sequence-rate seconds', () => {
    const source = createVfrSourceClock([900n, 940n, 1060n, 1080n], 1180n)
    expect(source.frameCount).toBe(4)
    expect(source.range(0, 1)).toEqual({ startTick: 900n, endExclusiveTick: 940n })
    expect(source.range(1, 2)).toEqual({ startTick: 940n, endExclusiveTick: 1060n })
    expect(source.range(2, 4)).toEqual({ startTick: 1060n, endExclusiveTick: 1180n })
    expect(source.range(0, 4)).toEqual({ startTick: 900n, endExclusiveTick: 1180n })
  })

  it('keeps signed source origins and does not alias a mutable input array', () => {
    const ticks = [-20n, 0n, 40n]
    const source = createVfrSourceClock(ticks, 120n)
    ticks[0] = 50n
    expect(source.range(0, 1)).toEqual({ startTick: -20n, endExclusiveTick: 0n })
  })

  it('refuses missing or invalid boundaries instead of guessing clip duration', () => {
    expect(() => createVfrSourceClock([], 40n)).toThrow(RangeError)
    expect(() => createVfrSourceClock([0n, 0n], 40n)).toThrow(RangeError)
    expect(() => createVfrSourceClock([40n, 0n], 80n)).toThrow(RangeError)
    expect(() => createVfrSourceClock([0n, 40n], 40n)).toThrow(RangeError)
    const source = createVfrSourceClock([0n], 40n)
    for (const [start, end] of [
      [-1, 1],
      [0, 0],
      [0, 2],
      [0.5, 1],
      [0, Infinity],
    ]) {
      expect(() => source.range(start, end)).toThrow(RangeError)
    }
  })
})
