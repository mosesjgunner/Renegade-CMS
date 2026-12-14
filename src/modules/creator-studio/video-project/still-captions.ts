import { z } from 'zod'
import type { VideoTimelineView } from './timeline-invariants'

export const stillCaptionConverterVersion = 'still-recipe-v1.3'

export function isPlainStillCaptionText(text: string): boolean {
  return Boolean(
    text &&
      text.length <= 500 &&
      text === text.trim() &&
      !/[<>{}&\\]/u.test(text) &&
      !Array.from(text).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ),
  )
}

/** Plain SRT text for the bounded converted-still export. This must match
 * exactly; controls, markup and whitespace transformations are not admitted. */
export function canExportPlainStillCaptionCues(
  cues: readonly { startFrame: number; endFrame: number; text: string }[],
  frames: number,
) {
  if (!cues.length || cues.length > 240) return false
  let end = 0
  for (const cue of cues) {
    if (
      !Number.isSafeInteger(cue.startFrame) ||
      !Number.isSafeInteger(cue.endFrame) ||
      cue.startFrame < end ||
      cue.endFrame <= cue.startFrame ||
      cue.endFrame > frames ||
      !isPlainStillCaptionText(cue.text)
    )
      return false
    end = cue.endFrame
  }
  return true
}

const legacyCaptionDocument = z.strictObject({
  id: z.literal('legacy-captions'),
  language: z.literal('en'),
  source: z.literal('manual'),
  cues: z.array(
    z.strictObject({
      id: z.string(),
      startFrame: z.number(),
      endFrame: z.number(),
      text: z.string(),
    }),
  ),
})
const legacyCaptionSpan = z.strictObject({
  id: z.literal('legacy-caption-span'),
  timelineStartFrame: z.literal(0),
  durationFrames: z.number(),
  captionRef: z.strictObject({ captionTrackId: z.literal('legacy-captions') }),
})

export type StillCaptionCue = Readonly<{
  id: string
  startFrame: number
  endFrame: number
  text: string
}>

/**
 * Return the slot for a new cue without reordering or rewriting any of the
 * saved cues. Run the same half-open bounds/overlap checks as export.
 */
export function stillCaptionInsertionIndex(
  cues: readonly StillCaptionCue[],
  candidate: Omit<StillCaptionCue, 'id'>,
  frames: number,
): number | undefined {
  const later = cues.findIndex((cue) => cue.startFrame > candidate.startFrame)
  const index = later === -1 ? cues.length : later
  return canExportPlainStillCaptionCues(
    [...cues.slice(0, index), candidate, ...cues.slice(index)],
    frames,
  )
    ? index
    : undefined
}

/** Shared by the renderer and editor: never detach cues from their original span,
 * accept style metadata we won't reproduce, or silently skip another track. */
export function convertedStillCaptionCues(
  document: VideoTimelineView,
  frames: number,
): readonly StillCaptionCue[] | undefined {
  const sequence = document.sequences[0]
  if (
    document.sequences.length !== 1 ||
    !sequence ||
    sequence.id !== document.activeSequenceId ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > 240 ||
    sequence.rate.num !== 30 ||
    sequence.rate.den !== 1 ||
    sequence.tracks.length !== 2 ||
    sequence.transitions?.length ||
    !('origin' in document) ||
    !document.origin ||
    typeof document.origin !== 'object' ||
    !('kind' in document.origin) ||
    document.origin.kind !== 'recipe-v1-converted' ||
    !('converterVersion' in document.origin) ||
    document.origin.converterVersion !== stillCaptionConverterVersion ||
    !('captionTracks' in document) ||
    !Array.isArray(document.captionTracks) ||
    document.captionTracks.length !== 1
  )
    return
  const [picture, lane] = sequence.tracks
  const keysMatch = (value: object, keys: readonly string[]) =>
    Object.keys(value).every((key) => keys.includes(key))
  if (
    !keysMatch(sequence, [
      'id',
      'name',
      'rate',
      'width',
      'height',
      'durationFrames',
      'tracks',
      'markers',
    ]) ||
    picture.kind !== 'video' ||
    !keysMatch(picture, ['id', 'name', 'kind', 'locked', 'clips']) ||
    !picture.clips.length ||
    picture.clips.length > 12 ||
    picture.clips.some((clip) => {
      if (
        !clip.mediaRef ||
        !keysMatch(clip, ['id', 'timelineStartFrame', 'durationFrames', 'mediaRef']) ||
        clip.timelineStartFrame + clip.durationFrames > frames ||
        clip.mediaRef.sourceOutFrame - clip.mediaRef.sourceInFrame !== clip.durationFrames
      )
        return true
      const source = document.media.find((one) => one.mediaId === clip.mediaRef?.mediaId)
      return !source || !('kind' in source) || source.kind !== 'image'
    }) ||
    lane.kind !== 'caption' ||
    lane.id !== 'caption' ||
    !keysMatch(lane, ['id', 'kind', 'clips']) ||
    lane.clips.length !== 1
  )
    return
  const span = legacyCaptionSpan.safeParse(lane.clips[0])
  const caption = legacyCaptionDocument.safeParse(document.captionTracks[0])
  if (
    !span.success ||
    span.data.durationFrames !== frames ||
    !caption.success ||
    !canExportPlainStillCaptionCues(caption.data.cues, frames)
  )
    return
  return caption.data.cues
}
