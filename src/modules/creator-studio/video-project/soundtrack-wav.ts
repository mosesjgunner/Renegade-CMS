/**
 * Bounded mono 48 kHz signed 16-bit PCM. Parse only simple RIFF chunks and
 * give FFmpeg raw samples, not the uploaded container. The Studio ingest
 * remuxer can add a LIST/INFO chunk even after removing supplied metadata.
 */
export const soundtrackRate = 48_000
export const soundtrackSamplesPerFrame = soundtrackRate / 30
export const soundtrackMaxFrames = 240
const maxMetadata = 4096
export const soundtrackMaxBytes =
  44 + soundtrackMaxFrames * soundtrackSamplesPerFrame * 2 + maxMetadata

export function soundtrackPcm(wav: Uint8Array) {
  if (wav.length <= 44 || wav.length > soundtrackMaxBytes) return
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const chunk = (offset: number, text: string) =>
    [...text].every((char, i) => wav[offset + i] === char.charCodeAt(0))
  if (!chunk(0, 'RIFF') || view.getUint32(4, true) !== wav.length - 8 || !chunk(8, 'WAVE')) return

  let format = false
  let pcm: Uint8Array | undefined
  let metadata = 0
  let offset = 12
  for (; offset + 8 <= wav.length; ) {
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    const end = start + size
    const next = end + (size % 2)
    if (next > wav.length) return
    if (chunk(offset, 'fmt ')) {
      if (
        format ||
        size !== 16 ||
        view.getUint16(start, true) !== 1 ||
        view.getUint16(start + 2, true) !== 1 ||
        view.getUint32(start + 4, true) !== soundtrackRate ||
        view.getUint32(start + 8, true) !== soundtrackRate * 2 ||
        view.getUint16(start + 12, true) !== 2 ||
        view.getUint16(start + 14, true) !== 16
      )
        return
      format = true
    } else if (chunk(offset, 'data')) {
      if (!format || pcm) return
      pcm = wav.subarray(start, end)
    } else if (chunk(offset, 'LIST') && size >= 4 && chunk(start, 'INFO')) {
      metadata += next - offset
      if (metadata > maxMetadata) return
    } else return
    offset = next
  }
  if (!pcm || offset !== wav.length) return
  const frames = pcm.length / (2 * soundtrackSamplesPerFrame)
  if (!Number.isInteger(frames) || frames < 1 || frames > soundtrackMaxFrames) return
  return { frames, pcm }
}
