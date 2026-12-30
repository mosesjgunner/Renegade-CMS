import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'

import {
  aggregateSubprocessMetrics,
  trackSubprocess,
  type SubprocessAggregate,
  type SubprocessMetrics,
} from '../core/subprocess-metrics'
import { probeAudioEngine, resolveFfmpegBinary, resolveFfprobeBinary } from './ffmpeg'
import { TailBuffer } from './tail-buffer'
import {
  assessHlsSegments,
  classifyVideoDelivery,
  frameHashesEqual,
  isFastStartMp4,
  type ArtifactVerification,
  type DetailedVideoProbe,
  type VideoDeliveryPlan,
  type VideoDeliveryReceipt,
} from './video-delivery'

export type VideoProbe = {
  durationSeconds: number
  width: number
  height: number
  container: string
  videoCodec: string
  audioCodec?: string
  checksum: string
  sizeBytes: number
}

export type VideoOutput = {
  key: 'baseline' | 'hls' | 'poster' | 'contact-sheet'
  mimeType: string
  bytes: Uint8Array
  checksum: string
  width?: number
  height?: number
}

export type VideoRecipe = {
  key: string
  version: number
  maxInputBytes: number
  maxDurationSeconds: number
  description: string
}

export const localVideoRecipe: VideoRecipe = {
  key: 'web-video-v1',
  version: 3,
  maxInputBytes: 250 * 1024 * 1024,
  maxDurationSeconds: 15 * 60,
  description:
    'H.264/AAC fast-start MP4, single-rendition HLS, poster, and contact sheet. ' +
    'CARP-03 (v3): delivery-profile streamcopy/remux for proven-compatible sources when ' +
    'opted in; the v2 encode commands remain the fallback for everything else.',
}

export type VideoProcessRequest = {
  source: Uint8Array
  recipe: VideoRecipe
  signal?: AbortSignal
  onProgress?: (progress: number) => Promise<void> | void
  /** CARP-03 rollout: opt-in streamcopy delivery. Absent/false = the
   * exact recipe v2 encode behavior. */
  delivery?: { streamcopy?: boolean }
}

export type VideoProcessResult = {
  metadata: VideoProbe
  outputs: VideoOutput[]
  subprocess?: SubprocessAggregate
  delivery?: VideoDeliveryReceipt
}

export interface VideoProcessor {
  readonly provider: string
  probe(source: Uint8Array, signal?: AbortSignal): Promise<VideoProbe>
  process(request: VideoProcessRequest): Promise<VideoProcessResult>
}

/** PERF-10: ffprobe gets the same discipline as the transcode commands —
 * a wall-clock bound (default 30 s, VIDEO_PROBE_TIMEOUT_MS overrides)
 * and a cap on accumulated stdout. Before this, probe() spawned ffprobe
 * with no timeout, no abort signal and unbounded output buffering, so
 * one malformed file could hold a media worker indefinitely. */
const probeTimeoutMs = (): number => {
  const parsed = Number(process.env.VIDEO_PROBE_TIMEOUT_MS)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30_000
}
const PROBE_STDOUT_CAP = 1_000_000

const digest = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

/** The single VIDEO_FFMPEG_THREADS read shared by every encode path. */
const ffmpegThreads = (): string => String(Number(process.env.VIDEO_FFMPEG_THREADS || 1))

async function command(
  binary: string,
  args: string[],
  options: { signal?: AbortSignal; timeoutMs: number; metrics?: SubprocessMetrics[] },
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      signal: options.signal,
    })
    // PERF-12 / F-B12: every transcode spawn is resource-instrumented;
    // the sample joins the caller's sink on any exit path.
    const tracker = trackSubprocess(child)
    const stderr = new TailBuffer(32_000)
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs)
    child.stderr.on('data', (chunk) => stderr.append(chunk))
    child.once('error', (error) => {
      options.metrics?.push(tracker.stop())
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      options.metrics?.push(tracker.stop())
      if (code === 0) resolve(stderr.text())
      else reject(new Error(`${binary} failed (${code ?? 'signal'}): ${stderr.tail(2000)}`))
    })
  })
}

/** Spawn a binary and capture bounded stdout (ffprobe JSON/CSV and
 * framemd5 live on stdout; the transcode `command` helper above reads
 * stderr). Rejects on timeout, non-zero exit, or output beyond the cap —
 * callers treat any of those as "unprovable", never as success. */
async function captureStdout(
  binary: string,
  args: string[],
  options: {
    signal?: AbortSignal
    timeoutMs: number
    metrics?: SubprocessMetrics[]
    capBytes?: number
  },
): Promise<string> {
  const cap = options.capBytes ?? 8_000_000
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], signal: options.signal })
    const tracker = trackSubprocess(child)
    const stderr = new TailBuffer(32_000)
    let stdout = ''
    let overflow = false
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (stdout.length < cap) stdout += String(chunk)
      else overflow = true
    })
    child.stderr.on('data', (chunk) => stderr.append(chunk))
    child.once('error', (error) => {
      clearTimeout(timer)
      options.metrics?.push(tracker.stop())
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      options.metrics?.push(tracker.stop())
      if (overflow) reject(new Error(`${binary} output exceeded ${cap} bytes.`))
      else if (code === 0) resolve(stdout)
      else reject(new Error(`${binary} failed (${code ?? 'signal'}): ${stderr.tail(2000)}`))
    })
  })
}

/** Display dimensions of the delivered baseline: a ±90°-rotated source
 * is auto-rotated upright by the encode (and refused for copy), so the
 * delivered frame swaps width/height before the 1280-wide cap applies. */
export const baselineDisplayDims = (facts: {
  width: number
  height: number
  rotationDegrees: number
}): { width: number; height: number } => {
  const rotated = Math.abs(facts.rotationDegrees % 180) === 90
  const displayWidth = rotated ? facts.height : facts.width
  const displayHeight = rotated ? facts.width : facts.height
  return {
    width: Math.min(1280, displayWidth),
    height: Math.round((displayHeight * Math.min(1, 1280 / displayWidth)) / 2) * 2,
  }
}

const parseFraction = (value: unknown): number | null => {
  if (typeof value !== 'string') return null
  const [num, den] = value.split('/').map(Number)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null
  return num / den
}

/** Local processor for the isolated media-heavy worker. No web request invokes it. */
export class LocalFfmpegVideoProcessor implements VideoProcessor {
  readonly provider = 'local-ffmpeg'
  constructor(
    private readonly ffmpeg = resolveFfmpegBinary(),
    private readonly ffprobe = resolveFfprobeBinary(),
  ) {}

  async probe(source: Uint8Array, signal?: AbortSignal): Promise<VideoProbe> {
    return this.probeMeasured(source, signal)
  }

  private async probeMeasured(
    source: Uint8Array,
    signal?: AbortSignal,
    metrics?: SubprocessMetrics[],
  ): Promise<VideoProbe> {
    const directory = path.join(os.tmpdir(), `renegade-video-probe-${randomUUID()}`)
    await mkdir(directory, { recursive: true })
    const input = path.join(directory, 'source.mp4')
    try {
      await writeFile(input, source)
      const child = spawn(
        this.ffprobe,
        ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', input],
        { stdio: ['ignore', 'pipe', 'pipe'], signal },
      )
      // PERF-12 / F-B12: the probe spawn is instrumented like the
      // transcode commands; its sample joins the caller's sink.
      const tracker = trackSubprocess(child)
      let stdout = ''
      const stderr = new TailBuffer(32_000)
      child.stdout.on('data', (chunk) => {
        if (stdout.length < PROBE_STDOUT_CAP) stdout += String(chunk)
      })
      child.stderr.on('data', (chunk) => stderr.append(chunk))
      await new Promise<void>((resolve, reject) => {
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
        }, probeTimeoutMs())
        child.once('error', (error) => {
          clearTimeout(timer)
          metrics?.push(tracker.stop())
          reject(error)
        })
        child.once('close', (code) => {
          clearTimeout(timer)
          metrics?.push(tracker.stop())
          if (timedOut) {
            reject(new Error(`ffprobe timed out after ${probeTimeoutMs()} ms.`))
          } else if (code === 0) {
            resolve()
          } else {
            reject(new Error(`ffprobe failed: ${stderr.tail(2000)}`))
          }
        })
      })
      const result = JSON.parse(stdout) as {
        streams?: Array<Record<string, unknown>>
        format?: Record<string, unknown>
      }
      const video = result.streams?.find((stream) => stream.codec_type === 'video')
      const audio = result.streams?.find((stream) => stream.codec_type === 'audio')
      const durationSeconds = Number(result.format?.duration || video?.duration || 0)
      const width = Number(video?.width || 0)
      const height = Number(video?.height || 0)
      if (!video || !durationSeconds || !width || !height)
        throw new Error('MP4 has no valid playable video stream.')
      return {
        durationSeconds,
        width,
        height,
        container: String(result.format?.format_name || 'mp4'),
        videoCodec: String(video.codec_name || 'unknown'),
        audioCodec: audio ? String(audio.codec_name || 'unknown') : undefined,
        checksum: digest(source),
        sizeBytes: source.byteLength,
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  /**
   * CARP-03: the bounded detailed probe the delivery classifier eats.
   * One JSON probe (streams + format + side data) plus one packet pass
   * (pts/dts/flags as compact CSV). Any failure in the packet pass
   * yields `packetAnalysis: null` — the classifier treats that as
   * unprovable and refuses every copy. Never throws for a source the
   * plain probe accepts, except where the plain probe would too.
   */
  private async probeDetailedMeasured(
    source: Uint8Array,
    signal?: AbortSignal,
    metrics?: SubprocessMetrics[],
  ): Promise<DetailedVideoProbe> {
    const directory = path.join(os.tmpdir(), `renegade-video-probe-${randomUUID()}`)
    await mkdir(directory, { recursive: true })
    const input = path.join(directory, 'source.mp4')
    try {
      await writeFile(input, source)
      const raw = await captureStdout(
        this.ffprobe,
        ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', input],
        { signal, timeoutMs: probeTimeoutMs(), metrics, capBytes: 8_000_000 },
      )
      const result = JSON.parse(raw) as {
        streams?: Array<Record<string, unknown>>
        format?: Record<string, unknown>
      }
      const streams = result.streams ?? []
      const video = streams.find((stream) => stream.codec_type === 'video')
      const audio = streams.find((stream) => stream.codec_type === 'audio')
      const durationSeconds = Number(result.format?.duration || video?.duration || 0)
      const width = Number(video?.width || 0)
      const height = Number(video?.height || 0)
      if (!video || !durationSeconds || !width || !height)
        throw new Error('MP4 has no valid playable video stream.')

      let rotationDegrees = 0
      let encrypted = false
      for (const stream of streams) {
        const sideData = Array.isArray(stream.side_data_list)
          ? (stream.side_data_list as Array<Record<string, unknown>>)
          : []
        for (const entry of sideData) {
          const type = String(entry.side_data_type ?? '')
          if (/encrypt/i.test(type)) encrypted = true
          if (type === 'Display Matrix' && typeof entry.rotation === 'number')
            rotationDegrees = entry.rotation
        }
        const tags = (stream.tags ?? {}) as Record<string, unknown>
        if (rotationDegrees === 0 && tags.rotate != null) {
          const parsed = Number(tags.rotate)
          if (Number.isFinite(parsed)) rotationDegrees = parsed
        }
      }

      let packetAnalysis: DetailedVideoProbe['packetAnalysis'] = null
      try {
        const csv = await captureStdout(
          this.ffprobe,
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_entries',
            'packet=pts_time,dts_time,flags',
            '-of',
            'csv=p=0',
            input,
          ],
          { signal, timeoutMs: 120_000, metrics, capBytes: 32_000_000 },
        )
        const pts: number[] = []
        const keyframes: number[] = []
        let dtsMonotonic = true
        let previousDts = -Infinity
        for (const line of csv.split('\n')) {
          const trimmed = line.trim()
          if (!trimmed) continue
          const [ptsRaw, dtsRaw, flags] = trimmed.split(',')
          const ptsValue = Number(ptsRaw)
          const dtsValue = Number(dtsRaw)
          if (!Number.isFinite(ptsValue)) continue
          pts.push(ptsValue)
          if (Number.isFinite(dtsValue)) {
            if (dtsValue <= previousDts) dtsMonotonic = false
            previousDts = dtsValue
          }
          if (flags?.includes('K')) keyframes.push(ptsValue)
        }
        if (pts.length) {
          const sorted = [...pts].sort((a, b) => a - b)
          const deltas: number[] = []
          for (let i = 1; i < sorted.length; i++) deltas.push(sorted[i] - sorted[i - 1])
          const medianDelta = deltas.length
            ? [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)]
            : 0
          let irregular = 0
          for (const delta of deltas) {
            if (medianDelta <= 0 || delta < medianDelta * 0.7 || delta > medianDelta * 1.4)
              irregular++
          }
          const sortedKeys = [...keyframes].sort((a, b) => a - b)
          let maxInterval: number | null = null
          if (sortedKeys.length) {
            maxInterval = 0
            for (let i = 1; i < sortedKeys.length; i++)
              maxInterval = Math.max(maxInterval, sortedKeys[i] - sortedKeys[i - 1])
            maxInterval = Math.max(maxInterval, durationSeconds - sortedKeys[sortedKeys.length - 1])
          }
          packetAnalysis = {
            keyframeIntervalMaxSeconds: maxInterval,
            firstPacketPtsSeconds: sorted[0],
            variableFrameRate: deltas.length > 0 && irregular / deltas.length > 0.05,
            monotonicPts: dtsMonotonic,
          }
        }
      } catch {
        packetAnalysis = null
      }

      const formatBitrate = Number(result.format?.bit_rate || 0) || null
      const videoBitrate = Number(video.bit_rate || 0) || null
      const audioBitrate = audio ? Number(audio.bit_rate || 0) || null : null
      return {
        durationSeconds,
        width,
        height,
        container: String(result.format?.format_name || 'mp4'),
        videoCodec: String(video.codec_name || 'unknown'),
        audioCodec: audio ? String(audio.codec_name || 'unknown') : undefined,
        checksum: digest(source),
        sizeBytes: source.byteLength,
        videoProfile: video.profile ? String(video.profile) : null,
        videoLevel:
          video.level != null && Number.isFinite(Number(video.level)) ? Number(video.level) : null,
        pixelFormat: video.pix_fmt ? String(video.pix_fmt) : null,
        colorSpace: video.color_space ? String(video.color_space) : null,
        colorTransfer: video.color_transfer ? String(video.color_transfer) : null,
        colorPrimaries: video.color_primaries ? String(video.color_primaries) : null,
        videoBitrateBps:
          videoBitrate ?? (formatBitrate != null ? formatBitrate - (audioBitrate ?? 0) : null),
        frameCount:
          video.nb_frames != null && Number.isFinite(Number(video.nb_frames))
            ? Number(video.nb_frames)
            : null,
        averageFrameRate: parseFraction(video.avg_frame_rate),
        rotationDegrees,
        fastStart: isFastStartMp4(source),
        encrypted,
        audioProfile: audio?.profile ? String(audio.profile) : null,
        audioChannels: audio?.channels != null ? Number(audio.channels) : null,
        audioSampleRate: audio?.sample_rate != null ? Number(audio.sample_rate) : null,
        audioBitrateBps: audioBitrate,
        packetAnalysis,
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  /** Decoded frame hashes (framemd5) for one file or playlist — the
   * no-quality-loss evidence for copy paths. */
  private async frameHashes(
    file: string,
    signal?: AbortSignal,
    metrics?: SubprocessMetrics[],
  ): Promise<string[]> {
    const output = await captureStdout(
      this.ffmpeg,
      [
        '-v',
        'error',
        '-i',
        file,
        '-map',
        '0:v:0',
        '-an',
        '-c:v',
        'rawvideo',
        '-f',
        'framemd5',
        '-',
      ],
      { signal, timeoutMs: 10 * 60_000, metrics, capBytes: 16_000_000 },
    )
    return output
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line.split(',').pop()?.trim() ?? '')
      .filter(Boolean)
  }

  async process(request: VideoProcessRequest): Promise<VideoProcessResult> {
    if (request.source.byteLength > request.recipe.maxInputBytes)
      throw new Error('Video exceeds the local processing byte limit.')
    if (request.delivery?.streamcopy) return this.processDelivery(request)
    const result = await this.processLegacy(request)
    const engine = await probeAudioEngine().catch(() => null)
    return {
      ...result,
      delivery: {
        receiptVersion: 1,
        mode: 'legacy-encode',
        plan: null,
        fingerprint: '',
        engine: {
          ffmpeg: engine?.ffmpeg.version ?? null,
          ffprobe: engine?.ffprobe.version ?? null,
        },
        streamEncodeCalls: 2,
        byteBudgetEncode: false,
        artifacts: [],
        verificationStatus: 'not-applicable',
      },
    }
  }

  private async processLegacy({ source, recipe, signal, onProgress }: VideoProcessRequest) {
    // PERF-12 / F-B12: probe + every transcode command report their
    // subprocess resource use; the aggregate rides the job result.
    const subprocessSamples: SubprocessMetrics[] = []
    const metadata = await this.probeMeasured(source, signal, subprocessSamples)
    if (metadata.durationSeconds > recipe.maxDurationSeconds)
      throw new Error('Video exceeds the local processing duration limit.')
    const directory = path.join(os.tmpdir(), `renegade-video-${randomUUID()}`)
    await mkdir(directory, { recursive: true })
    const input = path.join(directory, 'source.mp4')
    const baseline = path.join(directory, 'baseline.mp4')
    const playlist = path.join(directory, 'stream.m3u8')
    const poster = path.join(directory, 'poster.jpg')
    const sheet = path.join(directory, 'contact-sheet.jpg')
    try {
      await writeFile(input, source)
      await onProgress?.(10)
      const common = ['-hide_banner', '-nostdin', '-y', '-threads', ffmpegThreads(), '-i', input]
      await command(
        this.ffmpeg,
        [
          ...common,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          baseline,
        ],
        { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
      )
      await onProgress?.(45)
      await command(
        this.ffmpeg,
        [
          ...common,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '24',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-hls_time',
          '4',
          '-hls_playlist_type',
          'vod',
          '-hls_segment_filename',
          path.join(directory, 'segment-%03d.ts'),
          playlist,
        ],
        { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
      )
      await onProgress?.(75)
      await command(
        this.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-ss',
          String(Math.min(2, metadata.durationSeconds / 3)),
          '-i',
          input,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(1280,iw)':-2",
          poster,
        ],
        { signal, timeoutMs: 120_000, metrics: subprocessSamples },
      )
      await command(
        this.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-i',
          input,
          '-vf',
          `fps=${Math.max(0.1, 12 / metadata.durationSeconds)},scale=320:-2,tile=4x3`,
          '-frames:v',
          '1',
          sheet,
        ],
        { signal, timeoutMs: 180_000, metrics: subprocessSamples },
      )
      const files = await Promise.all([
        readFile(baseline),
        readFile(playlist),
        readFile(poster),
        readFile(sheet),
      ])
      const outputs: VideoOutput[] = [
        {
          key: 'baseline',
          mimeType: 'video/mp4',
          bytes: files[0],
          checksum: digest(files[0]),
          width: Math.min(1280, metadata.width),
          height: Math.round((metadata.height * Math.min(1, 1280 / metadata.width)) / 2) * 2,
        },
        {
          key: 'hls',
          mimeType: 'application/vnd.apple.mpegurl',
          bytes: files[1],
          checksum: digest(files[1]),
        },
        { key: 'poster', mimeType: 'image/jpeg', bytes: files[2], checksum: digest(files[2]) },
        {
          key: 'contact-sheet',
          mimeType: 'image/jpeg',
          bytes: files[3],
          checksum: digest(files[3]),
        },
      ]
      for (const segment of (await readdir(directory)).filter((item) => item.endsWith('.ts'))) {
        const bytes = await readFile(path.join(directory, segment))
        outputs.push({ key: 'hls', mimeType: 'video/mp2t', bytes, checksum: digest(bytes) })
      }
      await onProgress?.(100)
      return { metadata, outputs, subprocess: aggregateSubprocessMetrics(subprocessSamples) }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  /**
   * CARP-03 delivery path (opt-in): classify the probed source against
   * the versioned delivery profiles, copy/remux every essence the
   * profile proves compatible, encode only what the plan requires,
   * then VERIFY every artifact before returning it. A failed
   * verification throws — unverified outputs are never published.
   */
  private async processDelivery({
    source,
    recipe,
    signal,
    onProgress,
  }: VideoProcessRequest): Promise<VideoProcessResult> {
    const subprocessSamples: SubprocessMetrics[] = []
    const detailed = await this.probeDetailedMeasured(source, signal, subprocessSamples)
    if (detailed.durationSeconds > recipe.maxDurationSeconds)
      throw new Error('Video exceeds the local processing duration limit.')
    const metadata: VideoProbe = {
      durationSeconds: detailed.durationSeconds,
      width: detailed.width,
      height: detailed.height,
      container: detailed.container,
      videoCodec: detailed.videoCodec,
      audioCodec: detailed.audioCodec,
      checksum: detailed.checksum,
      sizeBytes: detailed.sizeBytes,
    }
    const plan = classifyVideoDelivery(detailed)
    const directory = path.join(os.tmpdir(), `renegade-video-${randomUUID()}`)
    await mkdir(directory, { recursive: true })
    const input = path.join(directory, 'source.mp4')
    const baseline = path.join(directory, 'baseline.mp4')
    const playlist = path.join(directory, 'stream.m3u8')
    const poster = path.join(directory, 'poster.jpg')
    const sheet = path.join(directory, 'contact-sheet.jpg')
    let streamEncodeCalls = 0
    try {
      await writeFile(input, source)
      await onProgress?.(10)
      const threads = ffmpegThreads()
      const hlsArgs = [
        '-hls_time',
        '4',
        '-hls_playlist_type',
        'vod',
        '-hls_segment_filename',
        path.join(directory, 'segment-%03d.ts'),
        playlist,
      ]
      // --- baseline MP4 ---
      if (plan.baseline.action === 'reuse-original') {
        await writeFile(baseline, source)
      } else if (plan.baseline.action === 'remux') {
        await command(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-i',
            input,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            baseline,
          ],
          { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
        )
      } else {
        streamEncodeCalls++
        await command(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-threads',
            threads,
            '-i',
            input,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '23',
            '-vf',
            "scale='min(1280,iw)':-2",
            ...(plan.hls.action === 'package-shared-encode'
              ? ['-force_key_frames', 'expr:gte(t,n_forced*4)']
              : []),
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            baseline,
          ],
          { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
        )
      }
      await onProgress?.(45)
      // --- HLS ---
      if (plan.hls.action === 'streamcopy') {
        await command(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-i',
            input,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-hls_flags',
            'independent_segments',
            ...hlsArgs,
          ],
          { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
        )
      } else if (plan.hls.action === 'package-shared-encode') {
        await command(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-i',
            baseline,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-hls_flags',
            'independent_segments',
            ...hlsArgs,
          ],
          { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
        )
      } else {
        streamEncodeCalls++
        await command(
          this.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-threads',
            threads,
            '-i',
            input,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '24',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            ...hlsArgs,
          ],
          { signal, timeoutMs: 20 * 60_000, metrics: subprocessSamples },
        )
      }
      await onProgress?.(70)
      // --- poster + contact sheet (frame extractions, as v2) ---
      await command(
        this.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-ss',
          String(Math.min(2, metadata.durationSeconds / 3)),
          '-i',
          input,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(1280,iw)':-2",
          poster,
        ],
        { signal, timeoutMs: 120_000, metrics: subprocessSamples },
      )
      await command(
        this.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-i',
          input,
          '-vf',
          `fps=${Math.max(0.1, 12 / metadata.durationSeconds)},scale=320:-2,tile=4x3`,
          '-frames:v',
          '1',
          sheet,
        ],
        { signal, timeoutMs: 180_000, metrics: subprocessSamples },
      )
      await onProgress?.(85)

      // --- verification (throws on any failure) ---
      const artifacts = await this.verifyDelivery({
        directory,
        input,
        baseline,
        playlist,
        poster,
        sheet,
        detailed,
        plan,
        signal,
        metrics: subprocessSamples,
      })
      await onProgress?.(95)

      const files = await Promise.all([
        readFile(baseline),
        readFile(playlist),
        readFile(poster),
        readFile(sheet),
      ])
      const dims = baselineDisplayDims(detailed)
      const outputs: VideoOutput[] = [
        {
          key: 'baseline',
          mimeType: 'video/mp4',
          bytes: files[0],
          checksum: digest(files[0]),
          width: dims.width,
          height: dims.height,
        },
        {
          key: 'hls',
          mimeType: 'application/vnd.apple.mpegurl',
          bytes: files[1],
          checksum: digest(files[1]),
        },
        { key: 'poster', mimeType: 'image/jpeg', bytes: files[2], checksum: digest(files[2]) },
        {
          key: 'contact-sheet',
          mimeType: 'image/jpeg',
          bytes: files[3],
          checksum: digest(files[3]),
        },
      ]
      const segmentNames = (await readdir(directory)).filter((item) => item.endsWith('.ts')).sort()
      for (const segment of segmentNames) {
        const bytes = await readFile(path.join(directory, segment))
        outputs.push({ key: 'hls', mimeType: 'video/mp2t', bytes, checksum: digest(bytes) })
      }
      const engine = await probeAudioEngine().catch(() => null)
      await onProgress?.(100)
      return {
        metadata,
        outputs,
        subprocess: aggregateSubprocessMetrics(subprocessSamples),
        delivery: {
          receiptVersion: 1,
          mode: 'streamcopy-delivery',
          plan,
          fingerprint: '',
          engine: {
            ffmpeg: engine?.ffmpeg.version ?? null,
            ffprobe: engine?.ffprobe.version ?? null,
          },
          streamEncodeCalls,
          byteBudgetEncode: plan.byteBudgetEncode,
          artifacts,
          verificationStatus: 'verified',
        },
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  /** Probe one produced file's streams/format as parsed JSON. */
  private async probeOutputJson(
    file: string,
    signal?: AbortSignal,
    metrics?: SubprocessMetrics[],
  ): Promise<{ streams: Array<Record<string, unknown>>; format: Record<string, unknown> }> {
    const raw = await captureStdout(
      this.ffprobe,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
      { signal, timeoutMs: probeTimeoutMs(), metrics, capBytes: 8_000_000 },
    )
    const parsed = JSON.parse(raw) as {
      streams?: Array<Record<string, unknown>>
      format?: Record<string, unknown>
    }
    return { streams: parsed.streams ?? [], format: parsed.format ?? {} }
  }

  /** Decode exactly one frame at `atSeconds` (input seek) and return its hash. */
  private async seekFrameHash(
    file: string,
    atSeconds: number,
    signal?: AbortSignal,
    metrics?: SubprocessMetrics[],
  ): Promise<string | null> {
    const output = await captureStdout(
      this.ffmpeg,
      [
        '-v',
        'error',
        '-ss',
        String(atSeconds),
        '-i',
        file,
        '-map',
        '0:v:0',
        '-an',
        '-frames:v',
        '1',
        '-c:v',
        'rawvideo',
        '-f',
        'framemd5',
        '-',
      ],
      { signal, timeoutMs: 120_000, metrics, capBytes: 1_000_000 },
    ).catch(() => '')
    const line = output.split('\n').find((entry) => entry && !entry.startsWith('#'))
    return line ? (line.split(',').pop()?.trim() ?? null) : null
  }

  /**
   * The CARP-03 format verification contract, executed against the
   * produced files before anything is published:
   * - baseline: decodes, H.264, expected dimensions, duration matches
   *   source, fast-start layout, A/V durations in sync; on copy paths
   *   the decoded frames are hash-equal to the source's (no quality
   *   loss is provable, not assumed) and a mid-file seek lands on the
   *   same frame as the source.
   * - HLS: every playlist segment exists, starts on a keyframe,
   *   decodes, and durations cover the source (assessHlsSegments);
   *   on streamcopy the playlist's decoded frames equal the source's.
   * - poster/contact-sheet: non-empty JPEG signatures.
   * Throws listing every failed reason when any artifact fails.
   */
  private async verifyDelivery(args: {
    directory: string
    input: string
    baseline: string
    playlist: string
    poster: string
    sheet: string
    detailed: DetailedVideoProbe
    plan: VideoDeliveryPlan
    signal?: AbortSignal
    metrics?: SubprocessMetrics[]
  }): Promise<ArtifactVerification[]> {
    const { detailed, plan, signal, metrics } = args
    const artifacts: ArtifactVerification[] = []
    const failures: string[] = []
    const copyEssence = plan.baseline.action !== 'encode' || plan.hls.action === 'streamcopy'
    const sourceHashes = copyEssence
      ? await this.frameHashes(args.input, signal, metrics).catch(() => [] as string[])
      : null
    const midTime = Math.max(0, detailed.durationSeconds / 2)

    // baseline
    {
      const checks: Record<string, boolean> = {}
      const reasons: string[] = []
      const probe = await this.probeOutputJson(args.baseline, signal, metrics).catch(() => null)
      const video = probe?.streams.find((stream) => stream.codec_type === 'video')
      const audio = probe?.streams.find((stream) => stream.codec_type === 'audio')
      const hashes = await this.frameHashes(args.baseline, signal, metrics).catch(
        () => [] as string[],
      )
      checks.decodable = hashes.length > 0
      checks.codecH264 = video?.codec_name === 'h264'
      const expected = baselineDisplayDims(detailed)
      checks.dimensions =
        Number(video?.width || 0) === expected.width &&
        Number(video?.height || 0) === expected.height
      const outDuration = Number(probe?.format?.duration || video?.duration || 0)
      checks.durationMatches = Math.abs(outDuration - detailed.durationSeconds) <= 0.5
      const baselineBytes = await readFile(args.baseline)
      checks.fastStart = isFastStartMp4(baselineBytes)
      checks.avSync =
        !detailed.audioCodec || !audio
          ? true
          : Math.abs(Number(video?.duration || 0) - Number(audio?.duration || 0)) <= 0.15
      if (plan.baseline.action !== 'encode' && sourceHashes) {
        checks.framesEqualSource = frameHashesEqual(sourceHashes, hashes)
        const seekHash = await this.seekFrameHash(args.baseline, midTime, signal, metrics)
        checks.seekFrameMatches = seekHash != null && sourceHashes.includes(seekHash)
      }
      for (const [name, ok] of Object.entries(checks)) if (!ok) reasons.push(`baseline_${name}`)
      artifacts.push({
        key: 'baseline',
        action: plan.baseline.action,
        status: reasons.length ? 'failed' : 'verified',
        checks,
        failureReasons: reasons,
      })
      failures.push(...reasons)
    }

    // HLS
    {
      const playlistText = await readFile(args.playlist, 'utf8')
      const entries: Array<{ duration: number; file: string }> = []
      const lines = playlistText.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('#EXTINF:')) {
          const duration = Number(lines[i].slice('#EXTINF:'.length).split(',')[0])
          const file = (lines[i + 1] ?? '').trim()
          if (file) entries.push({ duration, file })
        }
      }
      const segmentFacts = []
      for (let index = 0; index < entries.length; index++) {
        const segmentPath = path.join(args.directory, entries[index].file)
        let exists = true
        let firstPacketIsKeyframe: boolean | null = null
        let decodable: boolean | null = null
        try {
          const csv = await captureStdout(
            this.ffprobe,
            [
              '-v',
              'error',
              '-select_streams',
              'v:0',
              '-show_entries',
              'packet=flags',
              '-of',
              'csv=p=0',
              segmentPath,
            ],
            { signal, timeoutMs: probeTimeoutMs(), metrics, capBytes: 2_000_000 },
          )
          const firstLine = csv.split('\n').find((line) => line.trim())
          firstPacketIsKeyframe = firstLine?.includes('K') ?? false
          const segmentHashes = await this.frameHashes(segmentPath, signal, metrics).catch(
            () => [] as string[],
          )
          decodable = segmentHashes.length > 0
        } catch {
          exists = false
        }
        segmentFacts.push({
          index,
          durationSeconds: entries[index].duration,
          exists,
          firstPacketIsKeyframe,
          decodable,
        })
      }
      const assessment = assessHlsSegments(segmentFacts, detailed.durationSeconds)
      const checks: Record<string, boolean> = { ...assessment.checks }
      const reasons = [...assessment.failureReasons]
      if (plan.hls.action === 'streamcopy' && sourceHashes) {
        const playlistHashes = await this.frameHashes(args.playlist, signal, metrics).catch(
          () => [] as string[],
        )
        checks.framesEqualSource = frameHashesEqual(sourceHashes, playlistHashes)
        if (!checks.framesEqualSource) reasons.push('hls_frames_differ_from_source')
        const seekHash = await this.seekFrameHash(args.playlist, midTime, signal, metrics)
        checks.seekFrameMatches = seekHash != null && sourceHashes.includes(seekHash)
        if (!checks.seekFrameMatches) reasons.push('hls_seek_frame_mismatch')
      }
      artifacts.push({
        key: 'hls',
        action: plan.hls.action,
        status: reasons.length ? 'failed' : 'verified',
        checks,
        failureReasons: reasons,
      })
      failures.push(...reasons)
    }

    // poster + contact sheet
    for (const [key, file] of [
      ['poster', args.poster],
      ['contact-sheet', args.sheet],
    ] as const) {
      const bytes = await readFile(file).catch(() => new Uint8Array())
      const checks = {
        nonEmpty: bytes.byteLength > 0,
        jpegSignature: bytes.byteLength > 2 && bytes[0] === 0xff && bytes[1] === 0xd8,
      }
      const reasons = Object.entries(checks)
        .filter(([, ok]) => !ok)
        .map(([name]) => `${key}_${name}`)
      artifacts.push({
        key,
        action: 'frame-extract',
        status: reasons.length ? 'failed' : 'verified',
        checks,
        failureReasons: reasons,
      })
      failures.push(...reasons)
    }

    if (failures.length)
      throw new Error(`Video delivery verification failed: ${failures.join(', ')}`)
    return artifacts
  }
}

/** Provider seam: deployments can upload privately and return the same normalized contract. */
export function configuredVideoProcessor(): VideoProcessor {
  if ((process.env.VIDEO_PROCESSOR || 'local-ffmpeg') !== 'local-ffmpeg') {
    throw new Error('External VIDEO_PROCESSOR selected but no provider adapter is installed.')
  }
  return new LocalFfmpegVideoProcessor()
}

export function validateWebVtt(bytes: Uint8Array) {
  if (bytes.byteLength > 5 * 1024 * 1024) throw new Error('Caption file exceeds 5 MiB.')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  if (!text.startsWith('WEBVTT')) throw new Error('Captions must be valid WebVTT.')
  if (/<script|javascript:|<iframe/i.test(text))
    throw new Error('Caption file contains unsafe markup.')
  const cues = [
    ...text.matchAll(/(?:^|\n)(\d{2}:)?\d{2}:\d{2}\.\d{3}\s+-->\s+(\d{2}:)?\d{2}:\d{2}\.\d{3}/g),
  ]
  if (!cues.length) throw new Error('Caption file contains no timed cues.')
  return { cueCount: cues.length, checksum: digest(bytes) }
}
