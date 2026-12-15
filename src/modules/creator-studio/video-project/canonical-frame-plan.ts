import { buildFramePlan, type FramePlanLane } from './frame-plan'
import { readVideoProjectDocument } from './project-document'

/**
 * The caller must authorize, pin and probe these immutable original bytes.
 * Neither project metadata nor this compiler establishes asset access.
 */
export type Cfr30FramePlanSource =
  | Readonly<{
      kind: 'picture'
      rate: { num: 30; den: 1 }
      frameCount: number
      hasSound: false
    }>
  | Readonly<{ kind: 'sound'; sampleRate: 48000; channelCount: 1; sampleCount: number }>

const frameRate = { numerator: 30n, denominator: 1n }
const samplesPerFrame = 1600n
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const trackFields = new Set(['id', 'kind', 'clips', 'name', 'locked', 'heightPx'])
const clipFields = new Set([
  'id',
  'timelineStartFrame',
  'durationFrames',
  'linkedGroupId',
  'groupId',
  'mediaRef',
  'name',
  'labelColor',
])
const sequenceFields = new Set([
  'id',
  'name',
  'rate',
  'width',
  'height',
  'durationFrames',
  'tracks',
  'transitions',
  'markers',
  'audioSampleRate',
])
const refFields = new Set(['mediaId', 'sourceInFrame', 'sourceOutFrame'])

function isCfrSourceTimebase(value: unknown) {
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'cfr')
    return false
  if (!('nominalRate' in value)) return true
  const rate = value.nominalRate
  return (
    !!rate &&
    typeof rate === 'object' &&
    'num' in rate &&
    rate.num === 30 &&
    'den' in rate &&
    rate.den === 1
  )
}

type Reason = 'document' | 'sequence' | 'track' | 'clip' | 'source' | 'placement'
const refuse = (reason: Reason, id?: string) => ({ ok: false as const, reason, id })

/** A strict unit-speed CFR30 timeline projection, not a renderer or a save route.
 * Other profiles stay unsupported until their timing and media semantics are explicit.
 */
export function compileCfr30FramePlan(
  input: unknown,
  sources: ReadonlyMap<string, Cfr30FramePlanSource>,
) {
  const result = readVideoProjectDocument(input)
  if (!result.ok) return refuse('document')
  const { document } = result
  const sequence = document.sequences[0]
  if (
    document.sequences.length !== 1 ||
    sequence.id !== document.activeSequenceId ||
    sequence.rate.num !== 30 ||
    sequence.rate.den !== 1 ||
    !!sequence.transitions?.length ||
    Object.keys(sequence).some((key) => !sequenceFields.has(key)) ||
    ('captionTracks' in document &&
      Array.isArray(document.captionTracks) &&
      document.captionTracks.length > 0)
  )
    return refuse('sequence', sequence.id)

  let duration = 0n
  const lanes: FramePlanLane[] = []
  const media = new Map(document.media.map((item) => [item.mediaId, item]))
  for (const track of sequence.tracks) {
    if (
      (track.kind !== 'video' && track.kind !== 'audio') ||
      Object.keys(track).some((key) => !trackFields.has(key))
    )
      return refuse('track', track.id)
    const clips: FramePlanLane['clips'][number][] = []
    for (const clip of track.clips) {
      const ref = clip.mediaRef
      if (
        !ref ||
        Object.keys(clip).some((key) => !clipFields.has(key)) ||
        Object.keys(ref).some((key) => !refFields.has(key)) ||
        ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames
      )
        return refuse('clip', clip.id)
      const item = media.get(ref.mediaId)
      const source = sources.get(ref.mediaId)
      if (
        !item ||
        !source ||
        !('kind' in item) ||
        'vfr' in item ||
        ('offline' in item && item.offline === true) ||
        ('sourceTimebase' in item && !isCfrSourceTimebase(item.sourceTimebase))
      )
        return refuse('source', ref.mediaId)
      let sourceFrames: bigint
      if (track.kind === 'video') {
        if (
          item.kind !== 'video' ||
          source.kind !== 'picture' ||
          source.rate.num !== 30 ||
          source.rate.den !== 1 ||
          source.hasSound !== false ||
          !positive(source.frameCount)
        )
          return refuse('source', ref.mediaId)
        sourceFrames = BigInt(source.frameCount)
      } else {
        if (
          item.kind !== 'audio' ||
          source.kind !== 'sound' ||
          source.sampleRate !== 48000 ||
          source.channelCount !== 1 ||
          !positive(source.sampleCount) ||
          ('durationSamples' in item && item.durationSamples !== source.sampleCount)
        )
          return refuse('source', ref.mediaId)
        sourceFrames = BigInt(source.sampleCount) / samplesPerFrame
      }
      if (
        BigInt(ref.sourceOutFrame) > sourceFrames ||
        (item.durationFrames !== undefined && BigInt(item.durationFrames) !== sourceFrames)
      )
        return refuse('source', ref.mediaId)
      const start = BigInt(clip.timelineStartFrame)
      const end = start + BigInt(clip.durationFrames)
      if (end > duration) duration = end
      clips.push({
        id: clip.id,
        mediaId: ref.mediaId,
        start,
        end,
        sourceIn: BigInt(ref.sourceInFrame),
        sourceFrames,
      })
    }
    lanes.push({ id: track.id, kind: track.kind === 'video' ? 'picture' : 'sound', clips })
  }
  try {
    const declared = sequence.durationFrames
    return {
      ok: true as const,
      plan: buildFramePlan(frameRate, declared === undefined ? duration : BigInt(declared), lanes),
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return refuse('placement', sequence.id)
  }
}
