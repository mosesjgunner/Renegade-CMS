import { describe, expect, it } from 'vitest'
import { compilePipFrameClock } from '@/modules/creator-studio/video-project/pip-frame-clock'

const base = {
  assetId: 'base',
  checksum: 'base-checksum',
  sourceFrames: 50,
  sourceWidth: 160,
  sourceHeight: 96,
  from: 4,
  to: 28,
  start: 0,
  duration: 24,
}
const inset = {
  assetId: 'inset',
  checksum: 'inset-checksum',
  sourceFrames: 30,
  sourceWidth: 80,
  sourceHeight: 48,
  from: 3,
  to: 15,
  start: 5,
  duration: 12,
  rect: { x: 96, y: 16, width: 40, height: 24 },
}
const layout = { frames: 24, width: 160, height: 96, base, inset }
describe('PIP shared frame clock', () => {
  it('uses the worker spans for exact half-open browser source selection', () => {
    const plan = compilePipFrameClock(layout)
    expect(plan.base).toEqual({ assetId: 'base', from: 4, to: 28, start: 0, end: 24 })
    expect(plan.inset).toEqual({ assetId: 'inset', from: 3, to: 15, start: 5, end: 17 })
    expect(plan.at(4)).toEqual({ base: 8, inset: undefined })
    expect(plan.at(5)).toEqual({ base: 9, inset: 3 })
    expect(plan.at(16)).toEqual({ base: 20, inset: 14 })
    expect(plan.at(17)).toEqual({ base: 21, inset: undefined })
  })
  it('refuses an unqualified span instead of exposing a partly visible frame', () => {
    expect(() => compilePipFrameClock({ ...layout, inset: { ...inset, to: 16 } })).toThrow(
      RangeError,
    )
    expect(() =>
      compilePipFrameClock({ ...layout, inset: { ...inset, sourceFrames: 14 } }),
    ).toThrow(RangeError)
    expect(() => compilePipFrameClock(layout).at(24)).toThrow(RangeError)
  })
})
