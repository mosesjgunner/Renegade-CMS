import {
  pipMaxInputBytes,
  verifyPipAvcDescription,
  type PipPacket,
} from './picture-in-picture-index'
import { readPipDecodeWindows } from './picture-in-picture-window'

export const editProxyMaxIndexedFrames = 60
export type EditProxyIndex = Readonly<{
  version: 1
  codec: string
  description: readonly number[]
  packets: readonly PipPacket[]
}>

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value)

/** Validate the small persisted/browser-readable index against the exact
 * previously checksum-verified footage. It does not demux or decode it. */
export function readEditProxyIndex(
  value: unknown,
  bytes: Uint8Array,
  frames: number,
): EditProxyIndex | undefined {
  if (
    !object(value) ||
    Object.keys(value).length !== 4 ||
    value.version !== 1 ||
    !Array.isArray(value.packets) ||
    !isInt(frames) ||
    frames < 1 ||
    frames > editProxyMaxIndexedFrames ||
    value.packets.length !== frames ||
    bytes.length < 1 ||
    bytes.length > pipMaxInputBytes
  )
    return
  const avc = verifyPipAvcDescription(value.description)
  if (!avc || avc.codec !== value.codec) return
  const packets: PipPacket[] = []
  for (const packet of value.packets as unknown[]) {
    if (!object(packet) || Object.keys(packet).length !== 4) return
    const { offset, length, frame, key } = packet
    if (
      !isInt(offset) ||
      offset < 0 ||
      !isInt(length) ||
      length < 5 ||
      length > bytes.length - offset ||
      !isInt(frame) ||
      frame < 0 ||
      frame >= frames ||
      typeof key !== 'boolean'
    )
      return
    packets.push({ offset, length, frame, key })
  }
  const offsets = [...packets].sort((a, b) => a.offset - b.offset)
  if (
    offsets.some(
      (packet, i) => i > 0 && packet.offset < offsets[i - 1].offset + offsets[i - 1].length,
    )
  )
    return
  if (!readPipDecodeWindows(packets, bytes)) return
  return { version: 1, ...avc, packets }
}
