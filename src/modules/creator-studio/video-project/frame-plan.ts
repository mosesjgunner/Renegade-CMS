// A sparse frame and sample clock. Callers provide already-qualified, unit-speed lanes.
import { frameBoundaryToAudioSample, type RationalFrameRate } from './time'

type Clip = Readonly<{
  id: string
  mediaId: string
  start: bigint
  end: bigint
  sourceIn: bigint
  sourceFrames: bigint
}>
export type FramePlanLane = Readonly<{
  id: string
  kind: 'picture' | 'sound'
  clips: readonly Clip[]
}>
const audioRange = (start: bigint, end: bigint, rate: RationalFrameRate) => ({
  start: frameBoundaryToAudioSample(start, rate),
  end: frameBoundaryToAudioSample(end, rate),
})

export function buildFramePlan(
  rate: RationalFrameRate,
  duration: bigint,
  input: readonly FramePlanLane[],
) {
  if (duration <= 0n) throw new RangeError('Expected a nonempty sequence')
  const clock = { ...rate }
  frameBoundaryToAudioSample(0n, clock)
  const lanes = input.map((lane) => ({ ...lane, clips: lane.clips.map((clip) => ({ ...clip })) }))
  const laneIds = new Set<string>()
  const clipIds = new Set<string>()
  for (const { id, clips } of lanes) {
    if (laneIds.has(id)) throw new RangeError('Duplicate lane')
    laneIds.add(id)
    let previousEnd = 0n
    for (const clip of clips) {
      const { start, end, sourceIn, sourceFrames } = clip
      if (
        clipIds.has(clip.id) ||
        start < previousEnd ||
        start >= end ||
        end > duration ||
        sourceIn < 0n ||
        sourceIn + end - start > sourceFrames
      ) {
        throw new RangeError('Invalid clip placement or source range')
      }
      clipIds.add(clip.id)
      previousEnd = end
    }
  }

  function pictureAt(frame: bigint) {
    if (frame < 0n || frame >= duration) throw new RangeError('Frame is outside sequence')
    return lanes.flatMap(({ kind, id: laneId, clips }) => {
      if (kind !== 'picture') return []
      let lo = 0
      let hi = clips.length
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2)
        if (clips[mid].end <= frame) lo = mid + 1
        else hi = mid
      }
      const clip = clips[lo]
      if (!clip || frame < clip.start) return []
      const { id: clipId, mediaId } = clip
      return [{ laneId, clipId, mediaId, sourceFrame: clip.sourceIn + frame - clip.start }]
    })
  }

  function audioBetween(start: bigint, end: bigint) {
    if (start < 0n || start >= end || end > duration) throw new RangeError('Invalid audio window')
    return lanes.flatMap(({ kind, id: laneId, clips }) => {
      if (kind !== 'sound') return []
      return clips.flatMap((clip) => {
        const first = clip.start > start ? clip.start : start
        const last = clip.end < end ? clip.end : end
        if (first >= last) return []
        const sourceFirst = clip.sourceIn + first - clip.start
        const sourceLast = sourceFirst + last - first
        return [
          {
            laneId,
            clipId: clip.id,
            mediaId: clip.mediaId,
            output: audioRange(first, last, clock),
            source: audioRange(sourceFirst, sourceLast, clock),
          },
        ]
      })
    })
  }
  function pictureSpans(laneId: string) {
    const lane = lanes.find(({ kind, id }) => kind === 'picture' && id === laneId)
    return lane?.clips.map((clip) => ({ ...clip })) ?? []
  }
  return { pictureAt, pictureSpans, audioBetween }
}
