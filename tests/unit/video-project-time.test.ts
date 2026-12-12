import { describe, expect, it } from 'vitest'
import {
  audioSampleToFrameBoundary,
  divideRoundHalfEven,
  frameBoundaryToAudioSample,
} from '../../src/modules/creator-studio/video-project/time'

describe('VideoProject v2 integer time', () => {
  it('rounds half to even symmetrically, including negative timeline offsets', () => {
    expect([1n, 3n, 5n, 7n, -1n, -3n, -5n, -7n].map((n) => divideRoundHalfEven(n, 2n))).toEqual([
      0n,
      2n,
      2n,
      4n,
      0n,
      -2n,
      -2n,
      -4n,
    ])
    expect(divideRoundHalfEven(4n, 3n)).toBe(1n)
    expect(divideRoundHalfEven(5n, 3n)).toBe(2n)
    expect(() => divideRoundHalfEven(1n, 0n)).toThrow(RangeError)
  })

  it('converts precise rational frame boundaries to 48 kHz samples and back', () => {
    const rate = { numerator: 30_000n, denominator: 1_001n }
    const frames = [0n, 1n, 2n, 3n, 30_000n, 216_000n, 9_007_199_254_740_993n]
    const samples = frames.map((frame) => frameBoundaryToAudioSample(frame, rate))
    expect(samples.slice(0, 5)).toEqual([0n, 1602n, 3203n, 4805n, 48_048_000n])
    expect(samples.map((sample) => audioSampleToFrameBoundary(sample, rate))).toEqual(frames)
    expect(frameBoundaryToAudioSample(3n, { numerator: 25n, denominator: 1n })).toBe(5760n)
    expect(() => frameBoundaryToAudioSample(1n, { numerator: 0n, denominator: 1n })).toThrow(
      RangeError,
    )
  })

  it('keeps repeated edits on absolute boundaries without accumulating segment rounding', () => {
    const rate = { numerator: 30_000n, denominator: 1_001n }
    const lengths = Array.from({ length: 5 }, (_, index) => {
      const start = BigInt(index)
      return frameBoundaryToAudioSample(start + 1n, rate) - frameBoundaryToAudioSample(start, rate)
    })
    expect(lengths).toEqual([1602n, 1601n, 1602n, 1601n, 1602n])
    expect(lengths.reduce((sum, length) => sum + length, 0n)).toBe(
      frameBoundaryToAudioSample(5n, rate),
    )
  })
})
