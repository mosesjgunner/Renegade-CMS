/**
 * CARP-06 — timeline client executor: renders a compiled canonical
 * frame plan to a muxed MP4 in the browser.
 *
 * Implements the CARP-05B seam's `ClientExecutor` interface, so the
 * CARP-01 contract still decides whether this runs at all. Before
 * encoding a single frame it re-compiles the frame plan from the
 * project document and refuses unless the plan digest equals the one
 * bound into the WorkSpec — a stale edit can never ride an old plan.
 *
 * Rendering follows the frame plan exactly (`pictureAt` per output
 * frame, `audioBetween` per audio window): the first picture lane is
 * the base frame; a second picture lane is composited as a
 * picture-in-picture inset (bottom-right quarter, the PiP preview's
 * default corner). Sources are drawn through an injected
 * `TimelineMediaProvider`:
 *
 * - `SyntheticTimelineProvider` — deterministic generated media, for
 *   proofs and tests;
 * - `VideoElementFrameProvider` — real media files through
 *   HTMLVideoElement seeking, bounded to the clip windows the plan
 *   actually touches, in timeline order. It cannot supply audio
 *   samples (no demuxer without a new dependency — the Mediabunny
 *   question in the CARP-06 receipt), so a timeline with a sound
 *   lane refuses explicitly instead of exporting silent video.
 *
 * Encoding is WebCodecs AVC (+ AAC when a sound lane is present),
 * muxed by the in-repo MP4 muxer. Every VideoFrame is closed; the
 * encode queue is backpressured; cancel is honoured between frames.
 * The finished file goes to the injected output sink (OPFS in the
 * browser, memory in tests) and the seam receives digest + size.
 */

import type { Decision, WorkSpec } from '../../core/compute-policy'
import {
  compileCfr30FramePlan,
  type Cfr30FramePlanSource,
} from '../video-project/canonical-frame-plan'
import type { ClientExecutionResult, ClientExecutor } from './browser-execution'
import { Mp4Muxer } from './mp4-mux'
import { framePlanDigest } from './video-export-spec'

export interface TimelineMediaProvider {
  /** Draw one source frame into `ctx` covering `rect`. */
  drawPicture(
    ctx: OffscreenCanvasRenderingContext2D,
    mediaId: string,
    sourceFrame: number,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<void>
  /** Mono 48 kHz PCM for a source sample window. Providers that
   * cannot extract audio throw — the executor turns that into an
   * explicit refusal, never silent video. */
  readAudio(mediaId: string, sourceStartSample: number, sampleCount: number): Promise<Float32Array>
}

const FRAME_DURATION_US = 33333 // 30 fps, matches the CFR30 plan clock

export class TimelineClientExecutor implements ClientExecutor {
  private cancelled = false

  constructor(
    private readonly input: {
      document: unknown
      sources: ReadonlyMap<string, Cfr30FramePlanSource>
      provider: TimelineMediaProvider
      onOutput?: (bytes: Uint8Array) => Promise<void>
    },
  ) {}

  cancel(): void {
    this.cancelled = true
  }

  async execute(
    spec: WorkSpec,
    _decision: Decision,
    onProgress: (note: string, data?: Record<string, unknown>) => Promise<void>,
  ): Promise<ClientExecutionResult> {
    this.cancelled = false
    const normalized = spec.recipe.normalized as {
      codec?: string
      width?: number
      height?: number
      frames?: number
      videoBitrate?: number
      audioCodec?: string
      audioBitrate?: number
      planDigest?: string
    }
    const width = normalized.width ?? 0
    const height = normalized.height ?? 0
    const frameCount = normalized.frames ?? 0
    if (!width || !height || !frameCount)
      throw new Error('export spec is missing its profile facts')

    const compiled = compileCfr30FramePlan(this.input.document, this.input.sources)
    if (!compiled.ok) throw new Error(`frame plan refused (${compiled.reason})`)
    const plan = compiled.plan
    // Recompute the spec builder's plan digest; any drift between
    // the document the spec was built from and this one refuses.
    const audioWindows = plan.audioBetween(0n, BigInt(frameCount))
    const pictureLaneIds = new Set<string>()
    for (let frame = 0n; frame < BigInt(frameCount); frame += 1n)
      for (const hit of plan.pictureAt(frame)) pictureLaneIds.add(hit.laneId)
    const planDigest = framePlanDigest(plan, {
      frames: frameCount,
      width,
      height,
      pictureLaneIds: [...pictureLaneIds],
    })
    if (normalized.planDigest && planDigest !== normalized.planDigest)
      throw new Error('frame plan digest does not match the export spec (stale plan)')

    const hasAudio = audioWindows.length > 0
    const muxer = new Mp4Muxer()
    let avcC: Uint8Array | null = null
    let esds: Uint8Array | null = null
    const encoderErrors: string[] = []

    const videoEncoder = new VideoEncoder({
      output: (chunk, metadata) => {
        if (!avcC && metadata?.decoderConfig?.description) {
          avcC = new Uint8Array(metadata.decoderConfig.description as ArrayBuffer)
          muxer.addVideoTrack({ width, height, avcC })
        }
        if (!avcC) {
          encoderErrors.push('video chunk arrived before decoder config')
          return
        }
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        muxer.addVideoSample({
          data,
          duration: 1000, // 30000 timescale / 30 fps
          keyframe: chunk.type === 'key',
        })
      },
      error: (error) => encoderErrors.push(error.message),
    })
    videoEncoder.configure({
      codec: normalized.codec ?? 'avc1.640028',
      width,
      height,
      framerate: 30,
      bitrate: normalized.videoBitrate ?? 5_000_000,
      latencyMode: 'quality',
      avc: { format: 'avc' },
    })

    let audioEncoder: AudioEncoder | null = null
    if (hasAudio) {
      audioEncoder = new AudioEncoder({
        output: (chunk, metadata) => {
          if (!esds && metadata?.decoderConfig?.description) {
            esds = new Uint8Array(metadata.decoderConfig.description as ArrayBuffer)
            muxer.addAudioTrack({ sampleRate: 48000, channels: 1, esds })
          }
          if (!esds) {
            encoderErrors.push('audio chunk arrived before decoder config')
            return
          }
          const data = new Uint8Array(chunk.byteLength)
          chunk.copyTo(data)
          muxer.addAudioSample({ data, duration: 1024, keyframe: true })
        },
        error: (error) => encoderErrors.push(error.message),
      })
      audioEncoder.configure({
        codec: normalized.audioCodec ?? 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 1,
        bitrate: normalized.audioBitrate ?? 128_000,
      })
    }

    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d canvas context unavailable')
    const provider = this.input.provider
    const started = performance.now()

    try {
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        if (this.cancelled) throw new Error('client execution cancelled')
        const hits = plan.pictureAt(BigInt(frameIndex))
        ctx.fillStyle = '#000000'
        ctx.fillRect(0, 0, width, height)
        for (const [laneIndex, hit] of hits.entries()) {
          const rect =
            laneIndex === 0
              ? { x: 0, y: 0, width, height }
              : {
                  // PiP inset: bottom-right quarter (the preview's
                  // default corner), 16 px margin.
                  x: width - Math.floor(width / 4) - 16,
                  y: height - Math.floor(height / 4) - 16,
                  width: Math.floor(width / 4),
                  height: Math.floor(height / 4),
                }
          await provider.drawPicture(ctx, hit.mediaId, Number(hit.sourceFrame), rect)
        }
        const frame = new VideoFrame(canvas, {
          timestamp: frameIndex * FRAME_DURATION_US,
          duration: FRAME_DURATION_US,
        })
        try {
          while (videoEncoder.encodeQueueSize > 8)
            await new Promise((resolve) => setTimeout(resolve, 4))
          videoEncoder.encode(frame, { keyFrame: frameIndex % 30 === 0 })
        } finally {
          frame.close()
        }
        if (frameIndex % 30 === 29)
          await onProgress('timeline-render-progress', {
            framesDone: frameIndex + 1,
            frames: frameCount,
          })
      }
      await videoEncoder.flush()

      if (audioEncoder) {
        // Audio is encoded after video, window by window, in exact
        // sample order; each AAC frame carries 1024 samples.
        let pending: Float32Array[] = []
        let pendingCount = 0
        let audioSampleCursor = 0
        const feed = async (pcm: Float32Array) => {
          pending.push(pcm)
          pendingCount += pcm.byteLength / 4
          while (pendingCount >= 1024) {
            const joined = new Float32Array(pendingCount)
            let offset = 0
            for (const part of pending) {
              joined.set(part, offset)
              offset += part.length
            }
            const frameSamples = joined.subarray(0, 1024)
            const data = new AudioData({
              format: 'f32-planar',
              sampleRate: 48000,
              numberOfFrames: 1024,
              numberOfChannels: 1,
              timestamp: Math.round((audioSampleCursor / 48000) * 1_000_000),
              data: frameSamples.buffer as ArrayBuffer,
            })
            audioSampleCursor += 1024
            try {
              audioEncoder?.encode(data)
            } finally {
              data.close()
            }
            const rest = joined.subarray(1024)
            pending = rest.length ? [Float32Array.from(rest)] : []
            pendingCount = rest.length
          }
        }
        for (const window of audioWindows) {
          const pcm = await provider.readAudio(
            window.mediaId,
            Number(window.source.start),
            Number(window.source.end - window.source.start),
          )
          if (pcm.length !== Number(window.source.end - window.source.start))
            throw new Error('audio provider returned a short window')
          // A gap on the output clock is filled with exact silence —
          // the only gap semantics qualified in this pass.
          const expectedStart = audioSampleCursor + pendingCount
          if (Number(window.output.start) > expectedStart) {
            await feed(new Float32Array(Number(window.output.start) - expectedStart))
          }
          await feed(pcm)
        }
        if (pendingCount > 0) {
          const tail = new Float32Array(1024)
          const joined = new Float32Array(pendingCount)
          let offset = 0
          for (const part of pending) {
            joined.set(part, offset)
            offset += part.length
          }
          tail.set(joined)
          const data = new AudioData({
            format: 'f32-planar',
            sampleRate: 48000,
            numberOfFrames: 1024,
            numberOfChannels: 1,
            timestamp: Math.round((audioSampleCursor / 48000) * 1_000_000),
            data: tail.buffer as ArrayBuffer,
          })
          try {
            audioEncoder.encode(data)
          } finally {
            data.close()
          }
        }
        await audioEncoder.flush()
      }
    } finally {
      try {
        videoEncoder.close()
      } catch {
        // Already closed.
      }
      try {
        audioEncoder?.close()
      } catch {
        // Already closed.
      }
    }
    if (encoderErrors.length) throw new Error(`encoder reported: ${encoderErrors[0]}`)

    const bytes = muxer.finish()
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
    const hex = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
    await this.input.onOutput?.(bytes)
    return {
      outputDigest: `sha256:${hex}`,
      bytes: bytes.byteLength,
      measurements: {
        wallMs: Math.round(performance.now() - started),
        videoSamples: muxer.videoSampleCount,
        hasAudio,
        pictureLanes: pictureLaneIds.size,
      },
    }
  }
}

/** Deterministic generated media for proofs and tests: each media id
 * gets a stable hue and a moving marker; audio is a sine tone whose
 * frequency is derived from the media id. */
export class SyntheticTimelineProvider implements TimelineMediaProvider {
  private readonly hues = new Map<string, number>()

  private hueFor(mediaId: string): number {
    const existing = this.hues.get(mediaId)
    if (existing !== undefined) return existing
    let hash = 0
    for (const char of mediaId) hash = (hash * 31 + char.charCodeAt(0)) % 360
    this.hues.set(mediaId, hash)
    return hash
  }

  async drawPicture(
    ctx: OffscreenCanvasRenderingContext2D,
    mediaId: string,
    sourceFrame: number,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<void> {
    const hue = this.hueFor(mediaId)
    ctx.fillStyle = `hsl(${hue} 60% 32%)`
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    ctx.fillStyle = `hsl(${hue} 90% 65%)`
    const sweep = Math.floor((sourceFrame % 90) * (rect.width / 90))
    ctx.fillRect(rect.x + sweep, rect.y, Math.max(2, Math.floor(rect.width / 60)), rect.height)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(rect.x, rect.y + rect.height - 6, rect.width, 6)
  }

  async readAudio(
    mediaId: string,
    sourceStartSample: number,
    sampleCount: number,
  ): Promise<Float32Array> {
    const frequency = 220 + (this.hueFor(mediaId) % 220)
    const pcm = new Float32Array(sampleCount)
    for (let i = 0; i < sampleCount; i++)
      pcm[i] = 0.25 * Math.sin((2 * Math.PI * frequency * (sourceStartSample + i)) / 48000)
    return pcm
  }
}

/** Real media files via HTMLVideoElement. Seeks are bounded to the
 * plan's clip windows and monotonic per element (the executor walks
 * frames in order), so a source is never scrubbed randomly. Audio is
 * refused: extracting samples needs a demuxer this lane may not
 * adopt on its own. */
export class VideoElementFrameProvider implements TimelineMediaProvider {
  constructor(private readonly elements: ReadonlyMap<string, HTMLVideoElement>) {}

  async drawPicture(
    ctx: OffscreenCanvasRenderingContext2D,
    mediaId: string,
    sourceFrame: number,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<void> {
    const element = this.elements.get(mediaId)
    if (!element) throw new Error(`no media element for ${mediaId}`)
    const targetSeconds = sourceFrame / 30
    if (Math.abs(element.currentTime - targetSeconds) > 1 / 30) {
      await new Promise<void>((resolve, reject) => {
        const onSeeked = () => {
          element.removeEventListener('seeked', onSeeked)
          resolve()
        }
        element.addEventListener('seeked', onSeeked)
        element.currentTime = targetSeconds
        setTimeout(() => reject(new Error(`seek timed out for ${mediaId}`)), 5000)
      })
    }
    ctx.drawImage(element, rect.x, rect.y, rect.width, rect.height)
  }

  async readAudio(): Promise<Float32Array> {
    throw new Error(
      'audio extraction from media files needs a demuxer (not adopted in CARP-06); export refuses rather than dropping the sound lane',
    )
  }
}
