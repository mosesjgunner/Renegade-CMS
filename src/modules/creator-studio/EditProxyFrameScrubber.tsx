'use client'

import { useEffect, useRef, useState } from 'react'
import { readEditProxyIndex } from './video-project/edit-proxy-index'
import {
  pipFrameTimestamp,
  pipMaxInputBytes,
  type PipPacket,
} from './video-project/picture-in-picture-index'
import { readPipDecodeWindows } from './video-project/picture-in-picture-window'

const loadError = 'Exact frames are unavailable. Close frame view to use normal clip playback.'

async function boundedRead(url: string, maximum: number, type: string, signal: AbortSignal) {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal,
  })
  const length = response.headers.get('content-length')
  if (
    response.status !== 200 ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0] !== type ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maximum))
  ) {
    await response.body?.cancel()
    throw Error(loadError)
  }
  const bytes = new Uint8Array(maximum)
  const reader = response.body.getReader()
  let used = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (used + value.length > maximum) throw Error(loadError)
      bytes.set(value, used)
      used += value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  return bytes.subarray(0, used)
}

type ExactInput = {
  bytes: Uint8Array<ArrayBuffer>
  config: VideoDecoderConfig
  windows: NonNullable<ReturnType<typeof readPipDecodeWindows>>
}

async function loadFrames(
  selection: string,
  revision: number,
  sourceStart: number,
  frames: number,
  signal: AbortSignal,
): Promise<ExactInput> {
  if (typeof VideoDecoder === 'undefined' || !crypto.subtle) throw Error(loadError)
  const raw = JSON.parse(
    new TextDecoder().decode(
      await boundedRead(selection + '&editCopy=index', 32768, 'application/json', signal),
    ),
  )
  if (
    !raw ||
    raw.revision !== revision ||
    raw.sourceStartFrame !== sourceStart ||
    raw.frames !== frames ||
    !Number.isSafeInteger(raw.bytes) ||
    raw.bytes < 1 ||
    raw.bytes > pipMaxInputBytes ||
    typeof raw.checksum !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(raw.checksum)
  )
    throw Error(loadError)
  const bytes = await boundedRead(selection + '&editCopy=video', raw.bytes, 'video/mp4', signal)
  if (bytes.length !== raw.bytes) throw Error(loadError)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const actual = 'sha256:' + Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('')
  if (actual !== raw.checksum) throw Error(loadError)
  const index = readEditProxyIndex(raw.index, bytes, frames)
  if (!index) throw Error(loadError)
  const config: VideoDecoderConfig = {
    codec: index.codec,
    description: Uint8Array.from(index.description),
    optimizeForLatency: true,
  }
  if (!(await VideoDecoder.isConfigSupported(config)).supported) throw Error(loadError)
  const windows = readPipDecodeWindows(index.packets, bytes)
  if (!windows) throw Error(loadError)
  signal.throwIfAborted()
  return { bytes, config, windows }
}

async function drawFrame(
  input: ExactInput,
  target: number,
  ctx: CanvasRenderingContext2D,
  signal: AbortSignal,
) {
  const packets = input.windows.find(({ first, end }) => first <= target && target < end)?.packets
  if (!packets) throw Error(loadError)
  const remaining = new Map(
    packets.map((packet: PipPacket) => [pipFrameTimestamp(packet.frame), packet.frame]),
  )
  let selected: VideoFrame | undefined
  let failed = false
  const decoder = new VideoDecoder({
    error: () => {
      failed = true
    },
    output: (frame) => {
      const number = remaining.get(frame.timestamp)
      if (number === undefined || frame.displayWidth !== 640 || frame.displayHeight !== 360)
        failed = true
      remaining.delete(frame.timestamp)
      if (!signal.aborted && !failed && number === target) selected = frame
      else frame.close()
    },
  })
  const close = () => {
    if (decoder.state !== 'closed') decoder.close()
    selected?.close()
    selected = undefined
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    decoder.configure(input.config)
    for (const packet of packets) {
      signal.throwIfAborted()
      decoder.decode(
        new EncodedVideoChunk({
          timestamp: pipFrameTimestamp(packet.frame),
          type: packet.key ? 'key' : 'delta',
          data: input.bytes.subarray(packet.offset, packet.offset + packet.length),
        }),
      )
    }
    await decoder.flush()
    signal.throwIfAborted()
    if (failed || remaining.size || !selected) throw Error(loadError)
    ctx.drawImage(selected, 0, 0)
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}

export function EditProxyFrameScrubber({
  selection,
  revision,
  sourceStart,
  frames,
}: {
  selection: string
  revision: number
  sourceStart: number
  frames: number
}) {
  const [input, setInput] = useState<ExactInput>()
  const [target, setTarget] = useState(0)
  const [shown, setShown] = useState<number>()
  const [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const request = new AbortController()
    void loadFrames(selection, revision, sourceStart, frames, request.signal)
      .then((ready) => {
        if (!request.signal.aborted) setInput(ready)
      })
      .catch(() => {
        if (!request.signal.aborted) setError(loadError)
      })
    return () => request.abort()
  }, [selection, revision, sourceStart, frames])

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!input || !ctx) return
    const request = new AbortController()
    void drawFrame(input, target, ctx, request.signal)
      .then(() => {
        if (!request.signal.aborted) setShown(target)
      })
      .catch(() => {
        if (!request.signal.aborted) setError(loadError)
      })
    return () => request.abort()
  }, [input, target])

  return (
    <section aria-label="Exact clip frames" className="space-y-2">
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <>
          <canvas
            aria-label="Exact editing-copy picture"
            ref={canvas}
            width={640}
            height={360}
            className="aspect-video w-full max-w-xl rounded bg-black object-contain"
          />
          <label className="flex max-w-xl flex-col gap-1">
            Editing-copy frame
            <input
              type="range"
              min={0}
              max={frames - 1}
              step={1}
              disabled={!input}
              value={target}
              onChange={(event) => setTarget(Number(event.target.value))}
            />
          </label>
          <p role="status">
            {shown === undefined
              ? 'Loading exact frames…'
              : `Showing source frame ${sourceStart + shown}`}
          </p>
        </>
      )}
    </section>
  )
}
