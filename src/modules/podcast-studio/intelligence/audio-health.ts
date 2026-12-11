/**
 * Audio pass — PCM-level health analysis (PURE core + ffmpeg decode).
 *
 * One measurement core shared by the render's source-health report,
 * the file cleanup chain, and the pre-record room check:
 *
 * - peak / RMS level,
 * - noise floor: the 10th-percentile 50 ms window RMS — what a room
 *   sounds like when nobody is talking,
 * - speech level: the 90th-percentile 50 ms window RMS — how loud the
 *   voice actually arrives,
 * - clipped ranges: runs of full-scale samples. A single sample at
 *   0 dBFS is a hot peak, not proof of clipping; a RANGE requires at
 *   least `minClipFrames` consecutive at-rail frames (the flat top a
 *   hard clip leaves behind), and nearby ranges merge. Clipping is
 *   REPORTED here, never repaired — clipped audio is gone, and the
 *   honest move is to flag it (the gap sheet's control rule).
 *
 * The pure core runs on decoded s16le PCM so it is headlessly
 * testable; `measureFileHealth` decodes through the shared engine
 * resolver (src/modules/media/ffmpeg.ts) exactly like the render's
 * own PCM cross-check does.
 */
import { spawn } from 'node:child_process'

import { trackSubprocess, type SubprocessMetrics } from '../../core/subprocess-metrics'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../media/ffmpeg'
import { TailBuffer } from '../../media/tail-buffer'

export type ClippedRange = {
  startSec: number
  endSec: number
  /** The rail level the flat top sits at (≈ 0 dBFS for full-scale clipping). */
  peakDbfs: number
  /** At-rail frames inside the range. */
  frames: number
}

export type PcmHealth = {
  durationSec: number
  sampleRate: number
  channels: number
  peakDbfs: number
  rmsDbfs: number
  noiseFloorDbfs: number
  speechLevelDbfs: number
  clippedRanges: ClippedRange[]
  /** Total at-rail frames, including isolated hot peaks that are not ranges. */
  atRailFrames: number
}

export class AudioHealthError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AudioHealthError'
    this.code = code
  }
}

const DB_FLOOR = -120
const toDb = (linear: number): number =>
  linear > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(linear)) : DB_FLOOR

export type ClipDetectionOptions = {
  /** Consecutive at-rail frames that count as a flat top. Default 4. */
  minClipFrames?: number
  /** Ranges closer than this merge into one. Default 0.05 s. */
  mergeGapSec?: number
  /** |sample| at or above this (of 32768) counts as at-rail. Default 32767. */
  railThreshold?: number
}

/**
 * Analyses interleaved s16le PCM. Windows are 50 ms; percentiles are
 * taken over window RMS values so a few loud bursts cannot move the
 * noise floor and a few pauses cannot move the speech level.
 */
/**
 * Streaming PCM health analyzer (PERF-11 F-B2). The analysis is a single
 * sequential pass over frames, so it never needed the whole decode in
 * memory: this class carries only the running statistics, the 50 ms
 * window RMS series (output-sized) and any partial frame split across a
 * chunk boundary. `analyzePcmHealth` below is the same computation fed
 * one in-memory array; `measureFileHealth` streams the ffmpeg decode
 * through it, so a multi-hour file no longer materializes a full
 * Int16Array of its samples before analysis can start.
 */
export class PcmHealthAnalyzer {
  private readonly channels: number
  private readonly sampleRate: number
  private readonly minClipFrames: number
  private readonly mergeGapFrames: number
  private readonly rail: number
  private readonly windowFrames: number
  private frames = 0
  private peak = 0
  private sumSquares = 0
  private readonly windowRms: number[] = []
  private windowSum = 0
  private windowCount = 0
  private readonly ranges: ClippedRange[] = []
  private atRailFrames = 0
  private runStart = -1
  private runLength = 0
  private runPeak = 0
  private carry: number[] = []

  constructor(
    input: { channels: number; sampleRate: number },
    clipOptions: ClipDetectionOptions = {},
  ) {
    this.channels = Math.max(1, Math.floor(input.channels) || 1)
    this.sampleRate = input.sampleRate > 0 ? input.sampleRate : 48000
    this.minClipFrames = clipOptions.minClipFrames ?? 4
    this.mergeGapFrames = Math.round((clipOptions.mergeGapSec ?? 0.05) * this.sampleRate)
    this.rail = clipOptions.railThreshold ?? 32767
    this.windowFrames = Math.max(1, Math.round(this.sampleRate * 0.05))
  }

  private closeRun(endFrame: number): void {
    if (this.runStart >= 0 && this.runLength >= this.minClipFrames) {
      this.ranges.push({
        startSec: this.runStart / this.sampleRate,
        endSec: endFrame / this.sampleRate,
        peakDbfs: toDb(this.runPeak / 32768),
        frames: this.runLength,
      })
    }
    this.runStart = -1
    this.runLength = 0
    this.runPeak = 0
  }

  push(samples: Int16Array): void {
    let data: Int16Array = samples
    if (this.carry.length > 0) {
      const merged = new Int16Array(this.carry.length + samples.length)
      merged.set(this.carry)
      merged.set(samples, this.carry.length)
      data = merged
      this.carry = []
    }
    const wholeFrames = Math.floor(data.length / this.channels)
    for (let local = 0; local < wholeFrames; local++) {
      const frame = this.frames + local
      let framePeak = 0
      let frameSquareSum = 0
      for (let ch = 0; ch < this.channels; ch++) {
        const value = data[local * this.channels + ch]
        const abs = Math.abs(value)
        if (abs > framePeak) framePeak = abs
        frameSquareSum += value * value
      }
      if (framePeak > this.peak) this.peak = framePeak
      const meanSquare = frameSquareSum / this.channels / (32768 * 32768)
      this.sumSquares += meanSquare
      this.windowSum += meanSquare
      this.windowCount++
      if (this.windowCount === this.windowFrames) {
        this.windowRms.push(Math.sqrt(this.windowSum / this.windowCount))
        this.windowSum = 0
        this.windowCount = 0
      }
      if (framePeak >= this.rail) {
        this.atRailFrames++
        if (this.runStart < 0) {
          this.runStart = frame
          this.runLength = 1
          this.runPeak = framePeak
        } else {
          this.runLength++
          if (framePeak > this.runPeak) this.runPeak = framePeak
        }
      } else if (this.runStart >= 0) {
        this.closeRun(frame)
      }
    }
    this.frames += wholeFrames
    const used = wholeFrames * this.channels
    if (used < data.length) this.carry = Array.from(data.subarray(used))
  }

  finish(): PcmHealth {
    const { channels, sampleRate, frames } = this
    if (this.windowCount > 0) this.windowRms.push(Math.sqrt(this.windowSum / this.windowCount))
    this.closeRun(frames)

    // Merge ranges separated by less than the merge gap (a clipped
    // passage with brief dips below the rail is one damaged section).
    const merged: ClippedRange[] = []
    for (const range of this.ranges) {
      const prev = merged[merged.length - 1]
      if (prev && range.startSec - prev.endSec <= this.mergeGapFrames / sampleRate) {
        prev.endSec = range.endSec
        prev.frames += range.frames
        prev.peakDbfs = Math.max(prev.peakDbfs, range.peakDbfs)
      } else {
        merged.push({ ...range })
      }
    }

    const sorted = [...this.windowRms].sort((a, b) => a - b)
    const percentile = (p: number): number => {
      if (sorted.length === 0) return 0
      const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))
      return sorted[index]
    }

    return {
      durationSec: frames / sampleRate,
      sampleRate,
      channels,
      peakDbfs: toDb(this.peak / 32768),
      rmsDbfs: frames > 0 ? toDb(Math.sqrt(this.sumSquares / frames)) : DB_FLOOR,
      noiseFloorDbfs: toDb(percentile(0.1)),
      speechLevelDbfs: toDb(percentile(0.9)),
      clippedRanges: merged.map((range) => ({
        ...range,
        startSec: Math.round(range.startSec * 1000) / 1000,
        endSec: Math.round(range.endSec * 1000) / 1000,
        peakDbfs: Math.round(range.peakDbfs * 10) / 10,
      })),
      atRailFrames: this.atRailFrames,
    }
  }
}

export const analyzePcmHealth = (
  samples: Int16Array,
  input: { channels: number; sampleRate: number },
  clipOptions: ClipDetectionOptions = {},
): PcmHealth => {
  const analyzer = new PcmHealthAnalyzer(input, clipOptions)
  analyzer.push(samples)
  return analyzer.finish()
}

// ---------------------------------------------------------------------------
// File decoding (real ffmpeg, through the shared resolver)
// ---------------------------------------------------------------------------

type ProbedShape = { channels: number; sampleRate: number }

/**
 * PERF-10: both spawns in this module get the media lane's subprocess
 * discipline — a SIGKILL timeout and bounded probe output. Before this,
 * a hung ffprobe/ffmpeg held the caller (room check, cleanup, render)
 * indefinitely and probe stdout accumulated without a cap.
 */
const PROBE_TIMEOUT_MS = 30_000
const DECODE_TIMEOUT_MS = 120_000
const PROBE_STDOUT_CAP = 1_000_000

const probeShape = async (
  filePath: string,
  ffprobe: string,
  metrics?: SubprocessMetrics[],
): Promise<ProbedShape> => {
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-select_streams', 'a:0', filePath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    // PERF-14 / F-B12: instrumented through the shared sampler.
    const tracker = trackSubprocess(child)
    let out = ''
    const err = new TailBuffer(2000)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, PROBE_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length < PROBE_STDOUT_CAP) out += String(chunk)
    })
    child.stderr.on('data', (chunk) => err.append(chunk))
    child.once('error', (error) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      if (timedOut) {
        reject(
          new AudioHealthError(
            'AUDIO_HEALTH_PROBE_FAILED',
            `ffprobe timed out after ${PROBE_TIMEOUT_MS} ms on ${filePath}`,
          ),
        )
      } else if (code === 0) {
        resolve(out)
      } else {
        reject(
          new AudioHealthError(
            'AUDIO_HEALTH_PROBE_FAILED',
            `ffprobe failed (${code ?? 'signal'}) on ${filePath}: ${err.tail(400)}`,
          ),
        )
      }
    })
  })
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{ channels?: number; sample_rate?: string }>
  }
  const stream = parsed.streams?.[0]
  return {
    channels: Number(stream?.channels ?? 0) || 1,
    sampleRate: Number(stream?.sample_rate ?? 0) || 48000,
  }
}

/**
 * Streams the ffmpeg PCM decode through the health analyzer (PERF-11
 * F-B2): stdout chunks are reduced as they arrive — carrying a split
 * sample's odd byte across chunks — instead of concatenating the whole
 * decode into one Buffer and Int16Array before analysis.
 */
const decodeAndAnalyze = async (
  filePath: string,
  ffmpeg: string,
  shape: ProbedShape,
  clip?: ClipDetectionOptions,
  metrics?: SubprocessMetrics[],
): Promise<PcmHealth> => {
  const analyzer = new PcmHealthAnalyzer(shape, clip)
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-f',
        's16le',
        '-acodec',
        'pcm_s16le',
        '-ac',
        String(shape.channels),
        '-ar',
        String(shape.sampleRate),
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const err = new TailBuffer(2000)
    // PERF-14 / F-B12: instrumented through the shared sampler.
    const tracker = trackSubprocess(child)
    let timedOut = false
    let leftoverByte: Buffer | undefined
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, DECODE_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      const data = leftoverByte ? Buffer.concat([leftoverByte, chunk]) : chunk
      const usable = data.length - (data.length % 2)
      leftoverByte = usable < data.length ? Buffer.from(data.subarray(usable)) : undefined
      if (usable > 0) {
        analyzer.push(new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + usable)))
      }
    })
    child.stderr.on('data', (chunk) => err.append(chunk))
    child.once('error', (error) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      metrics?.push(tracker.stop())
      if (timedOut) {
        reject(
          new AudioHealthError(
            'AUDIO_HEALTH_DECODE_FAILED',
            `ffmpeg PCM decode timed out after ${DECODE_TIMEOUT_MS} ms on ${filePath}`,
          ),
        )
      } else if (code === 0) {
        resolve()
      } else {
        reject(
          new AudioHealthError(
            'AUDIO_HEALTH_DECODE_FAILED',
            `ffmpeg PCM decode failed (${code ?? 'signal'}) on ${filePath}: ${err.tail(400)}`,
          ),
        )
      }
    })
  })
  return analyzer.finish()
}

/** Decodes a file through the resolved engine and analyses its PCM health. */
export const measureFileHealth = async (
  filePath: string,
  options: {
    ffmpeg?: string
    ffprobe?: string
    clip?: ClipDetectionOptions
    metrics?: SubprocessMetrics[]
  } = {},
): Promise<PcmHealth> => {
  const ffmpeg = resolveFfmpegBinary(options.ffmpeg)
  const ffprobe = resolveFfprobeBinary(options.ffprobe)
  const shape = await probeShape(filePath, ffprobe, options.metrics)
  return decodeAndAnalyze(filePath, ffmpeg, shape, options.clip, options.metrics)
}
