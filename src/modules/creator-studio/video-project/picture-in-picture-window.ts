import { pipMaxInputBytes, pipMaxSourceFrames, type PipPacket } from './picture-in-picture-index'

export const pipMaxWindowFrames = 6
export type PipDecodeWindow = Readonly<{
  first: number
  end: number
  packets: readonly PipPacket[]
}>

/** A container sync flag can denote a recovery point in an open GOP. For
 * random access we only admit a real AVC IDR using the verified avcC's
 * four-byte length prefix. Do not parse or reinterpret the slice data. */
export function isPipAvcIdr(bytes: Uint8Array, offset: number, length: number) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 5 ||
    length > bytes.byteLength - offset
  )
    return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let cursor = offset
  const end = offset + length
  let idr = false
  while (cursor + 4 < end) {
    const size = view.getUint32(cursor)
    cursor += 4
    if (size < 1 || size > end - cursor || (bytes[cursor] & 128) !== 0) return false
    const kind = bytes[cursor] & 31
    if (kind === 5) idr = true
    else if (![6, 7, 8, 9, 12].includes(kind)) return false
    cursor += size
  }
  return idr && cursor === end
}

/** Input order is decode order, not presentation order. The existing packet
 * index proves the timestamp/byte pins; this additional check establishes that
 * each short IDR window contains exactly its claimed presentation interval. */
export function readPipDecodeWindows(
  packets: readonly PipPacket[],
  bytes: Uint8Array,
): readonly PipDecodeWindow[] | undefined {
  if (
    packets.length < 1 ||
    packets.length > pipMaxSourceFrames ||
    bytes.byteLength < 1 ||
    bytes.byteLength > pipMaxInputBytes
  )
    return
  let current: PipPacket[] = []
  let first = 0
  const out: PipDecodeWindow[] = []
  function finish() {
    const end = first + current.length
    const frames = new Set<number>()
    if (!current.length) return false
    for (const { frame } of current) {
      if (!Number.isSafeInteger(frame) || frame < first || frame >= end || frames.has(frame))
        return false
      frames.add(frame)
    }
    out.push({ first, end, packets: current })
    first = end
    current = []
    return true
  }

  for (const packet of packets) {
    const { key, frame, offset, length } = packet
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 5 ||
      length > bytes.byteLength - offset
    )
      return
    if (key) {
      if (current.length && !finish()) return
      if (frame !== first || !isPipAvcIdr(bytes, offset, length)) return
    } else if (!current.length) return
    if (current.length >= pipMaxWindowFrames) return
    current.push(packet)
  }
  if (!finish() || first !== packets.length) return
  return out
}
