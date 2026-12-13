import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { Payload } from 'payload'
import sharp from 'sharp'
import type { AppConfig } from '../../core/config'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../media/ffmpeg'
import { editConflict } from '../media-edit-projects'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'
import { readSavedVideoRenderInput } from './video-project-store'

type SavedDocument = Awaited<ReturnType<typeof readSavedVideoRenderInput>>['document']
type Segment = { frames: number; assetId?: string }
const exec = promisify(execFile)
const plainKeys = (object: object, keys: string) =>
  Object.keys(object).every((key) => keys.split(' ').includes(key))
const refuse = () => editConflict('This renderer supports one short track of still images only.')

function plan(document: SavedDocument) {
  if (
    document.sequences.length !== 1 ||
    !plainKeys(
      document,
      'schema schemaVersion id siteId ownerId title createdAt updatedAt revision history media sequences activeSequenceId renderPresets metadata provenance',
    )
  )
    throw refuse()
  const sequence = document.sequences[0]
  const { rate, tracks } = sequence
  const presets =
    'renderPresets' in document && Array.isArray(document.renderPresets)
      ? document.renderPresets
      : []
  const preset = presets[0]
  const width = 'width' in sequence ? Number(sequence.width) : 0
  const height = 'height' in sequence ? Number(sequence.height) : 0
  if (
    !plainKeys(sequence, 'id name rate width height durationFrames tracks') ||
    tracks.length !== 1 ||
    !preset ||
    presets.length !== 1 ||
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
  let cursor = 0
  for (const clip of track.clips) {
    if (
      !plainKeys(clip, 'id timelineStartFrame durationFrames mediaRef') ||
      !clip.mediaRef ||
      clip.mediaRef.sourceInFrame !== 0 ||
      clip.mediaRef.sourceOutFrame !== clip.durationFrames
    )
      throw refuse()
    const media = document.media.find((item) => item.mediaId === clip.mediaRef?.mediaId)
    if (
      !media ||
      !('kind' in media) ||
      media.kind !== 'image' ||
      !('assetId' in media) ||
      typeof media.assetId !== 'string'
    )
      throw refuse()
    const gap = clip.timelineStartFrame - cursor
    if (gap < 0) throw refuse()
    if (gap) segments.push({ frames: gap })
    segments.push({ frames: clip.durationFrames, assetId: media.assetId })
    cursor = clip.timelineStartFrame + clip.durationFrames
  }
  const frames = sequence.durationFrames ?? cursor
  if (frames < cursor || frames > 240) throw refuse()
  if (frames > cursor) segments.push({ frames: frames - cursor })
  return { segments, width, height, rate, frames }
}

/** Internal proof slice. The caller supplies its own isolated temporary directory.
 * No browser download, render job, or v1 fallback is registered here. */
export async function renderSavedStillTimeline(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  projectId: string,
  revision: number,
  directory: string,
  signal?: AbortSignal,
) {
  const deadline = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])])
  const { document, dependencies } = await readSavedVideoRenderInput(
    payload,
    actor,
    projectId,
    revision,
  )
  const { segments, width, height, rate, frames } = plan(document)
  const assets = new Set(segments.flatMap(({ assetId }) => (assetId ? [assetId] : [])))
  const pinned = dependencies.filter(({ id }) => assets.has(id))
  if (pinned.length !== assets.size) throw refuse()
  const files = await materializeEditSources(payload, config, actor, pinned, directory, deadline)
  const black = Buffer.alloc(width * height * 3)
  async function* rgbFrames() {
    for (const { assetId, frames } of segments) {
      deadline.throwIfAborted()
      let rgb = black
      if (assetId) {
        const source = files.get(assetId)
        if (!source || !['image/png', 'image/jpeg', 'image/webp'].includes(source.mimeType))
          throw refuse()
        const decoder = sharp(path.join(directory, source.filename), {
          limitInputPixels: 33_554_432,
        })
        const evidence = await decoder.metadata()
        if ((evidence.pages ?? 1) !== 1 || !['png', 'jpeg', 'webp'].includes(evidence.format ?? ''))
          throw refuse()
        rgb = await decoder
          .resize(width, height, { fit: 'contain', background: '#000000' })
          .flatten({ background: '#000000' })
          .toColourspace('srgb')
          .removeAlpha()
          .raw()
          .toBuffer()
        if (rgb.length !== black.length) throw refuse()
      }
      for (let frame = 0; frame < frames; frame++) {
        deadline.throwIfAborted()
        yield rgb
      }
    }
  }

  const output = path.join(directory, 'native-still.mp4')
  const fps = `${rate.num}/${rate.den}`
  const encoder = spawn(
    resolveFfmpegBinary(),
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-n',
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
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-threads:v',
      '2',
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], signal: deadline },
  )
  encoder.stderr.resume()
  const exited = new Promise<void>((resolve, reject) => {
    encoder.once('error', reject)
    encoder.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error('The native still encoder did not finish.')),
    )
  })
  try {
    await Promise.all([
      pipeline(Readable.from(rgbFrames()), encoder.stdin, { signal: deadline }),
      exited,
    ])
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
      '-select_streams',
      'v:0',
      '-count_frames',
      '-show_entries',
      'stream=nb_read_frames,width,height,avg_frame_rate,codec_name',
      '-of',
      'json',
      output,
    ],
    { signal: deadline, maxBuffer: 256 * 1024 },
  )
  const stream = JSON.parse(stdout).streams?.[0]
  if (
    stream?.codec_name !== 'h264' ||
    Number(stream.nb_read_frames) !== frames ||
    stream.avg_frame_rate !== fps ||
    stream.width !== width ||
    stream.height !== height
  )
    throw editConflict('The native render did not verify against the saved timeline.')
  return { output, frames, width, height, fps }
}
