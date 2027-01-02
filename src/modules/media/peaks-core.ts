/**
 * Waveform peaks — pure core (CARP-09 extraction).
 *
 * The format-v1 constants, the `WaveformPeaksData` shape and the pure
 * PCM reduction live here with **no Node imports**, so the exact same
 * math runs in three places without drifting:
 *
 * - the server pipeline (`peaks.ts`: ffmpeg decode → this reduction →
 *   the durable canonical `waveformPeaks` artifact),
 * - the browser preview (`peaks-local.ts`: bounded local decode →
 *   this reduction → an advisory, never-canonical preview),
 * - the CARP-09/11 prep fixtures, which pin this reduction's output
 *   for a fixed PCM input (`waveform/reference-peaks.json`).
 *
 * Format v1 (frozen — a change is a version bump, not an edit):
 * - `peaksPerSecond: 100` min/max pairs per second (480-sample buckets
 *   at the 48 kHz working rate).
 * - `min` / `max`: parallel arrays in [-1, 1], rounded to 4 dp,
 *   merged across channels (min of mins, max of maxes).
 */

export const PEAKS_FORMAT_VERSION = 1
export const PEAKS_PER_SECOND = 100
export const PEAKS_SAMPLE_RATE = 48000

export type WaveformPeaksData = {
  version: typeof PEAKS_FORMAT_VERSION
  /** Stated resolution: min/max pairs per second of audio. */
  peaksPerSecond: typeof PEAKS_PER_SECOND
  /** Sample rate the peaks were reduced from (the POD-00 working rate). */
  sampleRate: typeof PEAKS_SAMPLE_RATE
  durationSec: number
  sourceChecksum: string
  min: number[]
  max: number[]
}

export const roundPeak = (value: number): number => Math.round(value * 10000) / 10000

/**
 * Pure peaks reduction: channel PCM (float, -1..1) → min/max pairs at
 * PEAKS_PER_SECOND. Channels merge by extremes. Deterministic: the
 * same PCM always produces byte-identical peaks (idempotence).
 */
export function computePeaksFromPcm(
  channels: Float32Array[],
  sampleRate: number,
  sourceChecksum: string,
): WaveformPeaksData {
  if (channels.length === 0 || channels[0].length === 0) {
    return {
      version: PEAKS_FORMAT_VERSION,
      peaksPerSecond: PEAKS_PER_SECOND,
      sampleRate: PEAKS_SAMPLE_RATE,
      durationSec: 0,
      sourceChecksum,
      min: [],
      max: [],
    }
  }
  const frames = channels[0].length
  const bucketFrames = Math.max(1, Math.round(sampleRate / PEAKS_PER_SECOND))
  const peakCount = Math.ceil(frames / bucketFrames)
  const min: number[] = new Array(peakCount).fill(0)
  const max: number[] = new Array(peakCount).fill(0)
  for (let peak = 0; peak < peakCount; peak++) {
    const start = peak * bucketFrames
    const end = Math.min(frames, start + bucketFrames)
    let lo = Infinity
    let hi = -Infinity
    for (const channel of channels) {
      for (let i = start; i < end; i++) {
        const sample = channel[i]
        if (sample < lo) lo = sample
        if (sample > hi) hi = sample
      }
    }
    min[peak] = roundPeak(Number.isFinite(lo) ? lo : 0)
    max[peak] = roundPeak(Number.isFinite(hi) ? hi : 0)
  }
  return {
    version: PEAKS_FORMAT_VERSION,
    peaksPerSecond: PEAKS_PER_SECOND,
    sampleRate: PEAKS_SAMPLE_RATE,
    durationSec: Math.round((frames / sampleRate) * 1000) / 1000,
    sourceChecksum,
    min,
    max,
  }
}

/**
 * Decodes interleaved signed-16-bit little-endian PCM into per-channel
 * float arrays in [-1, 1] (the server's ffmpeg path decodes to the
 * same s16le working format before reducing). Trailing partial frames
 * are dropped, matching the streaming reducer's behaviour.
 */
export function s16leToChannels(
  bytes: Uint8Array,
  channelCount: number,
): { channels: Float32Array[]; frames: number } {
  const channels = Math.max(1, Math.floor(channelCount))
  const frameBytes = 2 * channels
  const frames = Math.floor(bytes.byteLength / frameBytes)
  const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frames))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      out[channel][frame] = view.getInt16((frame * channels + channel) * 2, true) / 32768
    }
  }
  return { channels: out, frames }
}
