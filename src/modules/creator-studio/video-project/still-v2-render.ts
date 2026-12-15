import { execFile, spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { Payload } from 'payload'
import sharp from 'sharp'
import type { AppConfig } from '../../core/config'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../media/ffmpeg'
import { segmentsToSrt } from '../media-edit-render'
import { editConflict, editHash, ownedEditSource, type Dependency } from '../media-edit-projects'
import { buildFramePlan } from './frame-plan'
import { compilePipFrameClock } from './pip-frame-clock'
import {
  readPictureInPictureLayout,
  readPictureInPictureSoundtrack,
} from './picture-in-picture-layout'
import { nativeCaptionLayout } from './native-captions'
import { convertedStillCaptionCues } from './still-captions'
import { readVideoProjectDocument } from './project-document'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'
import { readSavedVideoRenderInput } from './video-project-store'
import {
  captureEditProxyMaster,
  captureLongEditProxyMaster,
  inspectPrivateEditProxyWindow,
} from './edit-proxy-worker'
import { verifyLongEditExportSource } from './long-edit-proxy-snapshot'
import { verifyCfrSource } from './slip-source-proof'
import { readSoundtrackPcm, requireSoundtrackPin, unsupportedSoundtrack } from './soundtrack-proof'

type SavedDocument = Awaited<ReturnType<typeof readSavedVideoRenderInput>>['document']
type Segment = { frames: number; assetId?: string; kind?: 'image' | 'video' }
type MovingClip = { assetId: string; from: number; to: number; leading: number }
const exec = promisify(execFile)
const plainKeys = (object: object, keys: string) =>
  Object.keys(object).every((key) => keys.split(' ').includes(key))
const refuse = () =>
  editConflict(
    'Export up to two image or MP4 clips on one picture track, or up to 12 stills. Only one supported soundtrack can accompany a short 30 fps timeline.',
  )

function plan(document: SavedDocument) {
  const captions =
    'captionTracks' in document && Array.isArray(document.captionTracks)
      ? document.captionTracks
      : []
  const hasCaptions = captions.length > 0

  if (
    document.sequences.length !== 1 ||
    !plainKeys(
      document,
      'schema schemaVersion id siteId ownerId title createdAt updatedAt revision history media sequences activeSequenceId renderPresets metadata origin captionTracks',
    )
  )
    throw refuse()
  const sequence = document.sequences[0]
  const { rate, tracks } = sequence
  const pipSound = readPictureInPictureSoundtrack(document)
  const pip = pipSound?.picture ?? readPictureInPictureLayout(document)
  const soundLane = !hasCaptions && tracks[1]?.kind === 'audio' ? tracks[1] : undefined
  const presets =
    'renderPresets' in document && Array.isArray(document.renderPresets)
      ? document.renderPresets
      : []
  const preset = presets[0]
  const width = 'width' in sequence ? Number(sequence.width) : 0
  const height = 'height' in sequence ? Number(sequence.height) : 0
  if (
    !plainKeys(sequence, 'id name rate width height durationFrames tracks markers') ||
    tracks.length !== (pipSound ? 3 : hasCaptions || soundLane || pip ? 2 : 1) ||
    !preset ||
    (presets.length !== 1 &&
      !(
        presets.length === 2 &&
        'origin' in document &&
        document.origin &&
        typeof document.origin === 'object' &&
        'kind' in document.origin &&
        document.origin.kind === 'recipe-v1-converted' &&
        preset.id === 'landscape-720p' &&
        presets[1]?.id === 'vertical-720p'
      )) ||
    !plainKeys(preset, 'id name width height rate container') ||
    preset.container !== 'mp4' ||
    preset.width !== width ||
    preset.height !== height ||
    preset.rate?.num !== rate.num ||
    preset.rate?.den !== rate.den ||
    ![width, height].every(
      (value) => Number.isSafeInteger(value) && value >= 16 && value <= 1280 && !(value % 2),
    ) ||
    rate.num > 120_000 ||
    rate.den > 10_000 ||
    rate.num < rate.den ||
    rate.num > 60 * rate.den
  )
    throw refuse()
  const track = tracks[0]
  if (
    track.kind !== 'video' ||
    !plainKeys(track, 'id name kind locked clips') ||
    track.clips.length < 1 ||
    track.clips.length > 12
  )
    throw refuse()
  const segments: Segment[] = []
  const movingClips: MovingClip[] = []
  let cursor = 0
  for (const clip of track.clips) {
    if (
      !plainKeys(clip, 'id timelineStartFrame durationFrames mediaRef') ||
      !clip.mediaRef ||
      clip.mediaRef.sourceOutFrame - clip.mediaRef.sourceInFrame !== clip.durationFrames
    )
      throw refuse()
    const media = document.media.find((item) => item.mediaId === clip.mediaRef?.mediaId)
    if (
      !media ||
      !('kind' in media) ||
      (media.kind !== 'image' && media.kind !== 'video') ||
      !('assetId' in media) ||
      typeof media.assetId !== 'string'
    )
      throw refuse()
    const gap = clip.timelineStartFrame - cursor
    if (gap < 0) throw refuse()
    if (media.kind === 'video') {
      movingClips.push({
        assetId: media.assetId,
        from: clip.mediaRef.sourceInFrame,
        to: clip.mediaRef.sourceOutFrame,
        leading: clip.timelineStartFrame,
      })
    }
    if (gap) segments.push({ frames: gap })
    segments.push({ frames: clip.durationFrames, assetId: media.assetId, kind: media.kind })
    cursor = clip.timelineStartFrame + clip.durationFrames
  }
  const frames = sequence.durationFrames ?? cursor
  if (frames < cursor || frames > 240) throw refuse()
  if (frames > cursor) segments.push({ frames: frames - cursor })
  const markers = sequence.markers ?? []
  let soundtrack: { assetId: string; start: number; from: number; to: number } | undefined =
    pipSound?.soundtrack
  if (soundLane) {
    const clip = soundLane.clips[0]
    const ref = clip?.mediaRef
    const media = document.media.find((item) => item.mediaId === ref?.mediaId)
    if (
      rate.num !== 30 ||
      rate.den !== 1 ||
      markers.length ||
      track.clips.length > 2 ||
      !plainKeys(soundLane, 'id name kind locked clips') ||
      soundLane.clips.length !== 1 ||
      !clip ||
      !plainKeys(clip, 'id timelineStartFrame durationFrames mediaRef') ||
      !ref ||
      !plainKeys(ref, 'mediaId sourceInFrame sourceOutFrame') ||
      ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames ||
      clip.timelineStartFrame + clip.durationFrames > cursor ||
      !media ||
      !('kind' in media) ||
      media.kind !== 'audio' ||
      !('assetId' in media) ||
      typeof media.assetId !== 'string'
    )
      throw unsupportedSoundtrack()
    soundtrack = {
      assetId: media.assetId,
      start: clip.timelineStartFrame,
      from: ref.sourceInFrame,
      to: ref.sourceOutFrame,
    }
  }
  // The moving graph only supports two clips and does not render marker metadata.
  if (movingClips.length && (track.clips.length > 2 || markers.length)) throw refuse()
  if (markers.length > 24 || (markers.length && (rate.num !== 30 || rate.den !== 1))) throw refuse()
  const milliseconds = (frame: number) => Math.round((frame * 1000) / 30)
  const chapters = markers.map((marker, index) => {
    if (
      !plainKeys(marker, 'id kind startFrame title') ||
      !('kind' in marker) ||
      marker.kind !== 'chapter' ||
      !('title' in marker) ||
      typeof marker.title !== 'string' ||
      !marker.title.trim() ||
      marker.title.length > 120 ||
      /[\r\n]/u.test(marker.title) ||
      marker.title.includes(String.fromCodePoint(0)) ||
      (index === 0
        ? marker.startFrame !== 0
        : marker.startFrame <= markers[index - 1].startFrame) ||
      marker.startFrame >= frames
    )
      throw refuse()
    return {
      title: marker.title,
      start: milliseconds(marker.startFrame),
      end: milliseconds(markers[index + 1]?.startFrame ?? frames),
    }
  })
  let subtitleText = ''
  if (hasCaptions) {
    const cues = movingClips.length
      ? nativeCaptionLayout(document)?.cues
      : convertedStillCaptionCues(document, frames)
    if (!cues?.length)
      throw editConflict(
        movingClips.length
          ? 'This footage does not have a supported manual caption span.'
          : 'Only the original plain-text caption span can be exported from this copy.',
      )
    subtitleText = segmentsToSrt(
      cues.map((cue) => ({
        id: cue.id,
        text: cue.text,
        startSeconds: milliseconds(cue.startFrame) / 1000,
        endSeconds: milliseconds(cue.endFrame) / 1000,
      })),
    )
  }
  if (pip)
    movingClips.push({
      assetId: pip.inset.assetId,
      from: pip.inset.from,
      to: pip.inset.to,
      leading: pip.inset.start,
    })
  return {
    segments,
    width,
    height,
    rate,
    frames,
    chapters,
    movingClips,
    subtitleText,
    soundtrack,
    pip,
  }
}

// Preserve the original private queue/profile identifier for saved still exports.
export const nativeStillProfile = 'native-still-v2' as const
export type NativeStillSnapshot = {
  format: typeof nativeStillProfile
  document: SavedDocument
  dependencies: Dependency[]
  hash: string
}

export function nativeStillDuration({ document }: NativeStillSnapshot) {
  const { frames, rate } = plan(document)
  return (frames * rate.den) / rate.num
}

export async function captureNativeStillSnapshot(
  payload: Payload,
  actor: SubmissionActor,
  projectId: string,
  revision: number,
): Promise<NativeStillSnapshot> {
  const saved = await readSavedVideoRenderInput(payload, actor, projectId, revision)
  const { history } = saved.document
  const document = {
    ...saved.document,
    history: { cursor: 0, versions: [history.versions[history.cursor]] },
  }
  const { segments, soundtrack, pip } = plan(document)
  const assets = new Set(segments.flatMap(({ assetId }) => (assetId ? [assetId] : [])))
  if (soundtrack) assets.add(soundtrack.assetId)
  if (pip) assets.add(pip.inset.assetId)
  const dependencies = saved.dependencies.filter(({ id }) => assets.has(id))
  if (dependencies.length !== assets.size) throw refuse()
  const data = { format: nativeStillProfile, document, dependencies }
  return { ...data, hash: editHash(data) }
}

export function verifyNativeStillSnapshot(
  snapshot: NativeStillSnapshot,
  actor: SubmissionActor,
  id: string,
  revision: number,
) {
  const { format, document, dependencies, hash } = snapshot
  const parsed = readVideoProjectDocument(document)
  if (
    format !== nativeStillProfile ||
    !parsed.ok ||
    document.id !== id ||
    document.revision !== revision ||
    !('siteId' in document) ||
    document.siteId !== actor.siteId ||
    !('ownerId' in document) ||
    document.ownerId !== actor.memberId ||
    !Array.isArray(dependencies) ||
    hash !== editHash({ format, document, dependencies })
  )
    throw editConflict('The queued video snapshot could not be verified.')
  return snapshot
}

export async function renderSavedStillTimeline(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  projectId: string,
  revision: number,
  directory: string,
  signal?: AbortSignal,
) {
  const snapshot = await captureNativeStillSnapshot(payload, actor, projectId, revision)
  return renderNativeStillSnapshot(payload, config, actor, snapshot, directory, signal)
}

export async function renderNativeStillSnapshot(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  { document, dependencies }: NativeStillSnapshot,
  directory: string,
  signal?: AbortSignal,
) {
  const deadline = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])])
  const {
    segments,
    width,
    height,
    rate,
    frames,
    chapters,
    movingClips,
    subtitleText,
    soundtrack,
    pip,
  } = plan(document)
  const assets = new Set(segments.flatMap(({ assetId }) => (assetId ? [assetId] : [])))
  if (soundtrack) assets.add(soundtrack.assetId)
  if (pip) assets.add(pip.inset.assetId)
  const pinned = dependencies.filter(({ id }) => assets.has(id))
  if (pinned.length !== assets.size) throw refuse()
  // Bounded original-backed cuts only. Keep the ordinary moving, composed
  // and PIP decoder caps untouched. Snapshot labels alone never raise a cap:
  // the server re-probes the owned pinned original before choosing the input.
  const [only] = movingClips
  const firstMedia = document.media[0]
  const sourceWidth = firstMedia && 'width' in firstMedia ? firstMedia.width : undefined
  const sourceHeight = firstMedia && 'height' in firstMedia ? firstMedia.height : undefined
  const sourceDuration = firstMedia?.durationFrames
  const boundedOriginalCut =
    width === 1280 &&
    height === 720 &&
    rate.num === 30 &&
    rate.den === 1 &&
    !pip &&
    !soundtrack &&
    !chapters.length &&
    !subtitleText &&
    movingClips.length === 1 &&
    segments.length === 1 &&
    only.leading === 0 &&
    only.to - only.from === frames &&
    frames <= 60 &&
    document.media.length === 1 &&
    firstMedia &&
    'assetId' in firstMedia &&
    firstMedia.assetId === only.assetId
      ? only
      : undefined
  const candidate4k =
    boundedOriginalCut && sourceWidth === 3840 && sourceHeight === 2160
      ? boundedOriginalCut
      : undefined
  const candidateLong =
    boundedOriginalCut &&
    sourceWidth === 1280 &&
    sourceHeight === 720 &&
    typeof sourceDuration === 'number' &&
    sourceDuration > 30 * 30
      ? boundedOriginalCut
      : undefined
  let longMaster: Awaited<ReturnType<typeof captureLongEditProxyMaster>> | undefined
  let proven4kAsset: string | undefined
  const channelCounts = new Map<string, number | undefined>()
  for (const clip of movingClips) {
    if (channelCounts.has(clip.assetId)) continue
    const source = await ownedEditSource(payload, actor, clip.assetId)
    const pin = pinned.find(({ id }) => id === clip.assetId)
    if (!pin || source.asset.publicPolicy !== 'private') throw refuse()
    deadline.throwIfAborted()
    if (candidate4k?.assetId === clip.assetId) {
      const master = await captureEditProxyMaster(payload, actor, clip.assetId, {
        start: clip.from,
        end: clip.to,
      })
      if (editHash(master.dependency) !== editHash(pin)) throw refuse()
      const proof = await inspectPrivateEditProxyWindow(payload, config, actor, master, deadline)
      if (
        proof.width !== 3840 ||
        proof.height !== 2160 ||
        proof.frameCount !== firstMedia.durationFrames ||
        proof.checksum !== pin.checksum
      )
        throw refuse()
      proven4kAsset = clip.assetId
      channelCounts.set(clip.assetId, undefined)
      continue
    }
    if (candidateLong?.assetId === clip.assetId) {
      longMaster = await captureLongEditProxyMaster(payload, config, actor, clip.assetId, {
        start: clip.from,
        end: clip.to,
      })
      if (editHash(longMaster.dependency) !== editHash(pin)) throw refuse()
      channelCounts.set(clip.assetId, undefined)
      continue
    }
    const proof = await verifyCfrSource(payload, actor, pin, rate)
    if (pip) {
      const layer = clip.assetId === pip.base.assetId ? pip.base : pip.inset
      if (
        proof.audioChannels ||
        !proof.picture.isUnrotatedBt709 ||
        proof.picture.width !== layer.sourceWidth ||
        proof.picture.height !== layer.sourceHeight ||
        proof.frameCount !== layer.sourceFrames ||
        proof.checksum !== layer.checksum
      )
        throw editConflict(
          'Picture-in-picture needs two verified silent, square-pixel SDR BT.709 videos.',
        )
    }
    channelCounts.set(clip.assetId, proof.audioChannels)
    if (movingClips.some(({ assetId, to }) => assetId === clip.assetId && to > proof.frameCount))
      throw editConflict('The saved clip exceeds its source.')
  }
  if (soundtrack) {
    const pin = pinned.find(({ id }) => id === soundtrack.assetId)
    const { asset } = await ownedEditSource(payload, actor, soundtrack.assetId)
    if (!pin || asset.kind !== 'audio' || asset.publicPolicy !== 'private')
      throw unsupportedSoundtrack()
    requireSoundtrackPin(pin)
  }
  const composed =
    Boolean(soundtrack || pip) ||
    (movingClips.length > 0 && segments.filter(({ assetId }) => assetId).length === 2)
  const moving = movingClips.length === 1 && !composed ? movingClips[0] : undefined
  const files = await materializeEditSources(payload, config, actor, pinned, directory, deadline)
  if (longMaster) {
    const original = files.get(longMaster.dependency.id)
    if (!original || original.mimeType !== 'video/mp4') throw refuse()
    const proof = await verifyLongEditExportSource(
      path.join(directory, original.filename),
      {
        versionKey: longMaster.versionKey,
        checksum: longMaster.dependency.checksum,
        size: longMaster.dependency.size,
      },
      config.payloadSecret,
      deadline,
    )
    if (proof.frames !== firstMedia.durationFrames || proof.frames < longMaster.window.end)
      throw refuse()
    channelCounts.set(longMaster.dependency.id, proof.audioChannels)
  }
  const pictureAudioChannels = Math.max(
    0,
    ...Array.from(channelCounts.values(), (count) => count ?? 0),
  )
  const audioChannels = Math.max(pictureAudioChannels, soundtrack ? 1 : 0)
  function mp4Input(assetId: string) {
    const source = files.get(assetId)
    if (!source || source.mimeType !== 'video/mp4') throw refuse()
    return [
      '-protocol_whitelist',
      'file',
      '-enable_drefs',
      '0',
      '-use_absolute_path',
      '0',
      '-f',
      'mov',
      '-threads',
      '1',
      '-max_pixels',
      // H.264 may decode a 2160-line display frame with macroblock padding.
      assetId === proven4kAsset ? '8355840' : '2073600',
      ...(assetId === proven4kAsset || assetId === longMaster?.dependency.id
        ? ['-max_alloc', '67108864']
        : []),
      '-i',
      path.join(directory, source.filename),
    ]
  }
  const black = Buffer.alloc(width * height * 3)
  async function stillRgb(assetId: string) {
    deadline.throwIfAborted()
    const source = files.get(assetId)
    if (!source || !['image/png', 'image/jpeg', 'image/webp'].includes(source.mimeType))
      throw refuse()
    const decoder = sharp(path.join(directory, source.filename), { limitInputPixels: 33_554_432 })
    const evidence = await decoder.metadata()
    if ((evidence.pages ?? 1) !== 1 || !['png', 'jpeg', 'webp'].includes(evidence.format ?? ''))
      throw refuse()
    const rgb = await decoder
      .resize(width, height, { fit: 'contain', background: '#000000' })
      .flatten({ background: '#000000' })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer()
    if (rgb.length !== black.length) throw refuse()
    return rgb
  }

  async function* rgbFrames() {
    for (const { assetId, frames } of segments) {
      const rgb = assetId ? await stillRgb(assetId) : black
      for (let frame = 0; frame < frames; frame++) {
        deadline.throwIfAborted()
        yield rgb
      }
    }
  }

  const output = path.join(directory, movingClips.length ? 'native-clip.mp4' : 'native-still.mp4')
  const fps = `${rate.num}/${rate.den}`
  const samples = (frame: number) => Math.round((frame * rate.den * 48_000) / rate.num)
  const outputSamples = samples(frames)
  const fit = [
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
    'setsar=1',
  ].join(',')
  const timestamps = `settb=expr=${rate.den}/${rate.num},setpts=N`
  const graph: string[] = []
  const composedInputs: string[] = []
  let composedInputCount = 0
  if (pip) {
    const { base, inset } = compilePipFrameClock(pip)
    const { frames: length } = pip
    const { x, y, width: w, height: h } = pip.inset.rect
    composedInputs.push(...mp4Input(base.assetId), ...mp4Input(inset.assetId))
    composedInputCount = 2
    graph.push(
      `[0:v:0]trim=start_frame=${base.from}:end_frame=${base.to},${timestamps},setsar=1[base]`,
      `[1:v:0]trim=start_frame=${inset.from}:end_frame=${inset.to},scale=${w}:${h}:flags=bilinear,${timestamps}+${inset.start},setsar=1[inset]`,
      `[base][inset]overlay=x=${x}:y=${y}:eof_action=pass:repeatlast=0:enable='gte(n,${inset.start})*lt(n,${inset.end})',trim=end_frame=${length},${timestamps},setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[picture]`,
    )
  } else if (composed) {
    const layout = audioChannels === 2 ? 'stereo' : 'mono'
    const labels: string[] = []
    let start = 0
    let movingIndex = 0
    for (const { assetId, kind, frames: length } of segments) {
      const index = labels.length
      const clip = kind === 'video' ? movingClips[movingIndex++] : undefined
      let video: string
      if (clip) {
        composedInputs.push(...mp4Input(clip.assetId))
        video = `[${composedInputCount}:v:0]trim=start_frame=${clip.from}:end_frame=${clip.to},${fit}`
      } else if (kind === 'image' && assetId) {
        // Decode and normalize through the same bounded still path used for
        // all-image exports. FFmpeg receives only one generated raw frame.
        const source = await ownedEditSource(payload, actor, assetId)
        if (source.asset.publicPolicy !== 'private') throw refuse()
        const still = path.join(directory, `native-still-${composedInputCount}.rgb`)
        await writeFile(still, await stillRgb(assetId), {
          flag: 'wx',
          mode: 0o600,
          signal: deadline,
        })
        composedInputs.push(
          '-protocol_whitelist',
          'file',
          '-f',
          'rawvideo',
          '-pixel_format',
          'rgb24',
          '-video_size',
          `${width}x${height}`,
          '-framerate',
          fps,
          '-i',
          still,
        )
        video = `[${composedInputCount}:v:0]loop=loop=-1:size=1:start=0,trim=end_frame=${length},setsar=1`
      } else {
        video = `color=c=black:s=${width}x${height}:r=${fps},trim=end_frame=${length}`
      }
      graph.push(`${video},format=yuv420p,${timestamps}[v${index}]`)
      if (pictureAudioChannels) {
        const lengthSamples = samples(start + length) - samples(start)
        const inputAudio =
          clip && channelCounts.get(clip.assetId)
            ? `[${composedInputCount}:a:0]aresample=48000:first_pts=0,atrim=start_sample=${samples(clip.from)}:end_sample=${samples(clip.to)},asetpts=N/SR/TB,apad=whole_len=${lengthSamples}`
            : `anullsrc=r=48000:cl=${layout}`
        graph.push(
          `${inputAudio},atrim=end_sample=${lengthSamples},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=${layout},asetpts=N/SR/TB[a${index}]`,
        )
      }
      labels.push(`[v${index}]${pictureAudioChannels ? `[a${index}]` : ''}`)
      if (assetId) composedInputCount++
      start += length
    }
    graph.push(
      `${labels.join('')}concat=n=${labels.length}:v=1:a=${pictureAudioChannels ? 1 : 0}[sequence]${pictureAudioChannels ? (soundtrack ? '[picture-sound]' : '[sound]') : ''}`,
      `[sequence]${timestamps}[picture]`,
    )
  }
  if (soundtrack) {
    const layout = audioChannels === 2 ? 'stereo' : 'mono'
    const materialized = files.get(soundtrack.assetId)
    if (!materialized) throw unsupportedSoundtrack()
    const { frames: sourceFrames, pcm } = await readSoundtrackPcm(
      path.join(directory, materialized.filename),
      deadline,
    )
    if (soundtrack.to > sourceFrames) throw unsupportedSoundtrack()
    const [sound] = buildFramePlan({ numerator: 30n, denominator: 1n }, BigInt(frames), [
      {
        id: 'soundtrack',
        kind: 'sound',
        clips: [
          {
            id: 'soundtrack',
            mediaId: soundtrack.assetId,
            start: BigInt(soundtrack.start),
            end: BigInt(soundtrack.start + soundtrack.to - soundtrack.from),
            sourceIn: BigInt(soundtrack.from),
            sourceFrames: BigInt(sourceFrames),
          },
        ],
      },
    ]).audioBetween(0n, BigInt(frames))
    const raw = path.join(directory, 'native-soundtrack.pcm')
    await writeFile(raw, pcm, { flag: 'wx', mode: 0o600, signal: deadline })
    composedInputs.push(
      '-protocol_whitelist',
      'file',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-i',
      raw,
    )
    graph.push(
      `[${composedInputCount}:a:0]atrim=start_sample=${sound.source.start}:end_sample=${sound.source.end},asetpts=N/SR/TB,adelay=${sound.output.start}S:all=1,apad=whole_len=${outputSamples},atrim=end_sample=${outputSamples},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=${layout},asetpts=N/SR/TB${pictureAudioChannels ? '[soundtrack]' : '[sound]'}`,
    )
    composedInputCount++
    if (pictureAudioChannels)
      graph.push(
        // Fixed equal headroom avoids clipping with two full-scale inputs.
        `[picture-sound][soundtrack]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,volume=0.5,atrim=end_sample=${outputSamples},asetpts=N/SR/TB[sound]`,
      )
  }
  const chapterFile = path.join(directory, 'native-chapters.txt')
  if (chapters.length)
    await writeFile(
      chapterFile,
      ';FFMETADATA1\n' +
        chapters
          .map(
            ({ start, end, title }) =>
              `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${start}\nEND=${end}\ntitle=${title.replace(/[\\;#=]/g, '\\$&')}\n`,
          )
          .join(''),
      { flag: 'wx' },
    )
  const mediaInputCount = composed ? composedInputCount : 1
  const subtitleInputIndex = mediaInputCount + (chapters.length ? 1 : 0)
  const subtitleFile = path.join(directory, 'native-captions.srt')
  if (subtitleText)
    await writeFile(subtitleFile, subtitleText, { flag: 'wx', mode: 0o600, signal: deadline })
  const pictureInputs = composed
    ? composedInputs
    : moving
      ? mp4Input(moving.assetId)
      : [
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          '-video_size',
          `${width}x${height}`,
          '-framerate',
          fps,
          '-i',
          'pipe:0',
        ]
  // FFmpeg applies output options to the next output. All chapter and
  // subtitle inputs must be declared before filtering and frame-rate options.
  const pictureFilters = composed
    ? [
        '-filter_complex_threads',
        '1',
        '-filter_complex',
        graph.join(';'),
        '-r',
        fps,
        '-fps_mode',
        'cfr',
      ]
    : moving
      ? [
          '-filter_threads',
          '1',
          '-vf',
          [
            `trim=start_frame=${moving.from}:end_frame=${moving.to}`,
            'setpts=PTS-STARTPTS',
            fit,
            `tpad=start=${moving.leading}:stop=${frames - moving.leading - (moving.to - moving.from)}:color=black`,
            // Assign every decoded frame and gap the exact timeline tick.
            timestamps,
            ...(proven4kAsset || longMaster
              ? ['setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709']
              : []),
          ].join(','),
          '-r',
          fps,
          '-fps_mode',
          'cfr',
        ]
      : []
  const encoder = spawn(
    resolveFfmpegBinary(),
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-n',
      ...(proven4kAsset || longMaster ? ['-xerror'] : []),
      ...pictureInputs,
      ...(chapters.length
        ? ['-protocol_whitelist', 'file', '-f', 'ffmetadata', '-i', chapterFile]
        : []),
      ...(subtitleText ? ['-protocol_whitelist', 'file', '-f', 'srt', '-i', subtitleFile] : []),
      ...pictureFilters,
      '-map',
      composed ? '[picture]' : '0:v:0',
      ...(subtitleText
        ? [
            '-map',
            `${subtitleInputIndex}:s:0`,
            '-c:s',
            'mov_text',
            '-metadata:s:s:0',
            'language=eng',
            '-metadata:s:s:0',
            'handler_name=Creator captions',
            '-disposition:s:0',
            'default',
          ]
        : []),
      '-map_metadata',
      chapters.length ? '1' : '-1',
      '-map_chapters',
      chapters.length ? '1' : '-1',
      ...(composed && audioChannels
        ? ['-map', '[sound]', '-c:a', 'aac', '-ar', '48000']
        : moving && audioChannels
          ? [
              '-map',
              '0:a:0',
              '-af',
              [
                'aresample=48000:first_pts=0',
                `atrim=start_sample=${samples(moving.from)}:end_sample=${samples(moving.to)}`,
                'asetpts=N/SR/TB',
                `adelay=${samples(moving.leading)}S:all=1`,
                `apad=whole_len=${outputSamples}`,
                `atrim=end_sample=${outputSamples}`,
              ].join(','),
              '-c:a',
              'aac',
              '-ar',
              '48000',
            ]
          : ['-an']),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      ...(pip || proven4kAsset || longMaster
        ? [
            '-colorspace',
            'bt709',
            '-color_primaries',
            'bt709',
            '-color_trc',
            'bt709',
            '-color_range',
            'tv',
          ]
        : []),
      '-threads:v',
      '2',
      ...(audioChannels ? ['-movie_timescale', '48000'] : []),
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: [composed || moving ? 'ignore' : 'pipe', 'ignore', 'pipe'], signal: deadline },
  )
  encoder.stderr?.resume()
  const exited = new Promise<void>((resolve, reject) => {
    encoder.once('error', reject)
    encoder.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error('The native video encoder did not finish.')),
    )
  })
  try {
    if (composed || moving) await exited
    else {
      if (!encoder.stdin) throw refuse()
      await Promise.all([
        pipeline(Readable.from(rgbFrames()), encoder.stdin, { signal: deadline }),
        exited,
      ])
    }
  } finally {
    if (encoder.exitCode === null && encoder.signalCode === null) encoder.kill()
    await exited.catch(() => undefined)
  }
  const { stdout } = await exec(
    resolveFfprobeBinary(),
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-count_frames',
      '-show_chapters',
      '-show_entries',
      'stream=codec_type,nb_read_frames,width,height,avg_frame_rate,codec_name,start_pts,time_base,duration_ts,channels,sample_rate,pix_fmt,color_range,color_space,color_transfer,color_primaries:chapter=start_time,end_time:chapter_tags=title',
      '-of',
      'json',
      output,
    ],
    { signal: deadline, maxBuffer: 256 * 1024 },
  )
  const evidence = JSON.parse(stdout)
  type OutputStream = {
    codec_type?: string
    codec_name?: string
    nb_read_frames?: string
    width?: number
    height?: number
    avg_frame_rate?: string
    start_pts?: number
    time_base?: string
    duration_ts?: number
    channels?: number
    sample_rate?: string
    pix_fmt?: string
    color_range?: string
    color_space?: string
    color_transfer?: string
    color_primaries?: string
  }
  const streams = (evidence.streams ?? []) as OutputStream[]
  const stream = streams.find(({ codec_type }) => codec_type === 'video')
  const audio = streams.filter(({ codec_type }) => codec_type === 'audio')
  const soundVerified = audioChannels
    ? audio.length === 1 &&
      audio[0].codec_name === 'aac' &&
      audio[0].channels === audioChannels &&
      audio[0].sample_rate === '48000' &&
      audio[0].time_base === '1/48000' &&
      audio[0].start_pts === 0 &&
      audio[0].duration_ts === outputSamples
    : audio.length === 0
  const subtitles = streams.filter(({ codec_type }) => codec_type === 'subtitle')
  if (subtitleText) {
    if (subtitles.length !== 1 || subtitles[0].codec_name !== 'mov_text')
      throw editConflict('The native render could not verify the selectable caption stream.')
    const { stdout: decoded } = await exec(
      resolveFfmpegBinary(),
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-i',
        output,
        '-map',
        '0:s:0',
        '-c:s',
        'srt',
        '-f',
        'srt',
        'pipe:1',
      ],
      { signal: deadline, maxBuffer: 256 * 1024 },
    )
    if (decoded.trimEnd() !== subtitleText.trimEnd())
      throw editConflict('The native render could not verify the caption text and timing.')
  } else if (subtitles.length) throw refuse()
  const exactDuration = () => {
    if (
      !stream ||
      !Number.isSafeInteger(stream.duration_ts) ||
      typeof stream.time_base !== 'string' ||
      !/^[1-9]\d{0,8}\/[1-9]\d{0,8}$/.test(stream.time_base)
    )
      return false
    const [numerator, denominator] = stream.time_base.split('/').map(BigInt)
    return BigInt(stream.duration_ts!) * numerator * 30n === BigInt(frames) * denominator
  }
  const chapterEvidence = evidence.chapters ?? []
  if (
    !soundVerified ||
    Boolean(
      (proven4kAsset || longMaster) &&
        (streams.length !== 1 + (audioChannels ? 1 : 0) || !exactDuration()),
    ) ||
    ((pip || proven4kAsset || longMaster) &&
      (stream?.start_pts !== 0 ||
        stream.pix_fmt !== 'yuv420p' ||
        stream.color_range !== 'tv' ||
        stream.color_space !== 'bt709' ||
        stream.color_transfer !== 'bt709' ||
        stream.color_primaries !== 'bt709')) ||
    stream?.codec_name !== 'h264' ||
    Number(stream.nb_read_frames) !== frames ||
    stream.avg_frame_rate !== fps ||
    stream.width !== width ||
    stream.height !== height ||
    chapterEvidence.length !== chapters.length ||
    chapters.some(({ title, start, end }, index) => {
      const marker = chapterEvidence[index]
      return (
        marker?.tags?.title !== title ||
        Math.round(Number(marker.start_time) * 1000) !== start ||
        Math.round(Number(marker.end_time) * 1000) !== end
      )
    })
  )
    throw editConflict('The native render did not verify against the saved timeline.')
  if (longMaster) {
    const current = await captureLongEditProxyMaster(
      payload,
      config,
      actor,
      longMaster.dependency.id,
      longMaster.window,
    )
    if (editHash(current) !== editHash(longMaster)) throw refuse()
    deadline.throwIfAborted()
  }
  return { output, frames, width, height, fps }
}
