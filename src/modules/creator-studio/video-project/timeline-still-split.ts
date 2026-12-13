import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

type Sequence = VideoTimelineView['sequences'][number]
type Clip = Sequence['tracks'][number]['clips'][number]
export type VideoStillSplit = Readonly<{
  type: 'clip.split'
  payload: Readonly<{ clipId: string; atFrame: number; rightClipId: string }>
}>
export type VideoStillJoin = Readonly<{
  type: 'clip.join'
  payload: Readonly<{ leftClipId: string; rightClipId: string }>
}>

type StillEdit = VideoStillSplit | VideoStillJoin
type EditResult =
  | { ok: true; document: VideoTimelineView; inverse: StillEdit }
  | { ok: false; reason: 'invalid-placement' | 'unsupported-clip' }

const plainKeys = ['id', 'timelineStartFrame', 'durationFrames', 'mediaRef']

function stillSource(project: VideoTimelineView, sequence: Sequence, clip: Clip) {
  const source = clip.mediaRef
  if (
    !source ||
    Object.keys(clip).some((key) => !plainKeys.includes(key)) ||
    source.sourceOutFrame - source.sourceInFrame !== clip.durationFrames ||
    sequence.transitions?.some(
      ({ leftClipId, rightClipId }) => leftClipId === clip.id || rightClipId === clip.id,
    )
  )
    return
  const media = project.media.find(({ mediaId }) => mediaId === source.mediaId)
  return media && 'kind' in media && media.kind === 'image' ? source : undefined
}

/** Deliverable 08 §3.6, static picture only. Keep the placed and source
 * ranges continuous; more complex splits must update the related data too.
 */
export function applyVideoStillCut(
  project: VideoTimelineView,
  sequenceId: string,
  operation: StillEdit,
): EditResult {
  const invalid = { ok: false, reason: 'invalid-placement' } as const
  const unsupported = { ok: false, reason: 'unsupported-clip' } as const
  if (inspectVideoTimeline(project).issues.length) return invalid
  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  const leftId =
    operation.type === 'clip.split' ? operation.payload.clipId : operation.payload.leftClipId
  const track = sequence?.tracks.find(({ clips }) => clips.some(({ id }) => id === leftId))
  if (!sequence || !track || track.kind !== 'video' || track.locked) return unsupported
  const index = track.clips.findIndex(({ id }) => id === leftId)
  const original = track.clips[index]
  const source = stillSource(project, sequence, original)
  if (!source) return unsupported

  const clips = [...track.clips]
  let inverse: StillEdit
  if (operation.type === 'clip.split') {
    const { atFrame, rightClipId } = operation.payload
    if (
      !Number.isSafeInteger(atFrame) ||
      atFrame <= original.timelineStartFrame ||
      atFrame >= original.timelineStartFrame + original.durationFrames ||
      !rightClipId ||
      sequence.tracks.some(({ clips }) => clips.some(({ id }) => id === rightClipId))
    )
      return invalid
    const leftLength = atFrame - original.timelineStartFrame
    const boundary = source.sourceInFrame + leftLength
    const left = {
      ...original,
      durationFrames: leftLength,
      mediaRef: { ...source, sourceOutFrame: boundary },
    }
    const right = {
      ...original,
      id: rightClipId,
      timelineStartFrame: atFrame,
      durationFrames: original.durationFrames - leftLength,
      mediaRef: { ...source, sourceInFrame: boundary },
    }
    clips.splice(index, 1, left, right)
    inverse = { type: 'clip.join', payload: { leftClipId: leftId, rightClipId } }
  } else {
    const right = clips[index + 1]
    if (!right || right.id !== operation.payload.rightClipId) return invalid
    const nextSource = stillSource(project, sequence, right)
    if (
      !nextSource ||
      source.mediaId !== nextSource.mediaId ||
      source.sourceOutFrame !== nextSource.sourceInFrame ||
      original.timelineStartFrame + original.durationFrames !== right.timelineStartFrame
    )
      return invalid
    clips.splice(index, 2, {
      ...original,
      durationFrames: original.durationFrames + right.durationFrames,
      mediaRef: { ...source, sourceOutFrame: nextSource.sourceOutFrame },
    })
    inverse = {
      type: 'clip.split',
      payload: { clipId: leftId, atFrame: right.timelineStartFrame, rightClipId: right.id },
    }
  }
  const document = {
    ...project,
    sequences: project.sequences.map((item) =>
      item === sequence
        ? {
            ...item,
            tracks: item.tracks.map((lane) => (lane === track ? { ...lane, clips } : lane)),
          }
        : item,
    ),
  }
  return inspectVideoTimeline(document).issues.length ? invalid : { ok: true, document, inverse }
}
