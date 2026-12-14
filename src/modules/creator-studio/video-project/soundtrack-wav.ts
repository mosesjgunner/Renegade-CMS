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

export function soundtrackPcm(wav: Buffer) {
  if (wav.length <= 44 || wav.length > soundtrackMaxBytes) return
  const chunk = (offset: number, text: string) =>
    wav.toString('latin1', offset, offset + 4) === text
  if (!chunk(0, 'RIFF') || wav.readUInt32LE(4) !== wav.length - 8 || !chunk(8, 'WAVE')) return

  let format = false
  let pcm: Buffer | undefined
  let metadata = 0
  let offset = 12
  for (; offset + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size
    const next = end + (size % 2)
    if (next > wav.length) return
    if (chunk(offset, 'fmt ')) {
      if (
        format ||
        size !== 16 ||
        wav.readUInt16LE(start) !== 1 ||
        wav.readUInt16LE(start + 2) !== 1 ||
        wav.readUInt32LE(start + 4) !== soundtrackRate ||
        wav.readUInt32LE(start + 8) !== soundtrackRate * 2 ||
        wav.readUInt16LE(start + 12) !== 2 ||
        wav.readUInt16LE(start + 14) !== 16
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
