import { execFile } from 'node:child_process'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { resolveFfprobeBinary } from '../../media/ffmpeg'
import {
  compileLongEditProxyWindow,
  longEditProxyMaxFrames,
  longEditProxyMaxSourceBytes,
  normalizeLongEditProxyMap,
} from './long-edit-proxy-window'
import { qualifyLongEditAudioClock } from './long-edit-audio-clock'
import { readPipAvcDescription } from './picture-in-picture-index'

const run = promisify(execFile)
const chunkBytes = 256 * 1024
const maxWindowRead = 8 * 1024 * 1024
const maxReceiptLength = 256 * 1024
const hashPattern = /^[a-f0-9]{64}$/
const profile = 'renegade-edit-proxy-local-cfr30-720p-v1'
const issue = () => new Error('This private longer video source or range could not be verified.')
type SourcePin = Readonly<{ versionKey: string; checksum: string; size: number }>
type OpenRange = (start: number, end: number) => Promise<ReadableStream<Uint8Array> | null>
type ReceiptBody = {
  profile: typeof profile
  pin: SourcePin
  audioChannels?: 1 | 2
  chunkHashes: string[]
  map: ReturnType<typeof normalizeLongEditProxyMap>
}
export type LongEditSourceReceipt = Readonly<{ body: string; seal: string }>

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const validHash = (value: unknown): value is string =>
  typeof value === 'string' && hashPattern.test(value)
function equalHash(a: unknown, b: unknown) {
  return (
    validHash(a) && validHash(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  )
}
function checkPin(pin: SourcePin) {
  if (
    !pin ||
    !validHash(pin.versionKey) ||
    typeof pin.checksum !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(pin.checksum) ||
    !Number.isSafeInteger(pin.size) ||
    pin.size < 1 ||
    pin.size > longEditProxyMaxSourceBytes
  )
    throw issue()
}

function tag(secret: string, body: string) {
  if (typeof secret !== 'string' || secret.length < 32) throw issue()
  const key = createHmac('sha256', secret)
    .update(profile + ':key')
    .digest()
  return createHmac('sha256', key)
    .update(profile + ':receipt\0')
    .update(body)
    .digest('hex')
}

async function probe(input: string, args: readonly string[], signal: AbortSignal) {
  const { stdout, stderr } = await run(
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
      ...args,
      '-of',
      'json',
      input,
    ],
    { signal, maxBuffer: 768 * 1024 },
  )
  if (stderr.trim()) throw issue()
  return JSON.parse(stdout)
}

async function checkSnapshot(filename: string, signal: AbortSignal) {
  const { streams } = await probe(
    filename,
    [
      '-show_streams',
      '-show_data',
      '-show_entries',
      'stream=codec_type,codec_name,codec_tag_string,width,height,pix_fmt,sample_aspect_ratio,color_range,color_space,color_transfer,color_primaries,avg_frame_rate,time_base,start_pts,nb_frames,extradata,extradata_size:stream_side_data=rotation',
    ],
    signal,
  )
  if (!Array.isArray(streams) || streams.length < 1 || streams.length > 2) throw issue()
  const [video, audio] = streams
  if (audio && audio.codec_type !== 'audio') throw issue()
  const frames = Number(video?.nb_frames)
  if (
    video?.codec_type !== 'video' ||
    video.codec_name !== 'h264' ||
    video.codec_tag_string !== 'avc1' ||
    video.width !== 1280 ||
    video.height !== 720 ||
    video.pix_fmt !== 'yuv420p' ||
    video.sample_aspect_ratio !== '1:1' ||
    video.color_range !== 'tv' ||
    video.color_space !== 'bt709' ||
    video.color_primaries !== 'bt709' ||
    video.color_transfer !== 'bt709' ||
    video.avg_frame_rate !== '30/1' ||
    video.start_pts !== 0 ||
    !Number.isSafeInteger(frames) ||
    frames <= 360 ||
    frames > longEditProxyMaxFrames ||
    (video.side_data_list ?? []).some(
      (item: { rotation?: number }) => item.rotation !== undefined && item.rotation !== 0,
    )
  )
    throw issue()
  const avc = readPipAvcDescription(video.extradata)
  if (!avc || video.extradata_size !== avc.description.length) throw issue()
  const { packets } = await probe(
    filename,
    ['-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pts,dts,pos,size,flags'],
    signal,
  )
  let audioChannels: 1 | 2 | undefined
  if (audio) {
    const clock = await probe(
      filename,
      [
        '-select_streams',
        'a:0',
        '-show_streams',
        '-show_packets',
        '-show_entries',
        'stream=codec_type,codec_name,profile,codec_tag_string,channels,channel_layout,sample_rate,time_base,start_pts,duration_ts,nb_frames:packet=pts,dts,duration,flags:packet_side_data=side_data_type,skip_samples,discard_padding',
      ],
      signal,
    )
    audioChannels = qualifyLongEditAudioClock(clock, frames)
    if (!audioChannels) throw issue()
  }
  return { audioChannels, frames, packets, timeBase: video.time_base, description: avc.description }
}

async function scan(filename: string, pin: SourcePin, signal: AbortSignal) {
  const full = createHash('sha256')
  const hashes: string[] = []
  let slot = Buffer.alloc(chunkBytes)
  let filled = 0
  let size = 0
  for await (const bytes of createReadStream(filename, { signal, highWaterMark: chunkBytes })) {
    if (!Buffer.isBuffer(bytes) || bytes.length > pin.size - size) throw issue()
    full.update(bytes)
    size += bytes.length
    for (let offset = 0; offset < bytes.length; ) {
      const take = Math.min(bytes.length - offset, chunkBytes - filled)
      bytes.copy(slot, filled, offset, offset + take)
      offset += take
      filled += take
      if (filled === chunkBytes) {
        hashes.push(hash(slot))
        slot = Buffer.alloc(chunkBytes)
        filled = 0
      }
    }
  }
  if (filled) hashes.push(hash(slot.subarray(0, filled)))
  if (size !== pin.size || !equalHash(full.digest('hex'), pin.checksum.slice(7))) throw issue()
  return hashes
}

/** The filename is a private, caller-owned materialized snapshot. The caller
 * must resolve an authorized immutable pin and hold its worker/resource lock. */
export async function qualifyLongEditProxySnapshot(
  filename: string,
  pin: SourcePin,
  secret: string,
  parentSignal: AbortSignal,
): Promise<LongEditSourceReceipt> {
  checkPin(pin)
  const snapshotPin = { versionKey: pin.versionKey, checksum: pin.checksum, size: pin.size }
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(30_000)])
  signal.throwIfAborted()
  const before = await stat(filename, { bigint: true })
  if (!before.isFile() || before.size !== BigInt(snapshotPin.size)) throw issue()
  const chunkHashes = await scan(filename, snapshotPin, signal)
  const source = await checkSnapshot(filename, signal)
  const map = normalizeLongEditProxyMap(
    source.packets,
    source.timeBase,
    source.frames,
    snapshotPin.size,
    source.description,
  )
  const after = await stat(filename, { bigint: true })
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.ctimeNs !== after.ctimeNs ||
    before.mtimeNs !== after.mtimeNs
  )
    throw issue()
  signal.throwIfAborted()
  const body = JSON.stringify({
    profile,
    pin: snapshotPin,
    audioChannels: source.audioChannels,
    chunkHashes,
    map,
  } satisfies ReceiptBody)
  if (body.length > maxReceiptLength) throw issue()
  return { body, seal: tag(secret, body) }
}

function openReceipt(receipt: LongEditSourceReceipt, pin: SourcePin, secret: string) {
  checkPin(pin)
  if (
    !receipt ||
    typeof receipt.body !== 'string' ||
    receipt.body.length > maxReceiptLength ||
    !equalHash(receipt.seal, tag(secret, receipt.body))
  )
    throw issue()
  // Only locally produced, bounded bodies authenticated under the internal key
  // can be interpreted as packet maps. They are never parsed from route input.
  const body = JSON.parse(receipt.body) as ReceiptBody
  if (
    body.profile !== profile ||
    body.pin.versionKey !== pin.versionKey ||
    body.pin.checksum !== pin.checksum ||
    body.pin.size !== pin.size ||
    body.chunkHashes.length !== Math.ceil(pin.size / chunkBytes)
  )
    throw issue()
  return body
}

/** Same exact original-file qualification used by the preview worker, but
 * return the verified picture and audio profile for original-backed export. */
export async function verifyLongEditExportSource(
  filename: string,
  pin: SourcePin,
  secret: string,
  signal: AbortSignal,
) {
  const receipt = await qualifyLongEditProxySnapshot(filename, pin, secret, signal)
  const { map, audioChannels } = openReceipt(receipt, pin, secret)
  return { frames: map.frames, audioChannels }
}

export function isAuthenticLongEditSourceReceipt(
  receipt: LongEditSourceReceipt,
  pin: SourcePin,
  secret: string,
): boolean {
  try {
    openReceipt(receipt, pin, secret)
    return true
  } catch {
    return false
  }
}

async function withAbort<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  discard?: (result: T) => void,
) {
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([
      work().then((result) => {
        if (signal.aborted) discard?.(result)
        signal.throwIfAborted()
        return result
      }),
      cancelled,
    ])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function readExact(open: OpenRange, start: number, end: number, signal: AbortSignal) {
  const stream = await withAbort(
    () => open(start, end),
    signal,
    (late) => {
      void late?.cancel().catch(() => {})
    },
  )
  if (!stream) throw issue()
  const reader = stream.getReader()
  const bytes = Buffer.alloc(end - start + 1)
  let written = 0
  let finished = false
  try {
    for (;;) {
      const next = await withAbort(() => reader.read(), signal)
      if (next.done) break
      if (
        !(next.value instanceof Uint8Array) ||
        !next.value.length ||
        next.value.length > bytes.length - written
      )
        throw issue()
      bytes.set(next.value, written)
      written += next.value.length
    }
    if (written !== bytes.length) throw issue()
    finished = true
    return bytes
  } finally {
    if (!finished) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Narrow local-worker contract. No browser or provider access; caller supplies
 * a private inclusive range opener already bound to the resolved asset. */
export async function readLongEditProxySnapshotWindow(
  receipt: LongEditSourceReceipt,
  pin: SourcePin,
  secret: string,
  window: Readonly<{ start: number; end: number }>,
  openLocalRange: OpenRange,
  parentSignal: AbortSignal,
) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  signal.throwIfAborted()
  const body = openReceipt(receipt, pin, secret)
  const size = body.pin.size
  const compiled = await compileLongEditProxyWindow(
    body.map,
    window,
    async (ranges) => {
      const needed = new Set<number>()
      for (const [first, last] of ranges) {
        for (let id = Math.floor(first / chunkBytes); id <= Math.floor(last / chunkBytes); id++)
          needed.add(id)
      }
      const ids = [...needed].sort((a, b) => a - b)
      if (
        ids.reduce((sum, id) => sum + Math.min(chunkBytes, size - id * chunkBytes), 0) >
        maxWindowRead
      )
        throw issue()
      const groups: number[][] = []
      for (const id of ids) {
        if (groups.at(-1)?.at(-1) === id - 1) groups.at(-1)!.push(id)
        else groups.push([id])
      }
      const verified = new Map<number, Buffer>()
      for (const group of groups) {
        const first = group[0] * chunkBytes
        const last = Math.min(size, (group.at(-1)! + 1) * chunkBytes) - 1
        const bytes = await readExact(openLocalRange, first, last, signal)
        for (const id of group) {
          const offset = id * chunkBytes - first
          const slot = bytes.subarray(offset, offset + chunkBytes)
          if (!equalHash(hash(slot), body.chunkHashes[id])) throw issue()
          verified.set(id, slot)
        }
      }
      return ranges.map(([first, last]) => {
        const result = Buffer.alloc(last - first + 1)
        for (let i = first; i <= last; ) {
          const slot = verified.get(Math.floor(i / chunkBytes))
          if (!slot) throw issue()
          const offset = i % chunkBytes
          const take = Math.min(slot.length - offset, last - i + 1)
          if (take < 1) throw issue()
          slot.copy(result, i - first, offset, offset + take)
          i += take
        }
        return result
      })
    },
    signal,
  )
  return { ...compiled, sourceFrames: body.map.frames, audioChannels: body.audioChannels }
}
