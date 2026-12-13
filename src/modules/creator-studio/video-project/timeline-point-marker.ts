import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

export type VideoPointMarkerMove = Readonly<{
  type: 'marker.move'
  payload: Readonly<{ sequenceId: string; markerId: string; toFrame: number }>
}>

type MarkerMoveResult =
  | { ok: true; document: VideoTimelineView; inverse: VideoPointMarkerMove }
  | { ok: false }

function inSequence(frame: number, duration: number) {
  return (
    Number.isSafeInteger(frame) && frame >= 0 && (duration === 0 ? frame === 0 : frame < duration)
  )
}

/** Ordinary sequence point markers only. Keep the marker's array position
 * and fields so a move and its inverse leave unrelated timeline state intact. */
export function applyVideoPointMarkerMove(
  project: VideoTimelineView,
  operation: VideoPointMarkerMove,
): MarkerMoveResult {
  const { sequenceId, markerId, toFrame } = operation.payload
  const { issues, durations } = inspectVideoTimeline(project)
  const duration = durations.get(sequenceId)
  if (issues.length || duration === undefined || !inSequence(toFrame, duration))
    return { ok: false }

  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  const markers = sequence?.markers
  if (!sequence || !markers) return { ok: false }
  const matches = markers.filter(({ id }) => id === markerId)
  const [marker] = matches
  if (
    matches.length !== 1 ||
    (marker.kind !== undefined && marker.kind !== 'marker') ||
    (marker.durationFrames !== undefined && marker.durationFrames !== 0) ||
    !inSequence(marker.startFrame, duration)
  )
    return { ok: false }

  const inverse: VideoPointMarkerMove = {
    type: 'marker.move',
    payload: { sequenceId, markerId, toFrame: marker.startFrame },
  }
  if (toFrame === marker.startFrame) return { ok: true, document: project, inverse }

  const replacement = {
    ...sequence,
    markers: markers.map((item) => (item === marker ? { ...item, startFrame: toFrame } : item)),
  }
  return {
    ok: true,
    document: {
      ...project,
      sequences: project.sequences.map((item) => (item === sequence ? replacement : item)),
    },
    inverse,
  }
}
