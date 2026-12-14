'use client'

import { useEffect, useRef, useState } from 'react'
import { captureRequest } from './capture-sync'
import {
  pipFitsDecodedBudget,
  pipFrameTimestamp,
  pipMaxInputBytes,
  type PipIndexedSource,
  type PipPreviewIndex,
} from './video-project/picture-in-picture-index'
import type { PictureInPictureLayout } from './video-project/picture-in-picture-layout'

type Layer = PictureInPictureLayout['base']
type Frames = Map<number, VideoFrame>
type Loaded = { base: Frames; inset: Frames }

function checkIndex(source: PipIndexedSource, layer: Layer) {
  if (
    !source ||
    source.assetId !== layer.assetId ||
    source.checksum !== layer.checksum ||
    source.width !== layer.sourceWidth ||
    source.height !== layer.sourceHeight ||
    !Number.isSafeInteger(source.bytes) ||
    source.bytes < 1 ||
    source.bytes > pipMaxInputBytes ||
    !/^avc1\.[a-f0-9]{6}$/.test(source.codec) ||
    !Array.isArray(source.description) ||
    source.description.length < 9 ||
    source.description.length > 4096 ||
    source.description.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
    !Array.isArray(source.packets) ||
    source.packets.length !== layer.sourceFrames
  )
    throw Error('Invalid private video index.')
  const seen = new Set<number>()
  for (const packet of source.packets) {
    if (
      !packet ||
      ![packet.frame, packet.offset, packet.length].every(Number.isSafeInteger) ||
      packet.frame < 0 ||
      packet.frame >= layer.sourceFrames ||
      seen.has(packet.frame) ||
      packet.offset < 0 ||
      packet.length < 5 ||
      packet.offset + packet.length > source.bytes ||
      typeof packet.key !== 'boolean'
    )
      throw Error('Invalid private packet table.')
    seen.add(packet.frame)
  }
  if (!source.packets[0]?.key || source.packets[0].frame !== 0)
    throw Error('Missing first keyframe.')
}

async function fetchPinnedVideo(source: PipIndexedSource, signal: AbortSignal) {
  const result = await fetch(
    '/api/creator-studio/media-edits?asset=' + encodeURIComponent(source.assetId),
    {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal,
    },
  )
  const contentLength = result.headers.get('content-length')
  if (
    result.status !== 200 ||
    result.headers.get('content-type') !== 'video/mp4' ||
    !result.body ||
    (contentLength !== null && Number(contentLength) !== source.bytes)
  ) {
    await result.body?.cancel()
    throw Error('Private video unavailable.')
  }
  const bytes = new Uint8Array(source.bytes)
  const reader = result.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > bytes.length) throw Error('Private video size mismatch.')
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
  }
  if (offset !== bytes.length) throw Error('Private video size mismatch.')
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  if ('sha256:' + hash !== source.checksum) throw Error('Private video checksum mismatch.')
  return bytes
}

function closeFrames(frames?: Frames) {
  for (const frame of frames?.values() ?? []) frame.close()
  frames?.clear()
}

async function decodeVideo(
  source: PipIndexedSource,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<Frames> {
  const config: VideoDecoderConfig = {
    codec: source.codec,
    description: Uint8Array.from(source.description),
    optimizeForLatency: true,
  }
  if (!(await VideoDecoder.isConfigSupported(config)).supported)
    throw Error('Unsupported video decoder.')
  signal.throwIfAborted()
  const frames: Frames = new Map()
  const byTimestamp = new Map(source.packets.map(({ frame }) => [pipFrameTimestamp(frame), frame]))
  let failed = false
  const decoder = new VideoDecoder({
    error: () => {
      failed = true
    },
    output: (image) => {
      const frame = byTimestamp.get(image.timestamp)
      if (
        signal.aborted ||
        frame === undefined ||
        frames.has(frame) ||
        image.displayWidth !== source.width ||
        image.displayHeight !== source.height
      ) {
        image.close()
        failed = true
        return
      }
      frames.set(frame, image)
    },
  })
  const stop = () => {
    if (decoder.state !== 'closed') decoder.close()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    decoder.configure(config)
    for (const packet of source.packets) {
      signal.throwIfAborted()
      decoder.decode(
        new EncodedVideoChunk({
          timestamp: pipFrameTimestamp(packet.frame),
          type: packet.key ? 'key' : 'delta',
          data: bytes.subarray(packet.offset, packet.offset + packet.length),
        }),
      )
    }
    await decoder.flush()
    signal.throwIfAborted()
    if (failed || frames.size !== source.packets.length)
      throw Error('Incomplete private video decode.')
    return frames
  } catch (error) {
    closeFrames(frames)
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

function drawLayers(
  target: HTMLCanvasElement | null,
  source: Loaded | null,
  layout: PictureInPictureLayout,
  at: number,
) {
  const ctx = target?.getContext('2d')
  if (!target || !ctx || !source) return false
  const { base, inset } = layout
  const background = source.base.get(base.from + at)
  const relative = at - inset.start
  const needInset = relative >= 0 && relative < inset.duration
  const foreground = needInset ? source.inset.get(inset.from + relative) : undefined
  ctx.clearRect(0, 0, layout.width, layout.height)
  delete target.dataset.layers
  delete target.dataset.frame
  if (!background || (needInset && !foreground)) return false
  ctx.drawImage(background, 0, 0, layout.width, layout.height)
  if (foreground) {
    const { x, y, width, height } = inset.rect
    ctx.drawImage(foreground, x, y, width, height)
  }
  target.dataset.layers = foreground ? 'base inset' : 'base'
  target.dataset.frame = String(at)
  return true
}

const playbackFailure =
  'The saved picture-in-picture preview could not verify both videos. Try downloading the export.'

export function PictureInPicturePreview({
  layout,
  projectURL,
  revision,
  onClose,
}: {
  layout: PictureInPictureLayout
  projectURL: string
  revision: number
  onClose: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const loaded = useRef<Loaded | null>(null)
  const raf = useRef(0)
  const position = useRef(0)
  const [ready, setReady] = useState(false)
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)])
    let base: Frames | undefined
    let inset: Frames | undefined
    const task = setTimeout(
      () =>
        void (async () => {
          const active = layout
          if (
            !window.isSecureContext ||
            typeof VideoDecoder !== 'function' ||
            typeof EncodedVideoChunk !== 'function'
          ) {
            setError(
              'This browser does not support private picture-in-picture preview. Download the export instead.',
            )
            return
          }
          try {
            if (
              !pipFitsDecodedBudget(
                [active.base, active.inset].map((x) => ({
                  width: x.sourceWidth,
                  height: x.sourceHeight,
                  frames: x.sourceFrames,
                })),
              )
            )
              throw Error('Preview exceeds the decoded-frame budget.')
            deadline.throwIfAborted()
            const checked = await captureRequest<PipPreviewIndex>(
              projectURL,
              'POST',
              { action: 'picture-in-picture.preflight', revision },
              undefined,
              deadline,
            )
            deadline.throwIfAborted()
            if (checked.revision !== revision) throw Error('Saved revision changed.')
            checkIndex(checked.base, active.base)
            checkIndex(checked.inset, active.inset)
            // Validate both source descriptors before decoding either, then contain
            // raw input memory by fetching and decoding one source at a time.
            base = await decodeVideo(
              checked.base,
              await fetchPinnedVideo(checked.base, deadline),
              deadline,
            )
            inset = await decodeVideo(
              checked.inset,
              await fetchPinnedVideo(checked.inset, deadline),
              deadline,
            )
            deadline.throwIfAborted()
            const verified = { base, inset }
            if (!drawLayers(canvas.current, verified, active, 0))
              throw Error('Unable to paint both sources.')
            loaded.current = verified
            setReady(true)
          } catch {
            closeFrames(base)
            closeFrames(inset)
            if (!controller.signal.aborted) setError(playbackFailure)
          }
        })(),
      0,
    )
    return () => {
      clearTimeout(task)
      controller.abort()
      cancelAnimationFrame(raf.current)
      closeFrames(base)
      closeFrames(inset)
      loaded.current = null
    }
  }, [layout, projectURL, revision])

  useEffect(() => {
    const pauseWhenHidden = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf.current)
        setPlaying(false)
      }
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    return () => document.removeEventListener('visibilitychange', pauseWhenHidden)
  }, [])

  function paint(at: number) {
    if (!drawLayers(canvas.current, loaded.current, layout, at)) return false
    position.current = at
    return true
  }

  function stop() {
    cancelAnimationFrame(raf.current)
    setPlaying(false)
  }

  function seek(at: number) {
    stop()
    if (!paint(at)) setError(playbackFailure)
    else setFrame(at)
  }

  function play() {
    if (!ready || error) return
    if (playing) {
      stop()
      return
    }
    const start = position.current === layout.frames - 1 ? 0 : position.current
    if (!paint(start)) {
      setError(playbackFailure)
      return
    }
    setFrame(start)
    const clock = performance.now()
    setPlaying(true)
    const tick = (now: number) => {
      const next = Math.min(
        layout.frames - 1,
        start + Math.floor((Math.max(0, now - clock) * 30) / 1000),
      )
      if (next !== position.current) {
        if (!paint(next)) {
          stop()
          setError(playbackFailure)
          return
        }
        setFrame(next)
      }
      if (next === layout.frames - 1) stop()
      else raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
  }

  return (
    <section aria-label="Picture-in-picture preview" className="space-y-2">
      <h2 className="font-semibold">Picture-in-picture preview</h2>
      <canvas
        className="block w-full bg-black"
        ref={canvas}
        width={layout.width}
        height={layout.height}
        role="img"
        aria-label="Two-layer timeline picture"
      />
      {!ready && !error && <p role="status">Checking both private videos…</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!ready || Boolean(error)}
          onClick={play}
          className="min-h-10 rounded border px-3"
        >
          {playing ? 'Pause two-layer preview' : 'Play two-layer preview'}
        </button>
        <label className="flex items-center gap-2">
          Two-layer timeline frame
          <input
            type="range"
            aria-valuetext={'Frame ' + frame}
            min={0}
            max={layout.frames - 1}
            step={1}
            value={frame}
            disabled={!ready || Boolean(error)}
            onChange={(event) => seek(Number(event.currentTarget.value))}
          />
        </label>
        <button
          type="button"
          className="min-h-10 rounded border px-3"
          onClick={() => {
            stop()
            onClose()
          }}
        >
          Close two-layer preview
        </button>
      </div>
    </section>
  )
}
