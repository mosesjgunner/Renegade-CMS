import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

export function sequenceName(project?: VideoTimelineView) {
  const active = project?.sequences.find(({ id }) => id === project.activeSequenceId)
  return active && 'name' in active && typeof active.name === 'string' ? active.name : 'Main'
}

/** Append a 30-frame still to an unlocked picture track; the server re-resolves the asset. */
export function appendTimelineStill(
  project: VideoTimelineView,
  assetId: string,
  clipId: string,
): VideoTimelineView | undefined {
  const layout = inspectVideoTimeline(project)
  if (layout.issues.length) return
  const sequence = project.sequences.find(({ id }) => id === project.activeSequenceId)
  const track = sequence?.tracks.find((item) => item.kind === 'video' && !item.locked)
  if (!sequence || !track || sequence.markers?.length) return
  const timelineStartFrame = layout.durations.get(sequence.id) ?? 0
  const durationFrames = 30
  const existing = project.media.find(
    (item) =>
      'assetId' in item && item.assetId === assetId && 'kind' in item && item.kind === 'image',
  )
  const mediaId = existing?.mediaId ?? clipId
  const clip = {
    id: clipId,
    timelineStartFrame,
    durationFrames,
    mediaRef: { mediaId, sourceInFrame: 0, sourceOutFrame: durationFrames },
  }
  const next = {
    ...project,
    media: existing ? project.media : [...project.media, { mediaId, assetId, kind: 'image' }],
    sequences: project.sequences.map((item) =>
      item !== sequence
        ? item
        : {
            ...sequence,
            ...(sequence.durationFrames === undefined
              ? {}
              : { durationFrames: timelineStartFrame + durationFrames }),
            tracks: sequence.tracks.map((lane) =>
              lane === track ? { ...lane, clips: [...lane.clips, clip] } : lane,
            ),
          },
    ),
  }
  return inspectVideoTimeline(next).issues.length ? undefined : next
}
