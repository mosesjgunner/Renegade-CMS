import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

export type VideoClipSlip = Readonly<{
  type: 'clip.slip'
  payload: Readonly<{ clipId: string; deltaFrames: number }>
}>

// Verified by the caller from the source probe and clip settings, not inferred
// from clip length or treated as persisted project fields.
export type PictureTiming = Readonly<{
  clipId: string
  mediaId: string
  rate: Readonly<{ num: number; den: number }>
  basis: 'cfr-silent-unit-speed'
  frameCount: number
}>

type SlipResult =
  | { ok: true; document: VideoTimelineView; inverse: VideoClipSlip }
  | {
      ok: false
      reason:
        | 'invalid-document'
        | 'unknown-sequence'
        | 'unknown-clip'
        | 'locked-track'
        | 'invalid-frame'
        | 'compound-edit-required'
        | 'unsupported-source'
        | 'insufficient-handles'
    }

/** Deliverable 08 §3.4: slip ordinary same-rate, silent CFR picture at 1×.
 * Placement and duration are unchanged. Audio, VFR and retimed edits need a
 * separately resolved source time map; the L2 view cannot establish one.
 */
export function applyVideoClipSlip(
  project: VideoTimelineView,
  sequenceId: string,
  operation: VideoClipSlip,
  timing: PictureTiming | undefined,
): SlipResult {
  if (inspectVideoTimeline(project).issues.length) return { ok: false, reason: 'invalid-document' }
  const sequence = project.sequences.find(({ id }) => id === sequenceId)
  if (!sequence) return { ok: false, reason: 'unknown-sequence' }
  const { clipId, deltaFrames } = operation.payload
  const track = sequence.tracks.find(({ clips }) => clips.some(({ id }) => id === clipId))
  const clip = track?.clips.find(({ id }) => id === clipId)
  if (!track || !clip) return { ok: false, reason: 'unknown-clip' }
  if (track.locked) return { ok: false, reason: 'locked-track' }
  if (!Number.isSafeInteger(deltaFrames)) return { ok: false, reason: 'invalid-frame' }
  if (
    clip.groupId !== undefined ||
    clip.linkedGroupId !== undefined ||
    sequence.transitions?.some(({ leftClipId, rightClipId }) =>
      [leftClipId, rightClipId].includes(clipId),
    )
  )
    return { ok: false, reason: 'compound-edit-required' }

  const source = clip.mediaRef
  if (
    !source ||
    clip.sequenceRef ||
    clip.audio ||
    clip.speed !== undefined ||
    track.kind !== 'video' ||
    timing?.basis !== 'cfr-silent-unit-speed' ||
    timing.clipId !== clipId ||
    timing.mediaId !== source.mediaId ||
    timing.rate.num !== sequence.rate.num ||
    timing.rate.den !== sequence.rate.den ||
    source.sourceOutFrame - source.sourceInFrame !== clip.durationFrames
  )
    return { ok: false, reason: 'unsupported-source' }
  const limit = project.media.find(({ mediaId }) => mediaId === source.mediaId)?.durationFrames
  if (
    !Number.isSafeInteger(timing.frameCount) ||
    timing.frameCount <= 0 ||
    limit !== timing.frameCount
  )
    return { ok: false, reason: 'unsupported-source' }

  const sourceInFrame = source.sourceInFrame + deltaFrames
  const sourceOutFrame = source.sourceOutFrame + deltaFrames
  if (
    !Number.isSafeInteger(sourceInFrame) ||
    !Number.isSafeInteger(sourceOutFrame) ||
    sourceInFrame < 0 ||
    sourceOutFrame > limit
  )
    return { ok: false, reason: 'insufficient-handles' }

  const inverse: VideoClipSlip = {
    type: 'clip.slip',
    payload: { clipId, deltaFrames: deltaFrames === 0 ? 0 : -deltaFrames },
  }
  if (deltaFrames === 0) return { ok: true, document: project, inverse }

  const changed = { ...clip, mediaRef: { ...source, sourceInFrame, sourceOutFrame } }
  const replacement = {
    ...sequence,
    tracks: sequence.tracks.map((t) =>
      t === track ? { ...t, clips: t.clips.map((c) => (c === clip ? changed : c)) } : t,
    ),
  }
  const document = {
    ...project,
    sequences: project.sequences.map((s) => (s === sequence ? replacement : s)),
  }
  return { ok: true, document, inverse }
}
