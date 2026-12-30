/**
 * CARP-05B — WebCodecs client executor (Worker side + page side).
 *
 * The Worker entry is the CARP-05A harness worker
 * (`tests/carp/prototypes/browser-execution/worker.js`) lifted into
 * production shape with the same resource discipline: every
 * VideoFrame created is closed, the encode queue's high-water mark is
 * sampled before each encode, a run can be cancelled mid-flight
 * (encoder closed, partial counts reported), and the output digest is
 * computed over the exact chunk bytes produced.
 *
 * The page-side `WorkerClientExecutor` satisfies the seam's
 * `ClientExecutor` interface. It is only ever invoked when the
 * CARP-01 contract has already selected `client` — authorization and
 * verified compatibility are the contract's facts, never this file's.
 *
 * UNVERIFIED in a real browser on the build machine (no launchable
 * Chromium — the standing CARP-05A blocker). The seam behaviour
 * around this executor is unit-tested with a fake executor; this
 * file's browser behaviour carries the 05A harness's design, not a
 * fresh browser proof.
 */

import type { Decision, WorkSpec } from '../../core/compute-policy'
import type { ClientExecutionResult, ClientExecutor } from './browser-execution'

// ---------------------------------------------------------------------------
// Worker entry (runs inside the Worker; `workerSelf` is its global scope)
// ---------------------------------------------------------------------------

type WorkerScope = {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
}

type EncodeConfig = {
  codec: string
  width: number
  height: number
  framerate: number
  bitrate: number
  avc?: { format: 'avc' }
}

type RunMessage = { type: 'run'; config: EncodeConfig; frames: number }
type CancelMessage = { type: 'cancel' }

const workerState = { cancelled: false }

function makeSyntheticFrame(index: number, width: number, height: number): VideoFrame {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  ctx.fillStyle = '#101418'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#e8b13a'
  const x = Math.floor((index % 60) * (width / 60))
  ctx.fillRect(x, 0, Math.ceil(width / 60), height)
  ctx.fillStyle = index % 2 ? '#3aa655' : '#3868c9'
  ctx.fillRect(0, height - 40, width, 40)
  return new VideoFrame(canvas, { timestamp: index * 33333, duration: 33333 })
}

async function digestChunks(chunks: ArrayBuffer[]): Promise<string> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const joined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(new Uint8Array(chunk), offset)
    offset += chunk.byteLength
  }
  const digest = await crypto.subtle.digest('SHA-256', joined)
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `sha256:${hex}`
}

async function runEncode(
  scope: WorkerScope,
  config: EncodeConfig,
  frameCount: number,
): Promise<void> {
  const started = performance.now()
  const chunkBuffers: ArrayBuffer[] = []
  let errors = 0
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const buffer = new ArrayBuffer(chunk.byteLength)
      chunk.copyTo(buffer)
      chunkBuffers.push(buffer)
    },
    error: () => {
      errors += 1
    },
  })
  encoder.configure(config)
  let highWater = 0
  let framesClosed = 0
  for (let i = 0; i < frameCount; i++) {
    if (workerState.cancelled) break
    highWater = Math.max(highWater, encoder.encodeQueueSize)
    const frame = makeSyntheticFrame(i, config.width, config.height)
    try {
      encoder.encode(frame, { keyFrame: i % 30 === 0 })
    } finally {
      frame.close()
      framesClosed += 1
    }
    if (i % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const wasCancelled = workerState.cancelled
  if (!wasCancelled) await encoder.flush()
  try {
    encoder.close()
  } catch {
    // Already closed; nothing to clean up.
  }
  scope.postMessage({
    type: 'encoded',
    wallMs: Math.round(performance.now() - started),
    chunkCount: chunkBuffers.length,
    totalBytes: chunkBuffers.reduce((sum, chunk) => sum + chunk.byteLength, 0),
    queueHighWater: highWater,
    framesClosed,
    errors,
    wasCancelled,
    outputDigest: await digestChunks(chunkBuffers),
  })
}

/** Wire the Worker entry point. Called once from the worker bundle. */
export function installExecutionWorker(scope: WorkerScope): void {
  scope.onmessage = (event) => {
    const message = event.data as RunMessage | CancelMessage
    if (message.type === 'cancel') {
      workerState.cancelled = true
      return
    }
    if (message.type !== 'run') return
    workerState.cancelled = false
    runEncode(scope, message.config, message.frames).catch((error: unknown) => {
      scope.postMessage({
        type: 'encode-failed',
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
}

// ---------------------------------------------------------------------------
// Page side
// ---------------------------------------------------------------------------

type WorkerLike = {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
}

type EncodedMessage = {
  type: 'encoded'
  wallMs: number
  chunkCount: number
  totalBytes: number
  queueHighWater: number
  framesClosed: number
  errors: number
  wasCancelled: boolean
  outputDigest: string
}

export class WorkerClientExecutor implements ClientExecutor {
  constructor(private readonly createWorker: () => WorkerLike) {}

  async execute(
    spec: WorkSpec,
    _decision: Decision,
    onProgress: (note: string, data?: Record<string, unknown>) => Promise<void>,
  ): Promise<ClientExecutionResult> {
    const normalized = spec.recipe.normalized as {
      codec?: string
      bitrate?: number
    }
    const config: EncodeConfig = {
      codec: typeof normalized.codec === 'string' ? normalized.codec : 'avc1.640028',
      width: spec.source.width ?? 1280,
      height: spec.source.height ?? 720,
      framerate: 30,
      bitrate: typeof normalized.bitrate === 'number' ? normalized.bitrate : 2_500_000,
      avc: { format: 'avc' },
    }
    const frames = spec.source.frames ?? 90
    await onProgress('client-execution-started', { frames })
    const worker = this.createWorker()
    try {
      const message = await new Promise<EncodedMessage>((resolve, reject) => {
        worker.onmessage = (event) => {
          const data = event.data as { type: string; error?: string }
          if (data.type === 'encoded') resolve(event.data as EncodedMessage)
          else reject(new Error(data.error ?? `worker message: ${data.type}`))
        }
        worker.onerror = (event) => reject(new Error(event.message ?? 'worker error'))
        worker.postMessage({ type: 'run', config, frames })
      })
      if (message.wasCancelled) throw new Error('client execution cancelled')
      if (message.errors > 0) throw new Error(`encoder reported ${message.errors} error(s)`)
      return {
        outputDigest: message.outputDigest,
        bytes: message.totalBytes,
        measurements: {
          wallMs: message.wallMs,
          chunkCount: message.chunkCount,
          queueHighWater: message.queueHighWater,
          framesClosed: message.framesClosed,
        },
      }
    } finally {
      worker.terminate()
    }
  }
}
