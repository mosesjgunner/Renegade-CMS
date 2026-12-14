import { z } from 'zod'
import { canExportPlainStillCaptionCues, type StillCaptionCue } from './still-captions'
import type { VideoTimelineView } from './timeline-invariants'

const laneId = 'native-caption-lane'
const trackId = 'native-captions'
const spanId = 'native-caption-span'

const cueTrack = z.strictObject({
  id: z.literal(trackId),
  language: z.literal('en'),
  source: z.literal('manual'),
  cues: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        startFrame: z.number().int(),
        endFrame: z.number().int(),
        text: z.string(),
      }),
    )
    .max(240),
})

const captionLane = z.strictObject({
  id: z.literal(laneId),
  kind: z.literal('caption'),
  clips: z.tuple([
    z.strictObject({
      id: z.literal(spanId),
      timelineStartFrame: z.literal(0),
      durationFrames: z.number().int(),
      captionRef: z.strictObject({ captionTrackId: z.literal(trackId) }),
    }),
  ]),
})

const nativeVideoPin = z.object({
  assetId: z.string().min(1),
  kind: z.literal('video'),
  durationFrames: z.number().int().positive().max(240),
  checksum: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  sourceTimebase: z.strictObject({
    kind: z.literal('cfr'),
    nominalRate: z.strictObject({ num: z.literal(30), den: z.literal(1) }),
  }),
})
const plain = (value: object, keys: string) =>
  Object.keys(value).every((key) => keys.split(' ').includes(key))

/** One bounded native manual lane. Retain the absence of a lane until the first
 * cue is saved, and keep the legacy recipe converter's contract separate. */
export function nativeCaptionLayout(
  document: VideoTimelineView,
): { frames: number; cues: readonly StillCaptionCue[] } | undefined {
  const [sequence] = document.sequences
  if (
    document.sequences.length !== 1 ||
    sequence.id !== document.activeSequenceId ||
    ('origin' in document && document.origin !== undefined) ||
    !plain(sequence, 'id name rate width height durationFrames tracks') ||
    sequence.rate.num !== 30 ||
    sequence.rate.den !== 1 ||
    sequence.tracks.length < 1 ||
    sequence.tracks.length > 2
  )
    return
  const [picture, lane] = sequence.tracks
  if (
    picture.kind !== 'video' ||
    !plain(picture, 'id name kind locked clips') ||
    picture.id === laneId ||
    picture.clips.length < 1 ||
    picture.clips.length > 2
  )
    return
  let end = 0
  let hasVideo = false
  for (const clip of picture.clips) {
    const ref = clip.mediaRef
    if (
      !ref ||
      clip.id === spanId ||
      !plain(clip, 'id timelineStartFrame durationFrames mediaRef') ||
      !plain(ref, 'mediaId sourceInFrame sourceOutFrame') ||
      ![clip.timelineStartFrame, clip.durationFrames, ref.sourceInFrame, ref.sourceOutFrame].every(
        Number.isSafeInteger,
      ) ||
      clip.timelineStartFrame < end ||
      clip.durationFrames < 1 ||
      ref.sourceInFrame < 0 ||
      ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames
    )
      return
    const item = document.media.find(({ mediaId }) => mediaId === ref.mediaId)
    if (!item || !('kind' in item) || !('assetId' in item) || typeof item.assetId !== 'string')
      return
    if (item.kind === 'video') {
      const pin = nativeVideoPin.safeParse(item)
      if (!pin.success || ref.sourceOutFrame > pin.data.durationFrames) return
      hasVideo = true
    } else if (item.kind !== 'image') return
    end = clip.timelineStartFrame + clip.durationFrames
  }
  if (
    !hasVideo ||
    end > 240 ||
    (sequence.durationFrames !== undefined && sequence.durationFrames !== end)
  )
    return
  const tracks = 'captionTracks' in document ? document.captionTracks : undefined
  if (!lane) return tracks === undefined ? { frames: end, cues: [] } : undefined
  const span = captionLane.safeParse(lane)
  if (
    !span.success ||
    span.data.clips[0].durationFrames !== end ||
    !Array.isArray(tracks) ||
    tracks.length !== 1
  )
    return
  const caption = cueTrack.safeParse(tracks[0])
  if (
    !caption.success ||
    !canExportPlainStillCaptionCues(caption.data.cues, end) ||
    new Set(caption.data.cues.map(({ id }) => id)).size !== caption.data.cues.length
  )
    return
  return { frames: end, cues: caption.data.cues }
}

export function hasNativeCaptionBinding(document: VideoTimelineView) {
  return (
    document.sequences.some(({ tracks }) => tracks.some(({ id }) => id === laneId)) ||
    ('captionTracks' in document &&
      Array.isArray(document.captionTracks) &&
      document.captionTracks.some((track: { id?: string } | undefined) => track?.id === trackId))
  )
}

export function nativeCaptionBinding(
  document: VideoTimelineView,
  frames: number,
  cues: readonly StillCaptionCue[],
) {
  const [sequence] = document.sequences
  const [picture] = sequence.tracks
  const tracks = cues.length
    ? [
        picture,
        {
          id: laneId,
          kind: 'caption',
          clips: [
            {
              id: spanId,
              timelineStartFrame: 0,
              durationFrames: frames,
              captionRef: { captionTrackId: trackId },
            },
          ],
        },
      ]
    : [picture]
  return {
    sequences: [{ ...sequence, tracks }],
    captionTracks: cues.length
      ? [{ id: trackId, language: 'en', source: 'manual', cues }]
      : undefined,
  }
}
