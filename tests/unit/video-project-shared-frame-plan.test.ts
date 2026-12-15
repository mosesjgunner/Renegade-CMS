import { describe, expect, it } from 'vitest'
import { buildFramePlan } from '../../src/modules/creator-studio/video-project/frame-plan'

const clip = (id: string, start: bigint, end: bigint, sourceIn: bigint) => ({
  id,
  mediaId: id,
  start,
  end,
  sourceIn,
  sourceFrames: 100n,
})

const make = (rate = { numerator: 30n, denominator: 1n }) =>
  buildFramePlan(rate, 40n, [
    { id: 'base', kind: 'picture', clips: [clip('A', 2n, 16n, 10n), clip('B', 16n, 30n, 20n)] },
    { id: 'inset', kind: 'picture', clips: [clip('C', 12n, 20n, 3n)] },
    { id: 'dialogue', kind: 'sound', clips: [clip('D', 2n, 30n, 11n)] },
    { id: 'music', kind: 'sound', clips: [clip('M', 12n, 20n, 2n)] },
  ])

describe('shared frame plan prototype', () => {
  it('returns ordered moving layers at the cut and no picture for gaps', () => {
    const plan = make()
    expect(plan.pictureAt(1n)).toEqual([])
    for (const [frame, ids, sourceFrames] of [
      [11n, ['A'], [19n]],
      [12n, ['A', 'C'], [20n, 3n]],
      [15n, ['A', 'C'], [23n, 6n]],
      [16n, ['B', 'C'], [20n, 7n]],
      [20n, ['B'], [24n]],
    ] as const) {
      expect(plan.pictureAt(frame).map((entry) => entry.clipId)).toEqual(ids)
      expect(plan.pictureAt(frame).map((entry) => entry.sourceFrame)).toEqual(sourceFrames)
    }
    expect(plan.pictureAt(30n)).toEqual([])
    expect(() => plan.pictureAt(40n)).toThrow(RangeError)
  })

  it('gives both sound lanes separate absolute timeline and source windows', () => {
    const plan = make()
    expect(plan.audioBetween(10n, 15n)).toEqual([
      {
        laneId: 'dialogue',
        clipId: 'D',
        mediaId: 'D',
        output: { start: 16000n, end: 24000n },
        source: { start: 30400n, end: 38400n },
      },
      {
        laneId: 'music',
        clipId: 'M',
        mediaId: 'M',
        output: { start: 19200n, end: 24000n },
        source: { start: 3200n, end: 8000n },
      },
    ])
    expect(plan.audioBetween(30n, 40n)).toEqual([])
  })

  it('keeps adjacent absolute audio boundaries exact at 30000/1001', () => {
    const plan = make({ numerator: 30_000n, denominator: 1001n })
    const left = plan.audioBetween(2n, 3n)[0]
    const right = plan.audioBetween(3n, 4n)[0]
    expect(left.output).toEqual({ start: 3203n, end: 4805n })
    expect(right.output).toEqual({ start: 4805n, end: 6406n })
    expect(left.source.end).toBe(right.source.start)
  })

  it('rejects overlaps within one lane and source overruns', () => {
    const different = (clips: ReturnType<typeof clip>[]) =>
      buildFramePlan({ numerator: 30n, denominator: 1n }, 40n, [
        { id: 'a', kind: 'picture', clips },
      ])
    expect(() => different([clip('a', 0n, 4n, 0n), clip('b', 3n, 6n, 0n)])).toThrow(RangeError)
    expect(() => different([clip('a', 0n, 4n, 97n)])).toThrow(RangeError)
  })
})
