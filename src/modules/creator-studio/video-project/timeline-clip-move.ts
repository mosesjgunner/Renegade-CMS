import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

type Sequence = VideoTimelineView['sequences'][number]
type Track = Sequence['tracks'][number]

export type VideoClipMove = Readonly<{
  type: 'clip.move'
  payload: Readonly<{ clipId: string; toFrame: number; toTrackId?: string }>
}>

type MoveRefusal =
  | 'invalid-document'
  | 'unknown-sequence'
  | 'unknown-clip'
  | 'unknown-track'
  | 'locked-track'
  | 'incompatible-track'
  | 'invalid-frame'
  | 'compound-edit-required'
  | 'invalid-placement'

type MoveResult =
  | { ok: true; document: VideoTimelineView; inverse: VideoClipMove }
  | { ok: false; reason: MoveRefusal }

/**
 * Deliverable 08 §4, ordinary move only. The caller supplies the containing
 * sequence (also retained when journaling the edit). This primitive keeps the
 * source window untouched and refuses compound moves rather than splitting
 * linked clips, grouped clips, or transitions apart.
 */
export function applyVideoClipMove(
  project: VideoTimelineView,
  sequenceId: string,
  operation: VideoClipMove,
): MoveResult {
  const baseline = inspectVideoTimeline(project)
  if (baseline.issues.length) return { ok: false, reason: 'invalid-document' }
  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  if (!sequence) return { ok: false, reason: 'unknown-sequence' }
  const { clipId, toFrame, toTrackId } = operation.payload
  const from = sequence.tracks.find((track) => track.clips.some(({ id }) => id === clipId))
  const clip = from?.clips.find(({ id }) => id === clipId)
  if (!from || !clip) return { ok: false, reason: 'unknown-clip' }
  const to = toTrackId === undefined ? from : sequence.tracks.find(({ id }) => id === toTrackId)
  if (!to) return { ok: false, reason: 'unknown-track' }
  if (from.locked || to.locked) return { ok: false, reason: 'locked-track' }
  if (from !== to && (!from.kind || from.kind !== to.kind))
    return { ok: false, reason: 'incompatible-track' }
  if (
    !Number.isSafeInteger(toFrame) ||
    toFrame < 0 ||
    !Number.isSafeInteger(toFrame + clip.durationFrames)
  )
    return { ok: false, reason: 'invalid-frame' }

  const inverse: VideoClipMove = {
    type: 'clip.move',
    payload: { clipId, toFrame: clip.timelineStartFrame, toTrackId: from.id },
  }
  if (to === from && toFrame === clip.timelineStartFrame)
    return { ok: true, document: project, inverse }
  if (
    clip.groupId ||
    clip.linkedGroupId ||
    sequence.transitions?.some(({ leftClipId, rightClipId }) =>
      [leftClipId, rightClipId].includes(clipId),
    )
  )
    return { ok: false, reason: 'compound-edit-required' }

  const moved = { ...clip, timelineStartFrame: toFrame }
  const tracks: readonly Track[] = sequence.tracks.map((track) => {
    if (track !== from && track !== to) return track
    const clips = track.clips.filter(({ id }) => id !== clipId)
    if (track === to) {
      const position = clips.findIndex(({ timelineStartFrame }) => timelineStartFrame > toFrame)
      clips.splice(position === -1 ? clips.length : position, 0, moved)
    }
    return { ...track, clips }
  })
  const durationFrames = tracks.reduce(
    (end, track) =>
      track.clips.reduce(
        (latest, c) => Math.max(latest, c.timelineStartFrame + c.durationFrames),
        end,
      ),
    0,
  )
  // Marker range rules are not wired into this primitive yet. Refuse a
  // duration change in either direction so that accepted moves can undo.
  if (durationFrames !== baseline.durations.get(sequenceId) && sequence.markers?.length)
    return { ok: false, reason: 'compound-edit-required' }

  const replacement = {
    ...sequence,
    tracks,
    ...(sequence.durationFrames === undefined ? {} : { durationFrames }),
  }
  const document = {
    ...project,
    sequences: project.sequences.map((s) => (s === sequence ? replacement : s)),
  }
  if (inspectVideoTimeline(document).issues.length)
    return { ok: false, reason: 'invalid-placement' }
  return { ok: true, document, inverse }
}
