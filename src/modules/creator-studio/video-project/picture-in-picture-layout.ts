import type { VideoTimelineView } from './timeline-invariants'

type FrameMapping = Readonly<{
  assetId: string
  checksum: string
  sourceFrames: number
  sourceWidth: number
  sourceHeight: number
  from: number
  to: number
  start: number
  duration: number
}>
type Rect = Readonly<{ x: number; y: number; width: number; height: number }>

export type PictureInPictureLayout = Readonly<{
  frames: number
  width: number
  height: number
  base: FrameMapping
  inset: FrameMapping & { rect: Rect }
}>

function onlyKeys(value: object, keys: string) {
  const allowed = keys.split(' ')
  return Object.keys(value).every((key) => allowed.includes(key))
}

const even = (n: number, min: number, max: number) =>
  Number.isSafeInteger(n) && n >= min && n <= max && n % 2 === 0

/** Resolve the tested fixed-point subset, not arbitrary affine transforms.
 * Caller must still verify source dimensions and color from the pinned bytes.
 * Explicit origin and even bounds keep the inset aligned to 4:2:0 chroma. */
export function pictureInPictureRect(
  transform: unknown,
  source: Readonly<{ width: number; height: number }>,
  canvas: Readonly<{ width: number; height: number }>,
): Rect | undefined {
  if (
    !transform ||
    typeof transform !== 'object' ||
    !onlyKeys(
      transform,
      'anchorXHundredthsPx anchorYHundredthsPx positionXHundredthsPx positionYHundredthsPx scaleXTenThousandths scaleYTenThousandths rotationHundredthsDeg opacityTenThousandths',
    ) ||
    !even(source.width, 16, 1920) ||
    !even(source.height, 16, 1920) ||
    !even(canvas.width, 16, 1280) ||
    !even(canvas.height, 16, 1280)
  )
    return
  const t = transform as Record<string, unknown>
  if (
    t.anchorXHundredthsPx !== 0 ||
    t.anchorYHundredthsPx !== 0 ||
    t.rotationHundredthsDeg !== 0 ||
    t.opacityTenThousandths !== 10000 ||
    t.scaleXTenThousandths !== t.scaleYTenThousandths
  )
    return
  const {
    positionXHundredthsPx: x100,
    positionYHundredthsPx: y100,
    scaleXTenThousandths: scale,
  } = t
  if (
    typeof x100 !== 'number' ||
    typeof y100 !== 'number' ||
    typeof scale !== 'number' ||
    !Number.isSafeInteger(scale) ||
    scale < 1 ||
    scale > 10000
  )
    return
  const x = x100 / 100
  const y = y100 / 100
  const width = (source.width * scale) / 10000
  const height = (source.height * scale) / 10000
  if (
    !even(x, 0, canvas.width) ||
    !even(y, 0, canvas.height) ||
    !even(width, 16, canvas.width) ||
    !even(height, 16, canvas.height) ||
    x + width > canvas.width ||
    y + height > canvas.height ||
    (x === 0 && y === 0 && width === canvas.width && height === canvas.height)
  )
    return
  return { x, y, width, height }
}

/** Opt-in composition shape for the next worker/browser slice. Two video
 * tracks only: [full-frame base, inset above]. It does not bless other
 * arbitrary track orderings, data, color, audio, or playback support. */
export function readPictureInPictureLayout(
  document: VideoTimelineView,
): PictureInPictureLayout | undefined {
  if (
    document.sequences.length !== 1 ||
    ('origin' in document && document.origin !== undefined) ||
    ('captionTracks' in document && document.captionTracks !== undefined)
  )
    return
  const sequence = document.sequences[0]
  if (
    sequence.id !== document.activeSequenceId ||
    sequence.rate.num !== 30 ||
    sequence.rate.den !== 1 ||
    sequence.tracks.length !== 2 ||
    !onlyKeys(sequence, 'id name rate width height durationFrames tracks') ||
    !('width' in sequence) ||
    typeof sequence.width !== 'number' ||
    !('height' in sequence) ||
    typeof sequence.height !== 'number' ||
    !even(sequence.width, 16, 1280) ||
    !even(sequence.height, 16, 1280)
  )
    return
  const width = sequence.width,
    height = sequence.height
  const [baseTrack, insetTrack] = sequence.tracks
  if (
    baseTrack.id === insetTrack.id ||
    [baseTrack, insetTrack].some(
      (track) =>
        track.kind !== 'video' ||
        track.clips.length !== 1 ||
        !onlyKeys(track, 'id name kind locked clips'),
    )
  )
    return
  const [baseClip] = baseTrack.clips
  const [insetClip] = insetTrack.clips
  if (
    baseClip.id === insetClip.id ||
    !onlyKeys(baseClip, 'id name timelineStartFrame durationFrames mediaRef') ||
    !onlyKeys(insetClip, 'id name timelineStartFrame durationFrames mediaRef transform') ||
    baseClip.timelineStartFrame !== 0 ||
    !Number.isSafeInteger(baseClip.durationFrames) ||
    baseClip.durationFrames < 1 ||
    baseClip.durationFrames > 240 ||
    (sequence.durationFrames !== undefined && sequence.durationFrames !== baseClip.durationFrames)
  )
    return
  function mapping(clip: typeof baseClip) {
    const ref = clip.mediaRef
    const media = document.media.find((item) => item.mediaId === ref?.mediaId)
    if (
      !ref ||
      !onlyKeys(ref, 'mediaId sourceInFrame sourceOutFrame') ||
      !Number.isSafeInteger(ref.sourceInFrame) ||
      ref.sourceInFrame < 0 ||
      !Number.isSafeInteger(ref.sourceOutFrame) ||
      !Number.isSafeInteger(clip.durationFrames) ||
      clip.durationFrames < 1 ||
      ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames ||
      !Number.isSafeInteger(clip.timelineStartFrame) ||
      clip.timelineStartFrame < 0 ||
      clip.timelineStartFrame + clip.durationFrames > baseClip.durationFrames ||
      !media ||
      !('assetId' in media) ||
      typeof media.assetId !== 'string' ||
      !media.assetId ||
      !('kind' in media) ||
      media.kind !== 'video' ||
      !('checksum' in media) ||
      typeof media.checksum !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(media.checksum) ||
      !Number.isSafeInteger(media.durationFrames) ||
      !media.durationFrames ||
      media.durationFrames > 240 ||
      ref.sourceOutFrame > media.durationFrames ||
      !('sourceTimebase' in media) ||
      !media.sourceTimebase ||
      typeof media.sourceTimebase !== 'object' ||
      !('kind' in media.sourceTimebase) ||
      media.sourceTimebase.kind !== 'cfr' ||
      !('width' in media) ||
      typeof media.width !== 'number' ||
      !('height' in media) ||
      typeof media.height !== 'number' ||
      !even(media.width, 16, 1920) ||
      !even(media.height, 16, 1920) ||
      media.width * media.height > 1920 * 1080
    )
      return
    return {
      source: { width: media.width, height: media.height },
      range: {
        assetId: media.assetId,
        checksum: media.checksum,
        sourceFrames: media.durationFrames,
        sourceWidth: media.width,
        sourceHeight: media.height,
        from: ref.sourceInFrame,
        to: ref.sourceOutFrame,
        start: clip.timelineStartFrame,
        duration: clip.durationFrames,
      },
    }
  }
  const base = mapping(baseClip),
    inset = mapping(insetClip)
  if (
    !base ||
    !inset ||
    base.range.assetId === inset.range.assetId ||
    base.source.width !== width ||
    base.source.height !== height ||
    !('transform' in insetClip)
  )
    return
  const rect = pictureInPictureRect(insetClip.transform, inset.source, { width, height })
  if (!rect) return
  return {
    frames: baseClip.durationFrames,
    width,
    height,
    base: base.range,
    inset: { ...inset.range, rect },
  }
}
