import { longEditSamplesPerFrame } from './long-edit-audio-clock'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Payload } from 'payload'
import type { AppConfig } from '../../core/config'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../media/ffmpeg'
import { mediaStorage } from '../../media/storage'
import { tryWithExecutionLock } from '../../operations/execution-lock'
import {
  editConflict,
  editHash,
  ownedEditSource,
  requireEdit,
  type Dependency,
} from '../media-edit-projects'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'
import {
  isAuthenticLongEditSourceReceipt,
  qualifyLongEditProxySnapshot,
  readLongEditProxySnapshotWindow,
} from './long-edit-proxy-snapshot'
import { reuseLongEditSourceReceipt } from './long-edit-proxy-receipts'
import { longEditProxyMaxFrames, longEditProxyMaxSourceBytes } from './long-edit-proxy-window'
import { pipMaxInputBytes, readPipAvcDescription, readPipPackets } from './picture-in-picture-index'
import { readPipDecodeWindows } from './picture-in-picture-window'

const exec = promisify(execFile)
const profile = 'creator-avc-idr6-cfr30-sdr-360p-v1'
const longProfile = 'creator-avc-idr6-cfr30-sdr-360p-long-local-v1'
const workerLock = 'creator-edit-proxy:engine'
const maxFrames = 360
const maxWindow = 60
const maxSourceBytes = 80 * 1024 * 1024
const unavailable = () =>
  editConflict('This private video window cannot be verified for an editing copy.')

type Interval = Readonly<{ start: number; end: number }>
type MasterPin = Readonly<{
  site: string
  owner: string
  dependency: Dependency
  window: Interval
  profile: typeof profile
}>

/** Narrow worker snapshot, not a public input contract. Resolve the real original
 * before writing any task payload; caller metadata is never copied into the pin. */
export async function captureEditProxyMaster(
  payload: Payload,
  actor: SubmissionActor,
  assetId: string,
  window: Interval,
): Promise<MasterPin> {
  checkWindow(window)
  const { quota } = await requireEdit(payload, actor)
  if (!quota.processingMinutes || quota.processingMinutes < (window.end - window.start) / 1800)
    throw unavailable()
  const { dependency, asset } = await ownedEditSource(payload, actor, assetId)
  if (
    asset.publicPolicy !== 'private' ||
    dependency.mimeType !== 'video/mp4' ||
    dependency.size > maxSourceBytes
  )
    throw unavailable()
  return { site: actor.siteId, owner: actor.memberId, profile, dependency, window: { ...window } }
}

type LongMasterPin = Omit<MasterPin, 'profile'> &
  Readonly<{
    profile: typeof longProfile
    versionKey: string
  }>
export type EditProxyMaster = MasterPin | LongMasterPin

export function isLongEditProxyMaster(pin: EditProxyMaster): pin is LongMasterPin {
  return pin.profile === longProfile
}

/** Metadata only: called at admission; no stream reads or FFmpeg on HTTP. */
export async function captureLongEditProxyMaster(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  assetId: string,
  window: Interval,
): Promise<LongMasterPin> {
  checkWindow(window, longEditProxyMaxFrames)
  const { dependency, pin } = await captureLongLocalEditSource(payload, config, actor, assetId)
  return {
    site: actor.siteId,
    owner: actor.memberId,
    profile: longProfile,
    dependency,
    window: { ...window },
    versionKey: pin.versionKey,
  }
}

function checkWindow(window: Interval, frameLimit = maxFrames) {
  if (
    !window ||
    Object.keys(window).length !== 2 ||
    ![window.start, window.end].every(Number.isSafeInteger) ||
    window.start < 0 ||
    window.end <= window.start ||
    window.end > frameLimit ||
    window.end - window.start > maxWindow
  )
    throw unavailable()
}
const inputArgs = [
  '-protocol_whitelist',
  'file',
  '-enable_drefs',
  '0',
  '-use_absolute_path',
  '0',
  '-max_alloc',
  '67108864',
  '-probesize',
  '5000000',
  '-analyzeduration',
  '5000000',
  '-f',
  'mov',
  '-threads',
  '2',
]
const fields =
  'stream=codec_type,codec_name,codec_tag_string,width,height,pix_fmt,sample_aspect_ratio,color_range,color_space,color_transfer,color_primaries,avg_frame_rate,time_base,start_pts,nb_frames,extradata,extradata_size:stream_side_data=rotation'
const colour = 'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
const sha = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

async function probe(input: string, options: readonly string[], signal: AbortSignal) {
  const result = await exec(
    resolveFfprobeBinary(),
    ['-v', 'error', ...inputArgs, ...options, '-of', 'json', input],
    { signal, maxBuffer: 128 * 1024 },
  )
  if (result.stderr.trim()) throw unavailable()
  return JSON.parse(result.stdout)
}

function readStream(raw: unknown, width?: number, height?: number) {
  if (!Array.isArray(raw) || raw.length !== 1) throw unavailable()
  const [s] = raw
  const frames = Number(s?.nb_frames)
  if (
    !s ||
    s.codec_type !== 'video' ||
    s.codec_name !== 'h264' ||
    s.codec_tag_string !== 'avc1' ||
    !Number.isSafeInteger(s.width) ||
    !Number.isSafeInteger(s.height) ||
    s.width < 640 ||
    s.height < 360 ||
    s.width > 3840 ||
    s.height > 2160 ||
    s.width % 2 ||
    s.height % 2 ||
    s.width * 9 !== s.height * 16 ||
    (width !== undefined && (s.width !== width || s.height !== height)) ||
    s.pix_fmt !== 'yuv420p' ||
    s.sample_aspect_ratio !== '1:1' ||
    s.color_range !== 'tv' ||
    s.color_space !== 'bt709' ||
    s.color_transfer !== 'bt709' ||
    s.color_primaries !== 'bt709' ||
    s.avg_frame_rate !== '30/1' ||
    s.start_pts !== 0 ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > maxFrames ||
    typeof s.time_base !== 'string' ||
    !/^[1-9]\d{0,8}\/[1-9]\d{0,8}$/.test(s.time_base) ||
    (s.side_data_list ?? []).some(
      (x: { rotation?: number }) => x.rotation !== undefined && x.rotation !== 0,
    )
  )
    throw unavailable()
  return { ...s, frames } as {
    frames: number
    time_base: string
    width: number
    height: number
    extradata?: string
    extradata_size?: number
  }
}

function verifyMasterPackets(raw: unknown, timeBase: string, count: number) {
  if (!Array.isArray(raw) || raw.length !== count) throw unavailable()
  const [num, den] = timeBase.split('/').map(BigInt)
  const seen = new Set<number>()
  let dts = -Infinity
  for (const item of raw) {
    if (
      !item ||
      !Number.isSafeInteger(item.pts) ||
      item.pts < 0 ||
      !Number.isSafeInteger(item.dts) ||
      item.dts <= dts
    )
      throw unavailable()
    const n = BigInt(item.pts) * num * 30n
    if (n % den || n / den >= BigInt(count)) throw unavailable()
    const position = Number(n / den)
    if (seen.has(position)) throw unavailable()
    seen.add(position)
    dts = item.dts
  }
}

/** One validation path for authoring metadata and worker rendering. It verifies
 * the same owned source bytes and timing, under the same bounded worker lock. */
async function withVerifiedEditProxySource<T>(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  pin: MasterPin,
  requestSignal: AbortSignal,
  consume: (
    input: string,
    directory: string,
    source: ReturnType<typeof readStream>,
    signal: AbortSignal,
  ) => Promise<T>,
) {
  if (!pin || pin.site !== actor.siteId || pin.owner !== actor.memberId || pin.profile !== profile)
    throw unavailable()
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(30_000)])
  signal.throwIfAborted()
  async function samePin() {
    const current = await captureEditProxyMaster(payload, actor, pin.dependency.id, pin.window)
    if (editHash(current) !== editHash(pin)) throw unavailable()
  }
  await samePin()
  const attempt = await tryWithExecutionLock(payload, workerLock, async () => {
    signal.throwIfAborted()
    const directory = await mkdtemp(path.join(tmpdir(), 'renegade-edit-proxy-'))
    try {
      const files = await materializeEditSources(
        payload,
        config,
        actor,
        [pin.dependency],
        directory,
        signal,
      )
      const location = files.get(pin.dependency.id)
      if (!location) throw unavailable()
      const input = path.join(directory, location.filename)
      const metadata = await probe(input, ['-show_streams', '-show_entries', fields], signal)
      const source = readStream(metadata.streams)
      if (pin.window.end > source.frames) throw unavailable()
      const master = await probe(
        input,
        ['-show_packets', '-show_entries', 'packet=pts,dts'],
        signal,
      )
      verifyMasterPackets(master.packets, source.time_base, source.frames)
      const result = await consume(input, directory, source, signal)
      await samePin()
      signal.throwIfAborted()
      return result
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  if (!attempt.acquired) throw editConflict('Another private editing copy is being prepared.')
  return attempt.value
}

/** Prove dimensions and exact source frame grid before saving an original-backed cut.
 * Does not create an editing copy, enqueue work, or mint a rendered receipt. */
export function inspectPrivateEditProxyWindow(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  pin: MasterPin,
  signal: AbortSignal,
) {
  return withVerifiedEditProxySource(
    payload,
    config,
    actor,
    pin,
    signal,
    async (_input, _dir, source) => ({
      frameCount: source.frames,
      width: source.width,
      height: source.height,
      checksum: pin.dependency.checksum,
      rate: { num: 30, den: 1 },
    }),
  )
}

// Only fixed, verified alternatives are accepted by this internal shared encoder.
// Annex B is generated by our attested compiler, not supplied as an upload.
const rawAvcArgs = [
  '-protocol_whitelist',
  'file',
  '-max_alloc',
  '67108864',
  '-probesize',
  '5000000',
  '-analyzeduration',
  '5000000',
  '-f',
  'h264',
  '-r',
  '30',
  '-threads',
  '2',
]
type EditProxyEncodeSource = { kind: 'mov' | 'annex-b'; file: string }

async function encodeVerifiedEditProxy(
  input: EditProxyEncodeSource,
  directory: string,
  { start, end }: Interval,
  signal: AbortSignal,
  audio?: { file: string; start: number; end: number; channels: 1 | 2 },
) {
  let output = path.join(directory, 'edit-proxy.mp4')
  const render = await exec(
    resolveFfmpegBinary(),
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      ...(input.kind === 'mov' ? inputArgs : rawAvcArgs),
      '-i',
      input.file,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-filter_threads',
      '1',
      '-vf',
      `trim=start_frame=${start}:end_frame=${end},settb=1/30,setpts=N,scale=640:360:flags=bilinear,setsar=1,${colour}`,
      '-r',
      '30',
      '-fps_mode',
      'cfr',
      '-frames:v',
      String(end - start),
      '-c:v',
      'libx264',
      '-threads:v',
      '2',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-g',
      '6',
      '-keyint_min',
      '6',
      '-sc_threshold',
      '0',
      '-bf',
      '2',
      '-x264-params',
      'open-gop=0:ref=1:b-pyramid=none',
      '-pix_fmt',
      'yuv420p',
      '-color_range',
      'tv',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-fs',
      String(pipMaxInputBytes),
      '-movflags',
      '+faststart+write_colr',
      '-f',
      'mp4',
      output,
    ],
    { signal, maxBuffer: 128 * 1024 },
  )
  const checkCopyFile = async (filename: string, stderr: string) => {
    const info = await stat(filename)
    if (stderr.trim() || !info.isFile() || info.size < 1 || info.size > pipMaxInputBytes)
      throw unavailable()
  }
  await checkCopyFile(output, render.stderr)
  if (audio) {
    const withSound = path.join(directory, 'edit-proxy-sound.mp4')
    const first = audio.start * longEditSamplesPerFrame
    const last = audio.end * longEditSamplesPerFrame
    const mux = await exec(
      resolveFfmpegBinary(),
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        ...inputArgs,
        '-i',
        output,
        ...inputArgs,
        '-i',
        audio.file,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-sn',
        '-dn',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c:v',
        'copy',
        '-af',
        `atrim=start_sample=${first}:end_sample=${last},asetpts=N/SR/TB`,
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-movie_timescale',
        '48000',
        '-movflags',
        '+faststart+write_colr',
        '-fs',
        String(pipMaxInputBytes),
        '-f',
        'mp4',
        withSound,
      ],
      { signal, maxBuffer: 128 * 1024 },
    )
    await checkCopyFile(withSound, mux.stderr)
    output = withSound
    const result = await probe(
      output,
      [
        '-show_streams',
        '-show_entries',
        'stream=codec_type,codec_name,channels,sample_rate,time_base,start_pts,duration_ts',
      ],
      signal,
    )
    if (!Array.isArray(result.streams) || result.streams.length !== 2) throw unavailable()
    const sound = result.streams.find(
      (item: { codec_type?: string }) => item.codec_type === 'audio',
    )
    if (
      sound?.codec_name !== 'aac' ||
      sound.channels !== audio.channels ||
      sound.sample_rate !== '48000' ||
      sound.start_pts !== 0 ||
      sound.time_base !== '1/48000' ||
      sound.duration_ts !== last - first
    )
      throw unavailable()
  }
  const out = await probe(
    output,
    [
      ...(audio ? ['-select_streams', 'v:0'] : []),
      '-show_streams',
      '-show_data',
      '-show_entries',
      fields,
    ],
    signal,
  )
  const stream = readStream(out.streams, 640, 360)
  const avc = readPipAvcDescription(stream.extradata)
  if (stream.frames !== end - start || !avc || avc.description.length !== stream.extradata_size)
    throw unavailable()
  const index = await probe(
    output,
    ['-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pts,dts,pos,size,flags'],
    signal,
  )
  const bytes = await readFile(output, { signal })
  const packets = readPipPackets(index.packets, stream.time_base, stream.frames, bytes.byteLength)
  const windows = packets && readPipDecodeWindows(packets, bytes)
  if (!packets || !windows) throw unavailable()
  return {
    bytes,
    receipt: {
      version: 1 as const,
      timebase: { numerator: 1 as const, denominator: 30 as const },
      width: 640 as const,
      height: 360 as const,
      frames: stream.frames,
      size: bytes.byteLength,
      checksum: sha(bytes),
      windows: windows.length,
      index: { version: 1 as const, codec: avc.codec, description: avc.description, packets },
    },
  }
}

/** Internal encoder: derivative bytes only, never a replacement for the original. */
export function renderPrivateEditProxyWindow(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  pin: MasterPin,
  requestSignal: AbortSignal,
) {
  return withVerifiedEditProxySource(
    payload,
    config,
    actor,
    pin,
    requestSignal,
    async (input, directory, _source, signal) => {
      const { bytes, receipt } = await encodeVerifiedEditProxy(
        { kind: 'mov', file: input },
        directory,
        pin.window,
        signal,
      )
      const { version, ...media } = receipt
      return { bytes, receipt: { version, pin, key: editHash(pin), ...media } }
    },
  )
}

async function captureLongLocalEditSource(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
) {
  const { quota } = await requireEdit(payload, actor)
  if (config.storage.driver !== 'local' || !quota.processingMinutes) throw unavailable()
  const source = await ownedEditSource(payload, actor, id)
  const { asset, dependency, key } = source
  if (
    asset.publicPolicy !== 'private' ||
    dependency.mimeType !== 'video/mp4' ||
    dependency.size > longEditProxyMaxSourceBytes
  )
    throw unavailable()
  const versionKey = editHash({
    site: actor.siteId,
    owner: actor.memberId,
    dependency,
    key,
    profile: 'long-local-edit-proxy',
  })
  return {
    dependency,
    key,
    pin: { versionKey, checksum: dependency.checksum, size: dependency.size },
  }
}

/**
 * Internal worker boundary. A cold source uses one verified backing read.
 * A warm source reuses the authenticated map; range reads still verify bytes.
 */
export async function qualifyOwnedLongLocalEditSource(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
  parentSignal: AbortSignal,
) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(30_000)])
  signal.throwIfAborted()
  const attempt = await tryWithExecutionLock(payload, workerLock, async () => {
    const source = await captureLongLocalEditSource(payload, config, actor, id)
    const checkCurrent = async () => {
      const after = await captureLongLocalEditSource(payload, config, actor, id)
      if (after.pin.versionKey !== source.pin.versionKey) throw unavailable()
      signal.throwIfAborted()
    }
    const receipt = await reuseLongEditSourceReceipt(
      payload,
      actor,
      id,
      source.pin.versionKey,
      (candidate) => isAuthenticLongEditSourceReceipt(candidate, source.pin, config.payloadSecret),
      async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'renegade-edit-proxy-'))
        try {
          const files = await materializeEditSources(
            payload,
            config,
            actor,
            [source.dependency],
            directory,
            signal,
          )
          const file = files.get(id)
          if (!file) throw unavailable()
          const minted = await qualifyLongEditProxySnapshot(
            path.join(directory, file.filename),
            source.pin,
            config.payloadSecret,
            signal,
          )
          await checkCurrent()
          return minted
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
      },
      signal,
    )
    await checkCurrent()
    return receipt
  })
  if (!attempt.acquired) throw unavailable()
  return attempt.value
}

// Authenticated ranges, any encode and the final owner/pin recheck run under
// one shared lock. In particular the encode must not start a nested worker lock.
async function withOwnedLongLocalEditWindow<T>(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
  receipt: Awaited<ReturnType<typeof qualifyOwnedLongLocalEditSource>>,
  window: Interval,
  parentSignal: AbortSignal,
  consume: (
    prepared: Awaited<ReturnType<typeof readLongEditProxySnapshotWindow>>,
    signal: AbortSignal,
    dependency: Dependency,
  ) => Promise<T>,
) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  signal.throwIfAborted()
  const source = await captureLongLocalEditSource(payload, config, actor, id)
  const attempt = await tryWithExecutionLock(payload, workerLock, async () => {
    const storage = mediaStorage(config)
    const prepared = await readLongEditProxySnapshotWindow(
      receipt,
      source.pin,
      config.payloadSecret,
      window,
      (start, end) => storage.open(source.key, start, end),
      signal,
    )
    const result = await consume(prepared, signal, source.dependency)
    const after = await captureLongLocalEditSource(payload, config, actor, id)
    if (after.pin.versionKey !== source.pin.versionKey) throw unavailable()
    signal.throwIfAborted()
    return result
  })
  if (!attempt.acquired) throw unavailable()
  return attempt.value
}

/** Compiles one authenticated local window, without publishing a derivative. */
export function compileOwnedLongLocalEditWindow(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
  receipt: Awaited<ReturnType<typeof qualifyOwnedLongLocalEditSource>>,
  window: Interval,
  parentSignal: AbortSignal,
) {
  return withOwnedLongLocalEditWindow(
    payload,
    config,
    actor,
    id,
    receipt,
    window,
    parentSignal,
    async (prepared) => prepared,
  )
}

/** Prepares an exact, private 360p editing copy, not an original-backed export.
 * Callers still need current durable job/revision admission before delivery. */
export function renderOwnedLongLocalEditWindow(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
  receipt: Awaited<ReturnType<typeof qualifyOwnedLongLocalEditSource>>,
  window: Interval,
  parentSignal: AbortSignal,
) {
  return withOwnedLongLocalEditWindow(
    payload,
    config,
    actor,
    id,
    receipt,
    window,
    parentSignal,
    async (prepared, signal, dependency) => {
      const directory = await mkdtemp(path.join(tmpdir(), 'renegade-edit-proxy-'))
      try {
        const filename = path.join(directory, 'authenticated-window.h264')
        await writeFile(filename, prepared.annexB, { flag: 'wx', mode: 0o600, signal })
        let audio: { file: string; start: number; end: number; channels: 1 | 2 } | undefined
        if (prepared.audioChannels) {
          // Read the bounded original only in the audio branch. The materializer
          // checks the full content hash against the receipt’s exact dependency.
          const files = await materializeEditSources(
            payload,
            config,
            actor,
            [dependency],
            directory,
            signal,
          )
          const original = files.get(id)
          if (original?.mimeType !== 'video/mp4') throw unavailable()
          audio = {
            file: path.join(directory, original.filename),
            ...window,
            channels: prepared.audioChannels,
          }
        }
        const rendered = await encodeVerifiedEditProxy(
          { kind: 'annex-b', file: filename },
          directory,
          { start: prepared.trimStart, end: prepared.trimEnd },
          signal,
          audio,
        )
        return { ...rendered, sourceFrames: prepared.sourceFrames }
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  )
}
