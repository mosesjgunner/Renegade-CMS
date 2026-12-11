/**
 * POD-08 — Server waveform peaks for media assets.
 *
 * Peaks are generated on the server (never in the browser from the
 * delivery file) so every player shows the same waveform and cueing is
 * sample-honest. Generation follows the `audio-recipe-task` pattern in
 * tasks.ts: a queued Payload task (`media-peaks`) wraps
 * `generatePeaksForAsset`, which resolves the asset's original bytes
 * exactly like `processAudioRecipe` does, decodes them with the local
 * ffmpeg (the repo's `local-ffmpeg` pattern from video.ts), reduces
 * the PCM to min/max pairs, and stores the result on the asset's
 * `waveformPeaks` json field.
 *
 * Peaks format (version 1):
 * - `peaksPerSecond: 100` — the stated resolution: 100 min/max pairs
 *   per second of audio (480-sample buckets at the 48 kHz working
 *   rate), enough for 0.1 s cue precision at full zoom.
 * - `min` / `max`: parallel arrays of peak amplitudes in [-1, 1],
 *   rounded to 4 decimal places, merged across channels (min of mins,
 *   max of maxes) — a single overview lane, which is what the desk
 *   waveform renders.
 * - `sourceChecksum`: the asset checksum the peaks were computed from.
 *   Re-running the job for unchanged bytes is a no-op (idempotent):
 *   the stored peaks are returned without decoding again.
 *
 * The pure reduction (`computePeaksFromPcm`) is unit-tested directly;
 * `generatePeaksForBytes` runs the real ffmpeg decode path and is
 * covered against a generated WAV fixture in the POD-08 tests.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'

import { trackSubprocess, type SubprocessMetrics } from '../core/subprocess-metrics'
import type { AppConfig } from '../core/config'
import { resolveFfmpegBinary } from './ffmpeg'
import { mediaStorage, type MediaStorage } from './storage'
import { TailBuffer } from './tail-buffer'
import { MediaWorkflowError } from './workflow'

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

const round4 = (value: number): number => Math.round(value * 10000) / 10000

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
    min[peak] = round4(Number.isFinite(lo) ? lo : 0)
    max[peak] = round4(Number.isFinite(hi) ? hi : 0)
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
 * Streaming peaks reducer (PERF-11 F-B2): consumes s16le mono PCM in
 * arbitrary chunks and emits exactly the WaveformPeaksData that
 * computePeaksFromPcm produces for the same samples — but holds only the
 * output arrays plus one partial bucket in memory, instead of the whole
 * decoded PCM. The previous decode buffered every sample of the input
 * (a multi-hour audio file decodes to gigabytes of Float32Array) before
 * reducing; the reduction only ever needs the running min/max of the
 * current 480-sample bucket.
 */
export class PeaksStreamReducer {
  private readonly bucketFrames: number
  private readonly min: number[] = []
  private readonly max: number[] = []
  private frames = 0
  private bucketCount = 0
  private bucketMin = Infinity
  private bucketMax = -Infinity
  private leftover: Buffer | undefined

  constructor(
    private readonly sampleRate: number,
    private readonly sourceChecksum: string,
  ) {
    this.bucketFrames = Math.max(1, Math.round(sampleRate / PEAKS_PER_SECOND))
  }

  push(chunk: Buffer): void {
    const data = this.leftover ? Buffer.concat([this.leftover, chunk]) : chunk
    const usable = data.length - (data.length % 2)
    this.leftover = usable < data.length ? Buffer.from(data.subarray(usable)) : undefined
    for (let i = 0; i < usable; i += 2) {
      const sample = data.readInt16LE(i) / 32768
      if (sample < this.bucketMin) this.bucketMin = sample
      if (sample > this.bucketMax) this.bucketMax = sample
      this.frames++
      if (++this.bucketCount === this.bucketFrames) this.flushBucket()
    }
  }

  private flushBucket(): void {
    this.min.push(round4(Number.isFinite(this.bucketMin) ? this.bucketMin : 0))
    this.max.push(round4(Number.isFinite(this.bucketMax) ? this.bucketMax : 0))
    this.bucketMin = Infinity
    this.bucketMax = -Infinity
    this.bucketCount = 0
  }

  finish(): WaveformPeaksData {
    if (this.bucketCount > 0) this.flushBucket()
    return {
      version: PEAKS_FORMAT_VERSION,
      peaksPerSecond: PEAKS_PER_SECOND,
      sampleRate: PEAKS_SAMPLE_RATE,
      durationSec: Math.round((this.frames / this.sampleRate) * 1000) / 1000,
      sourceChecksum: this.sourceChecksum,
      min: this.min,
      max: this.max,
    }
  }
}

const runFfmpegDecodeToPeaks = async (
  inputPath: string,
  ffmpeg: string,
  sourceChecksum: string,
  videoDemuxer?: string,
  metrics?: SubprocessMetrics[],
): Promise<WaveformPeaksData> =>
  await new Promise((resolve, reject) => {
    // Decode to the working format (48 kHz, mono mix-down for the
    // overview lane) as signed 16-bit PCM on stdout, reduced to peaks
    // as it streams (see PeaksStreamReducer).
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        ...(videoDemuxer ? ['-protocol_whitelist', 'file', '-f', videoDemuxer] : []),
        '-i',
        inputPath,
        ...(videoDemuxer ? ['-t', '120', '-vn'] : []),
        '-ac',
        '1',
        '-ar',
        String(PEAKS_SAMPLE_RATE),
        '-f',
        's16le',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const reducer = new PeaksStreamReducer(PEAKS_SAMPLE_RATE, sourceChecksum)
    // PERF-14 / F-B12: instrumented through the shared sampler.
    const tracker = trackSubprocess(child)
    const stderr = new TailBuffer(8000)
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.stdout.on('data', (chunk: Buffer) => reducer.push(chunk))
    child.stderr.on('data', (chunk) => stderr.append(chunk))
    child.once('error', (error) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      if (code !== 0) {
        reject(new Error(`ffmpeg peaks decode failed (${code ?? 'signal'}): ${stderr.tail(1000)}`))
        return
      }
      resolve(reducer.finish())
    })
  })

/**
 * Generates peaks from raw audio bytes via the real ffmpeg decode
 * path. The container is sniffed by ffmpeg itself; the temp input file
 * carries no extension trust (ffmpeg probes content, not names).
 */
export async function generatePeaksForBytes(
  bytes: Uint8Array,
  options: {
    ffmpeg?: string
    sourceChecksum?: string
    videoDemuxer?: string
    metrics?: SubprocessMetrics[]
  } = {},
): Promise<WaveformPeaksData> {
  const sourceChecksum =
    options.sourceChecksum ?? `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  const directory = await mkdtemp(path.join(os.tmpdir(), 'renegade-peaks-'))
  const input = path.join(directory, 'source')
  try {
    await writeFile(input, bytes)
    const peaks = await runFfmpegDecodeToPeaks(
      input,
      resolveFfmpegBinary(options.ffmpeg),
      sourceChecksum,
      options.videoDemuxer,
      options.metrics,
    )
    if (peaks.min.length === 0) throw new MediaWorkflowError('Audio decoded to zero samples.', 422)
    return peaks
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * The queued job's core (task slug `media-peaks` in tasks.ts): resolves
 * the asset's original bytes like `processAudioRecipe`, generates
 * peaks, and stores them on `waveformPeaks`. Idempotent: when the
 * stored peaks' sourceChecksum already matches the asset checksum,
 * the stored peaks are returned and nothing is decoded or written.
 */
export async function generatePeaksForAsset(
  payload: Payload,
  config: AppConfig,
  assetId: string,
  storageOverride?: MediaStorage,
  metrics?: SubprocessMetrics[],
): Promise<WaveformPeaksData> {
  const asset = (await payload.findByID({
    collection: 'media-assets',
    id: assetId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown> | null

  if (!asset) throw new MediaWorkflowError('Media asset not found.', 404)
  if (asset.kind !== 'audio' && asset.kind !== 'video')
    throw new MediaWorkflowError('Asset has no supported audio source.', 400)

  const existing = asset.waveformPeaks as WaveformPeaksData | undefined
  if (
    existing &&
    existing.version === PEAKS_FORMAT_VERSION &&
    typeof asset.checksum === 'string' &&
    asset.checksum.length > 0 &&
    existing.sourceChecksum === asset.checksum
  ) {
    return existing
  }

  const storage = storageOverride ?? mediaStorage(config)
  let key = String(asset.storageLocation || '')
  if (asset.originalBlob) {
    const blobId =
      typeof asset.originalBlob === 'object' && asset.originalBlob !== null
        ? String((asset.originalBlob as { id?: string }).id)
        : String(asset.originalBlob)
    const blob = (await payload
      .findByID({
        collection: 'media-blobs',
        id: blobId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => undefined)) as unknown as Record<string, unknown> | undefined
    if (blob?.storageKey) key = String(blob.storageKey)
  }
  if (key.startsWith('local://')) key = key.slice('local://'.length)

  const videoDemuxer =
    asset.kind === 'video'
      ? ({ 'video/mp4': 'mov', 'video/webm': 'matroska' } as Record<string, string>)[
          String(asset.mimeType)
        ]
      : undefined
  if (
    asset.kind === 'video' &&
    (!videoDemuxer || !(Number(asset.durationSeconds) > 0 && Number(asset.durationSeconds) <= 120))
  )
    throw new MediaWorkflowError('Unsupported video waveform source.', 400)
  const originalBytes = await storage.get(key)
  if (!originalBytes)
    throw new MediaWorkflowError('Original audio file is missing from storage.', 404)

  const peaks = await generatePeaksForBytes(originalBytes, {
    videoDemuxer,
    sourceChecksum:
      typeof asset.checksum === 'string' && asset.checksum ? asset.checksum : undefined,
    metrics,
  })

  await payload.update({
    collection: 'media-assets',
    id: assetId,
    overrideAccess: true,
    data: { waveformPeaks: peaks },
  } as never)

  return peaks
}
