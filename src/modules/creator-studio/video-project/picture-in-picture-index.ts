export const pipMaxInputBytes = 4 * 1024 * 1024
export const pipMaxDecodedBytes = 48 * 1024 * 1024
export const pipMaxSourceFrames = 240

export type PipPacket = Readonly<{ offset: number; length: number; frame: number; key: boolean }>
export type PipIndexedSource = Readonly<{
  assetId: string
  checksum: string
  bytes: number
  width: number
  height: number
  codec: string
  description: readonly number[]
  packets: readonly PipPacket[]
}>
export type PipPreviewIndex = Readonly<{
  revision: number
  base: PipIndexedSource
  inset: PipIndexedSource
}>

export const pipFrameTimestamp = (frame: number) => Math.round((frame * 1_000_000) / 30)

export function pipFitsDecodedBudget(
  layers: readonly { width: number; height: number; frames: number }[],
) {
  let bytes = 0
  for (const { width, height, frames } of layers) {
    if (
      ![width, height, frames].every(Number.isSafeInteger) ||
      width < 1 ||
      height < 1 ||
      frames < 1 ||
      frames > pipMaxSourceFrames
    )
      return false
    // Charge four bytes per pixel plus a 64px alignment headroom per dimension.
    bytes += (width + 64) * (height + 64) * frames * 4
  }
  return bytes <= pipMaxDecodedBytes
}

function exactInt(input: unknown) {
  if (typeof input !== 'number' && (typeof input !== 'string' || !/^-?(?:0|[1-9]\d*)$/.test(input)))
    return undefined
  const number = Number(input)
  return Number.isSafeInteger(number) ? number : undefined
}

/** FFprobe -show_data on just stream.extradata, NEVER on frame/packet content. */
export function readPipAvcDescription(input: unknown) {
  if (typeof input !== 'string' || input.length > 32_000) return
  const description: number[] = []
  for (const line of input.split('\n').filter((value) => value.trim())) {
    const row = /^([0-9a-f]{8}): ([a-f0-9 ]{2,39}) {2,}.*$/i.exec(line)
    if (!row || Number.parseInt(row[1], 16) !== description.length) return
    const hex = row[2].trim().replace(/ /g, '')
    if (!hex.length || hex.length > 32 || hex.length % 2) return
    for (let i = 0; i < hex.length; i += 2)
      description.push(Number.parseInt(hex.slice(i, i + 2), 16))
  }
  return verifyPipAvcDescription(description)
}

/** Parse the normalized avcC bytes again when reading a persisted frame index. */
export function verifyPipAvcDescription(raw: unknown) {
  if (
    !Array.isArray(raw) ||
    raw.length < 9 ||
    raw.length > 4096 ||
    raw.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  )
    return
  const description: number[] = raw
  if (
    description[0] !== 1 ||
    ![66, 77, 100].includes(description[1]) ||
    description[4] !== 255 ||
    (description[5] & 224) !== 224
  )
    return
  let cursor = 6
  function parameterSets(count: number, type: number) {
    if (!Number.isInteger(count) || count < 1 || count > 8) return false
    for (let i = 0; i < count; i++) {
      if (cursor + 2 > description.length) return false
      const size = (description[cursor] << 8) + description[cursor + 1]
      cursor += 2
      if (!size || cursor + size > description.length || (description[cursor] & 31) !== type)
        return false
      cursor += size
    }
    return true
  }
  if (!parameterSets(description[5] & 31, 7) || !parameterSets(description[cursor++], 8)) return
  // For the covered AVC high profile, permit only the standard 4:2:0 8-bit extension
  // without additional sequence parameter sets.
  if (
    cursor !== description.length &&
    (description[1] !== 100 ||
      description.length !== cursor + 4 ||
      description[cursor] !== 253 ||
      description[cursor + 1] !== 248 ||
      description[cursor + 2] !== 248 ||
      description[cursor + 3] !== 0)
  )
    return
  const codec =
    'avc1.' +
    description
      .slice(1, 4)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  return { codec, description }
}

export function readPipPackets(raw: unknown, timebase: unknown, frames: number, bytes: number) {
  if (
    !Array.isArray(raw) ||
    raw.length !== frames ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > pipMaxSourceFrames ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > pipMaxInputBytes ||
    typeof timebase !== 'string' ||
    !/^[1-9]\d{0,8}\/[1-9]\d{0,8}$/.test(timebase)
  )
    return
  const [num, den] = timebase.split('/').map(BigInt)
  const used = new Set<number>()
  const packets: PipPacket[] = []
  let lastDts = -Infinity
  for (const row of raw) {
    if (!row || typeof row !== 'object') return
    const offset = exactInt(row.pos),
      length = exactInt(row.size)
    const pts = exactInt(row.pts),
      dts = exactInt(row.dts)
    if (
      offset === undefined ||
      offset < 0 ||
      length === undefined ||
      length < 5 ||
      offset + length > bytes ||
      pts === undefined ||
      pts < 0 ||
      dts === undefined ||
      dts <= lastDts ||
      typeof row.flags !== 'string' ||
      !/^(?:K|_)_*$/.test(row.flags)
    )
      return
    const index = BigInt(pts) * num * 30n
    if (index % den !== 0n || index / den >= BigInt(frames)) return
    const frame = Number(index / den)
    const key = row.flags.startsWith('K')
    if (used.has(frame) || (!packets.length && (!key || frame !== 0))) return
    used.add(frame)
    packets.push({ offset, length, frame, key })
    lastDts = dts
  }
  const byteOrder = [...packets].sort((a, b) => a.offset - b.offset)
  if (
    byteOrder.some(
      ({ offset }, i) => i > 0 && offset < byteOrder[i - 1].offset + byteOrder[i - 1].length,
    )
  )
    return
  return packets
}
