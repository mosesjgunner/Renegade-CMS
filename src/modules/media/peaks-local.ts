/**
 * CARP-09 — local (browser) waveform peaks for preview.
 *
 * The desk used to wait for the queued server job before it could draw
 * any waveform. This module computes the same format-v1 peaks locally
 * from a bounded decode of the source bytes, so the editor shows a
 * waveform immediately:
 *
 * - Decode is a bounded RIFF/WAV parser (PCM s16le or float32, at most
 *   `maxBytes` of input and `maxDurationSeconds` of audio). Anything
 *   outside those bounds, a corrupt header, an unsupported encoding or
 *   empty PCM raises a typed `LocalPeaksError` — the caller falls back
 *   to the queued `media-peaks` job; there is no silent zero-peaks
 *   artifact.
 * - The reduction is `computePeaksFromPcm` from `peaks-core.ts` — the
 *   identical math the server runs — so for the same PCM at the 48 kHz
 *   working rate the preview deep-equals the canonical artifact.
 *   Non-48 kHz sources are resampled to the working rate with linear
 *   interpolation (preview-grade; the canonical artifact still comes
 *   from the server's ffmpeg decode).
 * - Results are labelled `provenance: 'local-preview'` and
 *   `canonical: false`, and are cached in memory by
 *   `sourceChecksum + format version`. This module never writes
 *   anything: the stored `waveformPeaks` remain server-generated
 *   (peaks.ts), and peaks arriving from another client are advisory
 *   input to a preview at most — never a canonical artifact other
 *   users rely on.
 *
 * No Node imports: this runs in the browser. The source checksum is
 * supplied by the caller from the authoritative asset record — it is
 * the cache/identity key, never derived here from untrusted bytes.
 */

import {
  PEAKS_FORMAT_VERSION,
  PEAKS_SAMPLE_RATE,
  computePeaksFromPcm,
  s16leToChannels,
  type WaveformPeaksData,
} from './peaks-core'

export type LocalPeaksErrorCode =
  | 'too-large'
  | 'duration-bound'
  | 'corrupt-wav'
  | 'unsupported-format'
  | 'empty-pcm'

export class LocalPeaksError extends Error {
  constructor(
    readonly code: LocalPeaksErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'LocalPeaksError'
  }
}

export type LocalPeaksLimits = {
  /** Hard cap on input bytes accepted for a local preview decode. */
  maxBytes: number
  /** Hard cap on decoded duration accepted for a local preview. */
  maxDurationSeconds: number
}

export const DEFAULT_LOCAL_PEAKS_LIMITS: LocalPeaksLimits = {
  maxBytes: 64 * 1024 * 1024,
  maxDurationSeconds: 600,
}

export type LocalPeaksResult = {
  data: WaveformPeaksData
  /** Local peaks are a preview, never the canonical shared artifact. */
  provenance: 'local-preview'
  canonical: false
  cache: 'hit' | 'miss'
}

type DecodedWav = {
  channels: Float32Array[]
  sampleRate: number
  frames: number
}

const ascii = (view: DataView, offset: number, length: number): string => {
  let out = ''
  for (let i = 0; i < length; i++) out += String.fromCharCode(view.getUint8(offset + i))
  return out
}

/**
 * Bounded RIFF/WAV decode to float PCM. Supports PCM integer (16-bit)
 * and IEEE float (32-bit) encodings, 1–2 channels — the shapes a
 * browser preview can meet from this product's own media library.
 * Everything else is an explicit `LocalPeaksError`, never a guess.
 */
export function decodeWavPcm(bytes: Uint8Array, limits: LocalPeaksLimits): DecodedWav {
  if (bytes.byteLength > limits.maxBytes)
    throw new LocalPeaksError(
      'too-large',
      `Local peaks preview refuses ${bytes.byteLength} bytes (bound ${limits.maxBytes}).`,
    )
  if (bytes.byteLength < 44)
    throw new LocalPeaksError('corrupt-wav', 'WAV input is shorter than a RIFF header.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (ascii(view, 0, 4) !== 'RIFF' || ascii(view, 8, 4) !== 'WAVE')
    throw new LocalPeaksError('corrupt-wav', 'WAV input has no RIFF/WAVE header.')

  let format: { audioFormat: number; channels: number; sampleRate: number; bits: number } | null =
    null
  let data: { offset: number; length: number } | null = null
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = ascii(view, offset, 4)
    const chunkSize = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (body + chunkSize > bytes.byteLength && chunkId === 'data') {
      // A truncated data chunk decodes what is actually present; a
      // truncated fmt chunk is structural corruption.
      data = { offset: body, length: bytes.byteLength - body }
      break
    }
    if (chunkId === 'fmt ') {
      if (chunkSize < 16)
        throw new LocalPeaksError('corrupt-wav', 'WAV fmt chunk is shorter than 16 bytes.')
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      }
    } else if (chunkId === 'data') {
      data = { offset: body, length: chunkSize }
      break
    }
    offset = body + chunkSize + (chunkSize % 2)
  }
  if (!format) throw new LocalPeaksError('corrupt-wav', 'WAV input has no fmt chunk.')
  if (!data) throw new LocalPeaksError('corrupt-wav', 'WAV input has no data chunk.')
  if (format.channels < 1 || format.channels > 2 || format.sampleRate <= 0)
    throw new LocalPeaksError(
      'unsupported-format',
      `WAV preview supports 1–2 channels at a positive sample rate (got ${format.channels}ch @ ${format.sampleRate} Hz).`,
    )

  let channels: Float32Array[]
  let frames: number
  if (format.audioFormat === 1 && format.bits === 16) {
    const pcm = bytes.subarray(data.offset, data.offset + data.length)
    ;({ channels, frames } = s16leToChannels(pcm, format.channels))
  } else if (format.audioFormat === 3 && format.bits === 32) {
    const frameBytes = 4 * format.channels
    frames = Math.floor(data.length / frameBytes)
    channels = Array.from({ length: format.channels }, () => new Float32Array(frames))
    for (let frame = 0; frame < frames; frame++)
      for (let channel = 0; channel < format.channels; channel++)
        channels[channel][frame] = view.getFloat32(
          data.offset + (frame * format.channels + channel) * 4,
          true,
        )
  } else {
    throw new LocalPeaksError(
      'unsupported-format',
      `WAV preview supports PCM s16le and float32 (got format ${format.audioFormat}, ${format.bits}-bit).`,
    )
  }
  if (frames === 0) throw new LocalPeaksError('empty-pcm', 'WAV input decoded to zero samples.')
  const durationSeconds = frames / format.sampleRate
  if (durationSeconds > limits.maxDurationSeconds)
    throw new LocalPeaksError(
      'duration-bound',
      `Local peaks preview refuses ${durationSeconds.toFixed(1)}s of audio (bound ${limits.maxDurationSeconds}s).`,
    )
  return { channels, sampleRate: format.sampleRate, frames }
}

/** Linear-interpolation resample to the 48 kHz working rate. */
const resampleToWorkingRate = (channels: Float32Array[], sampleRate: number): Float32Array[] => {
  if (sampleRate === PEAKS_SAMPLE_RATE) return channels
  const ratio = PEAKS_SAMPLE_RATE / sampleRate
  return channels.map((channel) => {
    const out = new Float32Array(Math.max(1, Math.round(channel.length * ratio)))
    for (let i = 0; i < out.length; i++) {
      const sourceIndex = i / ratio
      const low = Math.floor(sourceIndex)
      const high = Math.min(channel.length - 1, low + 1)
      const fraction = sourceIndex - low
      out[i] = channel[low] * (1 - fraction) + channel[high] * fraction
    }
    return out
  })
}

/**
 * In-memory preview cache, keyed by source checksum + format version.
 * Bounded; the oldest entry is evicted first. Holds previews only —
 * eviction loses nothing durable.
 */
export class LocalPeaksCache {
  private readonly entries = new Map<string, WaveformPeaksData>()

  constructor(private readonly maxEntries = 16) {}

  private key(sourceChecksum: string): string {
    return `${sourceChecksum}:v${PEAKS_FORMAT_VERSION}`
  }

  get(sourceChecksum: string): WaveformPeaksData | undefined {
    const key = this.key(sourceChecksum)
    const hit = this.entries.get(key)
    if (hit) {
      // Refresh recency.
      this.entries.delete(key)
      this.entries.set(key, hit)
    }
    return hit
  }

  set(sourceChecksum: string, data: WaveformPeaksData): void {
    const key = this.key(sourceChecksum)
    this.entries.delete(key)
    this.entries.set(key, data)
    while (this.entries.size > this.maxEntries)
      this.entries.delete(this.entries.keys().next().value as string)
  }

  get size(): number {
    return this.entries.size
  }
}

export const sharedLocalPeaksCache = new LocalPeaksCache()

/**
 * Computes local preview peaks for WAV bytes. `sourceChecksum` is the
 * authoritative asset checksum from the domain record (the same value
 * the server stamps into the canonical artifact), so a preview and
 * the canonical peaks for one source always share an identity.
 */
export function computeLocalPeaks(
  bytes: Uint8Array,
  input: {
    sourceChecksum: string
    cache?: LocalPeaksCache
    limits?: Partial<LocalPeaksLimits>
  },
): LocalPeaksResult {
  const cache = input.cache ?? sharedLocalPeaksCache
  const cached = cache.get(input.sourceChecksum)
  if (cached) return { data: cached, provenance: 'local-preview', canonical: false, cache: 'hit' }
  const limits = { ...DEFAULT_LOCAL_PEAKS_LIMITS, ...input.limits }
  const decoded = decodeWavPcm(bytes, limits)
  const atWorkingRate = resampleToWorkingRate(decoded.channels, decoded.sampleRate)
  const data = computePeaksFromPcm(atWorkingRate, PEAKS_SAMPLE_RATE, input.sourceChecksum)
  if (data.min.length === 0)
    throw new LocalPeaksError('empty-pcm', 'WAV input decoded to zero peak buckets.')
  cache.set(input.sourceChecksum, data)
  return { data, provenance: 'local-preview', canonical: false, cache: 'miss' }
}
