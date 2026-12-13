import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

type Selection = Readonly<{ sequenceId: string; markerId: string }>

export type VideoPointMarkerMove = Readonly<{
  type: 'marker.move'
  payload: Selection & Readonly<{ toFrame: number }>
}>

export type VideoPointMarkerUpdate = Readonly<{
  type: 'marker.update'
  // null removes the property; an empty string is a distinct stored title.
  payload: Selection & Readonly<{ title: string | null }>
}>

type EditResult<Operation> =
  | { ok: true; document: VideoTimelineView; inverse: Operation }
  | { ok: false }

function inSequence(frame: number, duration: number) {
  return (
    Number.isSafeInteger(frame) && frame >= 0 && (duration === 0 ? frame === 0 : frame < duration)
  )
}

function pointMarkerIn(project: VideoTimelineView, { sequenceId, markerId }: Selection) {
  const { issues, durations } = inspectVideoTimeline(project)
  const duration = durations.get(sequenceId)
  if (issues.length || duration === undefined) return
  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  const markers = sequence?.markers
  if (!sequence || !markers) return
  const matches = markers.filter(({ id }) => id === markerId)
  const [marker] = matches
  if (
    matches.length !== 1 ||
    (marker.kind !== undefined && marker.kind !== 'marker') ||
    (marker.durationFrames !== undefined && marker.durationFrames !== 0) ||
    !inSequence(marker.startFrame, duration)
  )
    return

  return {
    marker,
    duration,
    replace: (updated: typeof marker): VideoTimelineView => ({
      ...project,
      sequences: project.sequences.map((item) =>
        item === sequence
          ? { ...item, markers: markers.map((value) => (value === marker ? updated : value)) }
          : item,
      ),
    }),
  }
}

/** Ordinary sequence point markers only. Keep marker order and unrelated fields. */
export function applyVideoPointMarkerMove(
  project: VideoTimelineView,
  operation: VideoPointMarkerMove,
): EditResult<VideoPointMarkerMove> {
  const { toFrame, ...selection } = operation.payload
  const target = pointMarkerIn(project, selection)
  if (!target || !inSequence(toFrame, target.duration)) return { ok: false }
  const { marker, replace } = target
  const inverse: VideoPointMarkerMove = {
    type: 'marker.move',
    payload: { ...selection, toFrame: marker.startFrame },
  }
  return {
    ok: true,
    document: toFrame === marker.startFrame ? project : replace({ ...marker, startFrame: toFrame }),
    inverse,
  }
}

/** Deliverable 08, operation 27: title only, with a lossless inverse. */
export function applyVideoPointMarkerUpdate(
  project: VideoTimelineView,
  operation: VideoPointMarkerUpdate,
): EditResult<VideoPointMarkerUpdate> {
  const { title, ...selection } = operation.payload
  if (title !== null && (typeof title !== 'string' || title.length > 200)) return { ok: false }
  const target = pointMarkerIn(project, selection)
  if (!target) return { ok: false }
  const { marker, replace } = target
  const previous = marker.title ?? null
  const inverse: VideoPointMarkerUpdate = {
    type: 'marker.update',
    payload: { ...selection, title: previous },
  }
  if (title === previous) return { ok: true, document: project, inverse }
  const updated = { ...marker }
  if (title === null) delete updated.title
  else updated.title = title
  return { ok: true, document: replace(updated), inverse }
}
