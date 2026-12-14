import { frameBoundaryToAudioSample } from './time'

/** P1 L2 timeline view (deliverable 07 §12). This is not the full L1 file schema. */
type VideoFrameRate = Readonly<{ num: number; den: number }>
type FrameRange = Readonly<{ sourceInFrame: number; sourceOutFrame: number }>
type VideoTimelineClip = Readonly<{
  id: string
  timelineStartFrame: number
  durationFrames: number
  linkedGroupId?: string
  groupId?: string
  speed?: unknown
  mediaRef?: FrameRange & { mediaId: string }
  sequenceRef?: FrameRange & { sequenceId: string }
  audio?: Readonly<{
    fadeInFrames?: number
    fadeOutFrames?: number
    fadeInSamples?: number
    fadeOutSamples?: number
  }>
}>
type VideoTimelineSequence = Readonly<{
  id: string
  rate: VideoFrameRate
  durationFrames?: number
  tracks: readonly Readonly<{
    id: string
    kind?: string
    locked?: boolean
    clips: readonly VideoTimelineClip[]
  }>[]
  transitions?: readonly Readonly<{ leftClipId: string; rightClipId: string }>[]
  markers?: readonly Readonly<{
    id?: string
    kind?: string
    title?: string
    startFrame: number
    durationFrames?: number
  }>[]
}>
export type VideoTimelineView = Readonly<{
  activeSequenceId: string
  sequences: readonly VideoTimelineSequence[]
  media: readonly Readonly<{ mediaId: string; durationFrames?: number }>[]
}>

export const MAX_VIDEO_SEQUENCE_NESTING = 8

type InvariantCode =
  | 'duplicate-id'
  | 'active-sequence'
  | 'sequence-rate'
  | 'clip-frame-range'
  | 'track-order'
  | 'track-overlap'
  | 'sequence-duration'
  | 'fade-range'
  | 'source-reference'
  | 'source-range'
  | 'nested-cycle'
  | 'nested-depth'

export type VideoTimelineIssue = Readonly<{ code: InvariantCode; path: string }>

const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0
const positive = (value: number) => nonnegative(value) && value > 0

function isReducedRate({ num, den }: VideoFrameRate) {
  if (!positive(num) || !positive(den)) return false
  let a = BigInt(num)
  let b = BigInt(den)
  while (b !== 0n) [a, b] = [b, a % b]
  return a === 1n
}

function uniqueById<T>(
  items: readonly T[],
  id: (item: T) => string,
  onDuplicate: (index: number) => void,
) {
  const result = new Map<string, T>()
  for (const [index, item] of items.entries()) {
    const key = id(item)
    if (result.has(key)) onDuplicate(index)
    else result.set(key, item)
  }
  return result
}

function clipFadesFit(clip: VideoTimelineClip, rate: VideoFrameRate, end: number) {
  if (!clip.audio) return true
  const { fadeInFrames = 0, fadeOutFrames = 0, fadeInSamples, fadeOutSamples } = clip.audio
  if (![fadeInFrames, fadeOutFrames, fadeInSamples ?? 0, fadeOutSamples ?? 0].every(nonnegative))
    return false
  if (
    (fadeInSamples === undefined && fadeInFrames > clip.durationFrames) ||
    (fadeOutSamples === undefined && fadeOutFrames > clip.durationFrames)
  )
    return false
  const rational = { numerator: BigInt(rate.num), denominator: BigInt(rate.den) }
  const start = BigInt(clip.timelineStartFrame)
  const finish = BigInt(end)
  const toSample = (frame: bigint) => frameBoundaryToAudioSample(frame, rational)
  const span = toSample(finish) - toSample(start)
  const fadeIn =
    fadeInSamples === undefined
      ? toSample(start + BigInt(fadeInFrames)) - toSample(start)
      : BigInt(fadeInSamples)
  const fadeOut =
    fadeOutSamples === undefined
      ? toSample(finish) - toSample(finish - BigInt(fadeOutFrames))
      : BigInt(fadeOutSamples)
  return fadeIn + fadeOut <= span
}

/** Evaluate placement, source ranges and nesting without mutating a project.
 * Call after shape validation. Validating does not check assets against the DAM
 * or declare a project renderable; those are separate policy and render gates.
 */
export function inspectVideoTimeline(project: VideoTimelineView) {
  const issues: VideoTimelineIssue[] = []
  const bad = (code: InvariantCode, path: string) => issues.push({ code, path })
  const sequences = uniqueById(
    project.sequences,
    (s) => s.id,
    (i) => bad('duplicate-id', `sequences[${i}].id`),
  )
  const media = uniqueById(
    project.media,
    (m) => m.mediaId,
    (i) => bad('duplicate-id', `media[${i}].mediaId`),
  )
  if (!sequences.has(project.activeSequenceId)) bad('active-sequence', 'activeSequenceId')

  // Derive each duration independently of serialized caches before checking
  // any nested source range. Thus sequence order cannot change validity.
  const durations = new Map<string, number>()
  const edges = new Map<string, Set<string>>()
  for (const [si, sequence] of project.sequences.entries()) {
    const seqPath = `sequences[${si}]`
    const validRate = isReducedRate(sequence.rate)
    if (!validRate) bad('sequence-rate', `${seqPath}.rate`)
    let duration = 0
    const trackIds = new Set<string>()
    const clipIds = new Set<string>()
    for (const [ti, track] of sequence.tracks.entries()) {
      const trackPath = `${seqPath}.tracks[${ti}]`
      if (trackIds.has(track.id)) bad('duplicate-id', `${trackPath}.id`)
      trackIds.add(track.id)
      let lastStart = -1
      let lastEnd = 0
      for (const [ci, clip] of track.clips.entries()) {
        const clipPath = `${trackPath}.clips[${ci}]`
        if (clipIds.has(clip.id)) bad('duplicate-id', `${clipPath}.id`)
        clipIds.add(clip.id)
        const { timelineStartFrame: start, durationFrames } = clip
        const end = start + durationFrames
        if (!nonnegative(start) || !positive(durationFrames) || !nonnegative(end)) {
          bad('clip-frame-range', clipPath)
          continue
        }
        if (start < lastStart) bad('track-order', clipPath)
        else if (start < lastEnd) bad('track-overlap', clipPath)
        lastStart = start
        lastEnd = Math.max(lastEnd, end)
        duration = Math.max(duration, end)
        if (validRate && !clipFadesFit(clip, sequence.rate, end))
          bad('fade-range', `${clipPath}.audio`)
      }
    }
    if (sequence.durationFrames !== undefined && sequence.durationFrames !== duration)
      bad('sequence-duration', `${seqPath}.durationFrames`)
    durations.set(sequence.id, duration)
    edges.set(sequence.id, new Set())
  }

  const checkRange = (range: FrameRange, limit: number | undefined, path: string) => {
    if (
      !nonnegative(range.sourceInFrame) ||
      !positive(range.sourceOutFrame) ||
      range.sourceOutFrame <= range.sourceInFrame ||
      (limit !== undefined && (!nonnegative(limit) || range.sourceOutFrame > limit))
    )
      bad('source-range', path)
  }
  for (const [si, sequence] of project.sequences.entries()) {
    for (const [ti, track] of sequence.tracks.entries()) {
      for (const [ci, clip] of track.clips.entries()) {
        const path = `sequences[${si}].tracks[${ti}].clips[${ci}]`
        if (clip.mediaRef) {
          const ref = media.get(clip.mediaRef.mediaId)
          if (!ref) bad('source-reference', `${path}.mediaRef.mediaId`)
          else checkRange(clip.mediaRef, ref.durationFrames, `${path}.mediaRef`)
        }
        if (clip.sequenceRef) {
          const id = clip.sequenceRef.sequenceId
          if (!sequences.has(id)) bad('source-reference', `${path}.sequenceRef.sequenceId`)
          else {
            checkRange(clip.sequenceRef, durations.get(id), `${path}.sequenceRef`)
            edges.get(sequence.id)!.add(id)
          }
        }
      }
    }
  }

  // Walk the DAG from its leaves. This avoids a recursion limit as well as
  // revisiting an entire shared child for every place it is used.
  const parents = new Map<string, string[]>()
  const childrenLeft = new Map<string, number>()
  const depth = new Map<string, number>()
  const leaves: string[] = []
  for (const [id, children] of edges) {
    childrenLeft.set(id, children.size)
    if (!children.size) leaves.push(id)
    for (const child of children) {
      const list = parents.get(child) ?? []
      list.push(id)
      parents.set(child, list)
    }
  }
  let maxDepth = 0
  for (let i = 0; i < leaves.length; i++) {
    const child = leaves[i]
    const childDepth = depth.get(child) ?? 0
    maxDepth = Math.max(maxDepth, childDepth)
    for (const parent of parents.get(child) ?? []) {
      depth.set(parent, Math.max(depth.get(parent) ?? 0, childDepth + 1))
      const remaining = (childrenLeft.get(parent) ?? 0) - 1
      childrenLeft.set(parent, remaining)
      if (!remaining) leaves.push(parent)
    }
  }
  if (leaves.length !== edges.size) bad('nested-cycle', 'sequences')
  if (maxDepth > MAX_VIDEO_SEQUENCE_NESTING) bad('nested-depth', 'sequences')

  return { issues, durations }
}
