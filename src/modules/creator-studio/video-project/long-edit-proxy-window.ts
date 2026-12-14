import { verifyPipAvcDescription, type PipPacket } from './picture-in-picture-index'

export const longEditProxyMaxFrames = 2_160
export const longEditProxyMaxSourceBytes = 64 * 1024 * 1024
const maxOutputFrames = 60
const maxGroupFrames = 60
const maxDecodePackets = 120
const maxWindowBytes = 8 * 1024 * 1024
const startCode = Buffer.from([0, 0, 0, 1])
const bad = () => new Error('The source does not have a supported exact AVC window.')
type Range = readonly [first: number, last: number]

const exactInt = (input: unknown) => {
  if (
    typeof input !== 'number' &&
    (typeof input !== 'string' || !/^-?(?:0|[1-9]\d{0,15})$/.test(input))
  )
    throw bad()
  const value = Number(input)
  if (!Number.isSafeInteger(value)) throw bad()
  return value
}

function assertGroup(group: readonly PipPacket[], start: number) {
  if (!group.length || group.length > maxGroupFrames || group[0].frame !== start || !group[0].key)
    throw bad()
  const actual = group.map(({ frame }) => frame).sort((a, b) => a - b)
  if (actual.some((frame, i) => frame !== start + i)) throw bad()
}

/** Closed, bounded presentation groups from server-probed packet metadata; the
 * actual requested NAL bytes must independently prove IDR during compilation.
 * This accepts intentionally narrow 30/1 CFR, not every ISO BMFF clock. */
export function normalizeLongEditProxyMap(
  raw: unknown,
  timeBase: unknown,
  frames: number,
  sourceBytes: number,
  description: unknown,
) {
  const avc = verifyPipAvcDescription(description)
  if (
    !avc ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > longEditProxyMaxFrames ||
    !Number.isSafeInteger(sourceBytes) ||
    sourceBytes < 1 ||
    sourceBytes > longEditProxyMaxSourceBytes ||
    !Array.isArray(raw) ||
    raw.length !== frames ||
    typeof timeBase !== 'string' ||
    !/^[1-9]\d{0,8}\/[1-9]\d{0,8}$/.test(timeBase)
  )
    throw bad()
  const [num, den] = timeBase.split('/').map(BigInt)
  const step = 30n * num
  let lastDts: bigint | undefined
  let lastByte = 0
  let start = 0
  const groups: PipPacket[][] = []
  let group: PipPacket[] = []
  for (const candidate of raw as unknown[]) {
    if (!candidate || typeof candidate !== 'object') throw bad()
    const row = candidate as Record<string, unknown>
    const offset = exactInt(row.pos)
    const length = exactInt(row.size)
    const pts = BigInt(exactInt(row.pts)) * step
    const dts = BigInt(exactInt(row.dts)) * step
    if (
      offset < lastByte ||
      length < 5 ||
      length > sourceBytes - offset ||
      pts < 0n ||
      pts % den !== 0n ||
      pts / den >= BigInt(frames) ||
      (lastDts !== undefined && dts - lastDts !== den) ||
      typeof row.flags !== 'string' ||
      !/^[K_]_*$/.test(row.flags)
    )
      throw bad()
    const frame = Number(pts / den)
    const key = row.flags.startsWith('K')
    if (key && group.length) {
      assertGroup(group, start)
      start += group.length
      groups.push(group)
      group = []
    }
    if (group.length >= maxGroupFrames) throw bad()
    group.push({ offset, length, frame, key })
    lastDts = dts
    lastByte = offset + length
  }
  assertGroup(group, start)
  groups.push(group)
  return { frames, groups, description: [...avc.description] }
}

function avcParameterSets(description: readonly number[]) {
  const config = Buffer.from(description)
  const chunks: Buffer[] = []
  let offset = 6
  const add = (count: number) => {
    for (let i = 0; i < count; i++) {
      const length = config.readUInt16BE(offset)
      offset += 2
      chunks.push(startCode, config.subarray(offset, offset + length))
      offset += length
    }
  }
  add(config[5] & 31)
  add(config[offset++])
  return chunks
}

/** Build only from verified requested ranges of the exact original. Does not
 * authorize a project, resolve an asset, or pick a storage path. Call from a
 * private worker with a server-held index and attested reader, never HTTP input. */
export async function compileLongEditProxyWindow(
  map: ReturnType<typeof normalizeLongEditProxyMap>,
  window: { start: number; end: number },
  readVerified: (ranges: readonly Range[]) => Promise<readonly Buffer[]>,
  signal: AbortSignal,
) {
  const { start, end } = window
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > map.frames ||
    end <= start ||
    end - start > maxOutputFrames
  )
    throw bad()
  const selected = map.groups.filter(
    (group) => group[0].frame < end && group[0].frame + group.length > start,
  )
  const packets = selected.flat()
  if (
    !packets.length ||
    packets.length > maxDecodePackets ||
    packets.reduce((sum, packet) => sum + packet.length, 0) > maxWindowBytes
  )
    throw bad()
  const ranges = packets.map(({ offset, length }) => [offset, offset + length - 1] as const)
  signal.throwIfAborted()
  const inputs = await readVerified(ranges)
  signal.throwIfAborted()
  if (inputs.length !== packets.length) throw bad()
  const pieces = avcParameterSets(map.description)
  for (const [i, packet] of packets.entries()) {
    const bytes = inputs[i]
    if (!Buffer.isBuffer(bytes) || bytes.length !== packet.length) throw bad()
    let offset = 0
    let picture = false
    let units = 0
    while (offset < bytes.length) {
      if (++units > 64 || bytes.length - offset < 5) throw bad()
      const length = bytes.readUInt32BE(offset)
      offset += 4
      if (!length || length > bytes.length - offset || (bytes[offset] & 128) !== 0) throw bad()
      const kind = bytes[offset] & 31
      // avc1 configuration is fixed in avcC. Do not admit midstream parameter
      // changes, extension NALs, or frames without actual picture data.
      if (![1, 5, 6, 9, 12].includes(kind)) throw bad()
      if (kind === 1 || kind === 5) {
        if (packet.key !== (kind === 5)) throw bad()
        picture = true
      }
      pieces.push(startCode, bytes.subarray(offset, offset + length))
      offset += length
    }
    if (!picture) throw bad()
  }
  return {
    annexB: Buffer.concat(pieces),
    decodeFrames: packets.length,
    trimStart: start - packets[0].frame,
    trimEnd: end - packets[0].frame,
  }
}
