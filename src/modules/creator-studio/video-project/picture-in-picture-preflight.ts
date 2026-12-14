import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Payload } from 'payload'
import { loadConfig } from '../../core/config'
import { resolveFfprobeBinary } from '../../media/ffmpeg'
import { tryWithExecutionLock } from '../../operations/execution-lock'
import { editConflict, ownedEditSource, type Dependency } from '../media-edit-projects'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'
import { readSavedVideoRenderInput } from './video-project-store'
import { readPictureInPictureLayout } from './picture-in-picture-layout'
import {
  pipFitsDecodedBudget,
  pipMaxInputBytes,
  readPipAvcDescription,
  readPipPackets,
  type PipIndexedSource,
  type PipPreviewIndex,
} from './picture-in-picture-index'

import { readPipDecodeWindows } from './picture-in-picture-window'

const exec = promisify(execFile)
const unavailable = () =>
  editConflict(
    'This saved video pair cannot be verified for picture-in-picture preview. You can still try exporting the saved timeline.',
  )

type Layer = NonNullable<ReturnType<typeof readPictureInPictureLayout>>['base']

async function indexSource(
  location: string,
  layer: Layer,
  pin: Dependency,
  signal: AbortSignal,
): Promise<PipIndexedSource> {
  async function probe(fields: string[]) {
    const { stdout, stderr } = await exec(
      resolveFfprobeBinary(),
      [
        '-v',
        'error',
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
        '-max_alloc',
        '67108864',
        ...fields,
        '-of',
        'json',
        location,
      ],
      { signal, maxBuffer: 96 * 1024 },
    )
    if (stderr.trim()) throw unavailable()
    return JSON.parse(stdout)
  }

  // These separate calls deliberately never combine show_data with show_packets.
  // No raw source chunks are returned to the caller in the index response.
  const metadata = await probe([
    '-show_streams',
    '-show_data',
    '-show_entries',
    'stream=codec_type,codec_name,codec_tag_string,width,height,pix_fmt,sample_aspect_ratio,color_range,color_space,color_transfer,color_primaries,avg_frame_rate,time_base,start_pts,nb_frames,extradata,extradata_size:stream_side_data=rotation',
  ])
  const [stream] = metadata.streams ?? []
  if (
    metadata.streams?.length !== 1 ||
    !stream ||
    stream.codec_type !== 'video' ||
    stream.codec_name !== 'h264' ||
    stream.codec_tag_string !== 'avc1' ||
    stream.width !== layer.sourceWidth ||
    stream.height !== layer.sourceHeight ||
    stream.pix_fmt !== 'yuv420p' ||
    stream.sample_aspect_ratio !== '1:1' ||
    stream.color_range !== 'tv' ||
    stream.color_space !== 'bt709' ||
    stream.color_transfer !== 'bt709' ||
    stream.color_primaries !== 'bt709' ||
    stream.avg_frame_rate !== '30/1' ||
    stream.start_pts !== 0 ||
    String(stream.nb_frames) !== String(layer.sourceFrames) ||
    (stream.side_data_list ?? []).some(
      (side: { rotation?: number }) => side.rotation !== undefined && side.rotation !== 0,
    )
  )
    throw unavailable()
  const avc = readPipAvcDescription(stream.extradata)
  if (!avc || avc.description.length !== stream.extradata_size) throw unavailable()
  const table = await probe([
    '-select_streams',
    'v:0',
    '-show_packets',
    '-show_entries',
    'packet=pos,size,pts,dts,flags',
  ])
  const packets = readPipPackets(table.packets, stream.time_base, layer.sourceFrames, pin.size)
  if (!packets) throw unavailable()
  return {
    assetId: layer.assetId,
    checksum: pin.checksum,
    bytes: pin.size,
    width: layer.sourceWidth,
    height: layer.sourceHeight,
    ...avc,
    packets,
  }
}

/** The only input is a project and its saved revision. The media paths, sizes
 * and digests are resolved from that owned checkpoint, not request metadata. */
export async function preflightPictureInPicture(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  input: Record<string, unknown>,
  requestSignal: AbortSignal,
): Promise<PipPreviewIndex> {
  const revision = input.revision
  if (
    Object.keys(input).some((key) => key !== 'action' && key !== 'revision') ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw unavailable()
  const { document, dependencies } = await readSavedVideoRenderInput(payload, actor, id, revision)
  const layout = readPictureInPictureLayout(document)
  if (!layout) throw unavailable()
  const layers = [layout.base, layout.inset]
  const dimensions = layers.map(({ sourceWidth, sourceHeight, sourceFrames }) => ({
    width: sourceWidth,
    height: sourceHeight,
    frames: sourceFrames,
  }))
  const wholeSource = pipFitsDecodedBudget(dimensions)
  // The old full-buffer profile stays unchanged. The alternative is checked
  // against actual private bytes and exact IDR windows below.
  if (!wholeSource && !pipFitsDecodedBudget(dimensions.map((x) => ({ ...x, frames: 1 }))))
    throw unavailable()
  const pins = layers.map((layer) => dependencies.find(({ id: asset }) => asset === layer.assetId))
  if (
    !pins.every((pin, i): pin is Dependency =>
      Boolean(
        pin &&
          pin.checksum === layers[i].checksum &&
          pin.mimeType === 'video/mp4' &&
          Number.isSafeInteger(pin.size) &&
          pin.size > 0 &&
          pin.size <= pipMaxInputBytes,
      ),
    )
  )
    throw unavailable()
  const indexed = await tryWithExecutionLock(payload, 'creator-pip-preview-index', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'creator-pip-preview-'))
    try {
      const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(10_000)])
      for (const { id: assetId } of pins) {
        const { asset } = await ownedEditSource(payload, actor, assetId)
        if (asset.publicPolicy !== 'private') throw unavailable()
      }
      const sources = await materializeEditSources(
        payload,
        loadConfig(),
        actor,
        pins,
        directory,
        signal,
      )
      const [base, inset] = [sources.get(pins[0].id), sources.get(pins[1].id)]
      if (!base || !inset) throw unavailable()
      const locations = [path.join(directory, base.filename), path.join(directory, inset.filename)]
      const first = await indexSource(locations[0], layout.base, pins[0], signal)
      const second = await indexSource(locations[1], layout.inset, pins[1], signal)
      if (!wholeSource) {
        let i = 0
        const maxFrames: number[] = []
        for (const source of [first, second]) {
          const bytes = await readFile(locations[i++], { signal })
          if (bytes.byteLength !== source.bytes) throw unavailable()
          const windows = readPipDecodeWindows(source.packets, bytes)
          if (!windows) throw unavailable()
          maxFrames.push(Math.max(...windows.map(({ packets }) => packets.length)))
        }
        if (!pipFitsDecodedBudget(dimensions.map((x, i) => ({ ...x, frames: maxFrames[i] }))))
          throw unavailable()
      }
      return { revision, base: first, inset: second }
    } catch {
      throw unavailable()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  if (!indexed.acquired) throw editConflict('Another preview is being checked. Try again shortly.')
  // Don't hand an obsolete pair to a client if another editor saved meanwhile.
  await readSavedVideoRenderInput(payload, actor, id, revision)
  return indexed.value
}
