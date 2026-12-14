import { createVfrSourceClock } from './source-time'
import type { RationalFrameRate } from './time'

/** Deliverable 07 §3.3: nearest grid position (ties earlier), latest source wins collisions. */
export function createVfrConform(
  presentationTicks: readonly bigint[],
  endExclusiveTick: bigint,
  secondsPerTick: RationalFrameRate,
  targetRate: RationalFrameRate,
  maxOutputFrames: number,
) {
  const clock = createVfrSourceClock(presentationTicks, endExclusiveTick)
  if (
    secondsPerTick.numerator <= 0n ||
    secondsPerTick.denominator <= 0n ||
    targetRate.numerator <= 0n ||
    targetRate.denominator <= 0n ||
    !Number.isSafeInteger(maxOutputFrames) ||
    maxOutputFrames < 1
  )
    throw new RangeError('Conform requires positive clocks and a frame budget.')
  const { startTick } = clock.range(0, clock.frameCount)
  const num = secondsPerTick.numerator * targetRate.numerator
  const den = secondsPerTick.denominator * targetRate.denominator
  // Include every target interval that starts before the measured exclusive end.
  const count = ((endExclusiveTick - startTick) * num + den - 1n) / den
  if (count > BigInt(maxOutputFrames)) throw new RangeError('Conform exceeds its frame budget.')
  const frameCount = Number(count)
  const chosen = new Map<number, number>()
  presentationTicks.forEach((tick, index) => {
    const position = (tick - startTick) * num
    const base = position / den
    const assigned = base + (2n * (position % den) > den ? 1n : 0n)
    // The final partial interval has no following output frame.
    chosen.set(assigned >= count ? frameCount - 1 : Number(assigned), index)
  })
  let held = 0
  const sourceFrameByOutput = Object.freeze(
    Array.from({ length: frameCount }, (_, index) => (held = chosen.get(index) ?? held)),
  )
  return Object.freeze({
    frameCount,
    sourceFrameByOutput,
    range(startFrame: number, endFrameExclusive: number) {
      if (
        !Number.isSafeInteger(startFrame) ||
        !Number.isSafeInteger(endFrameExclusive) ||
        startFrame < 0 ||
        endFrameExclusive <= startFrame ||
        endFrameExclusive > frameCount
      )
        throw new RangeError('The requested frame range is outside the conform.')
      return Object.freeze(sourceFrameByOutput.slice(startFrame, endFrameExclusive))
    },
  })
}
