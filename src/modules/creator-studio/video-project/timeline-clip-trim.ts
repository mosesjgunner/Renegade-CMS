import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'
import type { PictureTiming } from './timeline-clip-slip'

export type VideoClipTrim = Readonly<{
  type: 'clip.trim'
  payload: Readonly<{
    clipId: string
    edge: 'head' | 'tail'
    deltaFrames: number
    mode: 'trim'
  }>
}>

type TrimResult =
  | { ok: true; document: VideoTimelineView; inverse: VideoClipTrim }
  | {
      ok: false
      reason:
        | 'invalid-placement'
        | 'compound-edit-required'
        | 'unsupported-source'
        | 'insufficient-handles'
    }

/** Deliverable 08 §3.1: ordinary trim on a verified silent, 1× CFR picture.
 * Linked, animated, ripple and transition edits need a separate compound op.
 */
export function applyVideoClipTrim(
  project: VideoTimelineView,
  sequenceId: string,
  operation: VideoClipTrim,
  timing: PictureTiming | undefined,
): TrimResult {
  const baseline = inspectVideoTimeline(project)
  if (baseline.issues.length) return { ok: false, reason: 'invalid-placement' }
  const { clipId, edge, deltaFrames, mode } = operation.payload
  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  const track = sequence?.tracks.find(({ clips }) => clips.some(({ id }) => id === clipId))
  const clip = track?.clips.find(({ id }) => id === clipId)
  if (!sequence || !track || !clip || track.locked || !Number.isSafeInteger(deltaFrames))
    return { ok: false, reason: 'invalid-placement' }
  if (
    mode !== 'trim' ||
    (edge !== 'head' && edge !== 'tail') ||
    Object.keys(clip).some(
      (key) => !['id', 'name', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
    ) ||
    sequence.transitions?.some(
      ({ leftClipId, rightClipId }) => leftClipId === clipId || rightClipId === clipId,
    ) ||
    project.sequences.some(({ tracks }) =>
      tracks.some(({ clips }) =>
        clips.some(({ sequenceRef }) => sequenceRef?.sequenceId === sequenceId),
      ),
    )
  )
    return { ok: false, reason: 'compound-edit-required' }
  const source = clip.mediaRef
  const limit = project.media.find(({ mediaId }) => mediaId === source?.mediaId)?.durationFrames
  if (
    track.kind !== 'video' ||
    !source ||
    timing?.basis !== 'cfr-silent-unit-speed' ||
    timing.clipId !== clipId ||
    timing.mediaId !== source.mediaId ||
    timing.rate.num !== sequence.rate.num ||
    timing.rate.den !== sequence.rate.den ||
    !Number.isSafeInteger(timing.frameCount) ||
    timing.frameCount <= 0 ||
    limit !== timing.frameCount ||
    source.sourceOutFrame - source.sourceInFrame !== clip.durationFrames
  )
    return { ok: false, reason: 'unsupported-source' }

  const head = edge === 'head'
  const sourceInFrame = source.sourceInFrame + (head ? deltaFrames : 0)
  const sourceOutFrame = source.sourceOutFrame + (head ? 0 : deltaFrames)
  const durationFrames = sourceOutFrame - sourceInFrame
  const timelineStartFrame = clip.timelineStartFrame + (head ? deltaFrames : 0)
  if (
    ![
      sourceInFrame,
      sourceOutFrame,
      durationFrames,
      timelineStartFrame,
      timelineStartFrame + durationFrames,
    ].every(Number.isSafeInteger) ||
    sourceInFrame < 0 ||
    sourceOutFrame > limit ||
    durationFrames < 1 ||
    timelineStartFrame < 0
  )
    return { ok: false, reason: 'insufficient-handles' }

  const inverse: VideoClipTrim = {
    type: 'clip.trim',
    payload: { clipId, edge, deltaFrames: deltaFrames === 0 ? 0 : -deltaFrames, mode },
  }
  if (deltaFrames === 0) return { ok: true, document: project, inverse }
  const changed = {
    ...clip,
    timelineStartFrame,
    durationFrames,
    mediaRef: { ...source, sourceInFrame, sourceOutFrame },
  }
  const tracks = sequence.tracks.map((lane) =>
    lane === track
      ? { ...lane, clips: lane.clips.map((item) => (item === clip ? changed : item)) }
      : lane,
  )
  const end = tracks.reduce(
    (latest, lane) =>
      lane.clips.reduce(
        (current, item) => Math.max(current, item.timelineStartFrame + item.durationFrames),
        latest,
      ),
    0,
  )
  if (end !== baseline.durations.get(sequenceId) && sequence.markers?.length)
    return { ok: false, reason: 'compound-edit-required' }
  const document = {
    ...project,
    sequences: project.sequences.map((item) =>
      item === sequence
        ? {
            ...sequence,
            tracks,
            ...(sequence.durationFrames === undefined ? {} : { durationFrames: end }),
          }
        : item,
    ),
  }
  if (inspectVideoTimeline(document).issues.length)
    return { ok: false, reason: 'invalid-placement' }
  return { ok: true, document, inverse }
}
