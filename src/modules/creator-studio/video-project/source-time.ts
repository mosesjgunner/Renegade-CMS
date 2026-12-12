/**
 * The conform record supplies one presentation timestamp per decoded frame,
 * plus a separate exclusive boundary after the last frame. Timestamps are
 * integer ticks in the source stream's own time base, not sequence frames.
 */
export function createVfrSourceClock(
  presentationTicks: readonly bigint[],
  endExclusiveTick: bigint,
) {
  if (presentationTicks.length === 0) throw new RangeError('A source must contain a video frame.')
  const boundaries = [...presentationTicks, endExclusiveTick]
  for (let index = 1; index < boundaries.length; index++) {
    if (boundaries[index] <= boundaries[index - 1]) {
      throw new RangeError('Source frame boundaries must increase in presentation order.')
    }
  }

  return Object.freeze({
    frameCount: presentationTicks.length,
    range(startFrame: number, endFrameExclusive: number) {
      if (
        !Number.isSafeInteger(startFrame) ||
        !Number.isSafeInteger(endFrameExclusive) ||
        startFrame < 0 ||
        endFrameExclusive <= startFrame ||
        endFrameExclusive >= boundaries.length
      ) {
        throw new RangeError('The requested frame range is outside the source.')
      }
      return Object.freeze({
        startTick: boundaries[startFrame],
        endExclusiveTick: boundaries[endFrameExclusive],
      })
    },
  })
}
