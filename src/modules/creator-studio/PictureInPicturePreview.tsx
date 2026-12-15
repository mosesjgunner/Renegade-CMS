'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { captureRequest } from './capture-sync'
import {
  pipFitsDecodedBudget,
  pipFrameTimestamp,
  pipMaxInputBytes,
  type PipIndexedSource,
  type PipPacket,
  type PipPreviewIndex,
} from './video-project/picture-in-picture-index'
import {
  readPipDecodeWindows,
  type PipDecodeWindow,
} from './video-project/picture-in-picture-window'
import type { PictureInPictureLayout } from './video-project/picture-in-picture-layout'

import { compilePipFrameClock } from './video-project/pip-frame-clock'

type Clock = ReturnType<typeof compilePipFrameClock>
type Layer = PictureInPictureLayout['base']
type Frames = Map<number, VideoFrame>
type Loaded = { base: Frames; inset: Frames }
type SourceWindow = {
  source: PipIndexedSource
  bytes: Uint8Array
  windows: readonly PipDecodeWindow[]
  current?: PipDecodeWindow
  frames: Frames
}
type WindowPair = { base: SourceWindow; inset: SourceWindow; closed: boolean }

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
  packets: readonly PipPacket[] = source.packets,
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
  const byTimestamp = new Map(packets.map(({ frame }) => [pipFrameTimestamp(frame), frame]))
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
    for (const packet of packets) {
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
    if (failed || frames.size !== packets.length) throw Error('Incomplete private video decode.')
    return frames
  } catch (error) {
    closeFrames(frames)
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

async function sourceWindow(source: PipIndexedSource, signal: AbortSignal): Promise<SourceWindow> {
  const bytes = await fetchPinnedVideo(source, signal)
  const windows = readPipDecodeWindows(source.packets, bytes)
  if (!windows) throw Error('Private video has no supported closed decode windows.')
  return { source, bytes, windows, frames: new Map() }
}

async function framesFromWindow(layer: SourceWindow, at: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const target = layer.windows.find(({ first, end }) => at >= first && at < end)
  if (!target) throw Error('Missing window for private video.')
  if (target === layer.current) return layer.frames
  closeFrames(layer.frames)
  layer.current = undefined
  const frames = await decodeVideo(layer.source, layer.bytes, signal, target.packets)
  if (signal.aborted) {
    closeFrames(frames)
    signal.throwIfAborted()
  }
  layer.frames = frames
  layer.current = target
  return frames
}

async function prepareWindowFrame(
  pair: WindowPair,
  clock: Clock,
  at: number,
  signal: AbortSignal,
): Promise<Loaded> {
  if (pair.closed) throw Error('Video sources are closed.')
  const selected = clock.at(at)
  const base = await framesFromWindow(pair.base, selected.base, signal)
  const inset =
    selected.inset === undefined
      ? pair.inset.frames
      : await framesFromWindow(pair.inset, selected.inset, signal)
  signal.throwIfAborted()
  return { base, inset }
}

function drawLayers(
  target: HTMLCanvasElement | null,
  source: Loaded | null,
  layout: PictureInPictureLayout,
  clock: Clock,
  at: number,
) {
  const ctx = target?.getContext('2d')
  if (!target || !ctx || !source) return false
  const { inset } = layout
  const selected = clock.at(at)
  const background = source.base.get(selected.base)
  const needInset = selected.inset !== undefined
  const foreground = selected.inset === undefined ? undefined : source.inset.get(selected.inset)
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
  const clock = useMemo(() => compilePipFrameClock(layout), [layout])
  const canvas = useRef<HTMLCanvasElement>(null)
  const loaded = useRef<Loaded | null>(null)
  const windows = useRef<WindowPair | null>(null)
  const queued = useRef<Promise<unknown>>(Promise.resolve())
  const requestFrame = useRef<AbortController | null>(null)
  const playGeneration = useRef(0)
  const raf = useRef(0)
  const position = useRef(0)
  const [ready, setReady] = useState(false)
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const [seeking, setSeeking] = useState(false)
  const invalidatePlayback = useCallback(() => {
    requestFrame.current?.abort()
    playGeneration.current++
    cancelAnimationFrame(raf.current)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)])
    let base: Frames | undefined
    let inset: Frames | undefined
    let pair: WindowPair | undefined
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
            const dimensions = [active.base, active.inset].map((x) => ({
              width: x.sourceWidth,
              height: x.sourceHeight,
              frames: x.sourceFrames,
            }))
            const wholeSource = pipFitsDecodedBudget(dimensions)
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
            if (wholeSource) {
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
              if (!drawLayers(canvas.current, verified, active, clock, 0))
                throw Error('Unable to paint both sources.')
              loaded.current = verified
            } else {
              const first = await sourceWindow(checked.base, deadline)
              const second = await sourceWindow(checked.inset, deadline)
              if (
                !pipFitsDecodedBudget(
                  [first, second].map(({ source, windows }) => ({
                    width: source.width,
                    height: source.height,
                    frames: Math.max(...windows.map(({ packets }) => packets.length)),
                  })),
                )
              )
                throw Error('Preview exceeds the decoded-frame budget.')
              pair = { base: first, inset: second, closed: false }
              // Even when frame zero is base-only, prove both sources can decode
              // before showing it. No missing or ineligible inset is presented as a base-only movie.
              await framesFromWindow(pair.inset, clock.inset.from, deadline)
              const verified = await prepareWindowFrame(pair, clock, 0, deadline)
              deadline.throwIfAborted()
              if (!drawLayers(canvas.current, verified, active, clock, 0))
                throw Error('Unable to paint the verified sources.')
              windows.current = pair
            }
            setReady(true)
          } catch {
            closeFrames(base)
            closeFrames(inset)
            closeFrames(pair?.base.frames)
            closeFrames(pair?.inset.frames)
            if (!controller.signal.aborted) setError(playbackFailure)
          }
        })(),
      0,
    )
    return () => {
      clearTimeout(task)
      controller.abort()
      invalidatePlayback()
      if (pair) {
        pair.closed = true
        closeFrames(pair.base.frames)
        closeFrames(pair.inset.frames)
      }
      windows.current = null
      closeFrames(base)
      closeFrames(inset)
      loaded.current = null
    }
  }, [clock, invalidatePlayback, layout, projectURL, revision])

  useEffect(() => {
    const pauseWhenHidden = () => {
      if (document.hidden) {
        invalidatePlayback()
        setFrame(position.current)
        setSeeking(false)
        setPlaying(false)
      }
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    return () => document.removeEventListener('visibilitychange', pauseWhenHidden)
  }, [invalidatePlayback])

  function paint(at: number) {
    if (!drawLayers(canvas.current, loaded.current, layout, clock, at)) return false
    position.current = at
    return true
  }

  function stop() {
    invalidatePlayback()
    setSeeking(false)
    setPlaying(false)
  }

  function failPreview() {
    stop()
    const target = canvas.current
    target?.getContext('2d')?.clearRect(0, 0, layout.width, layout.height)
    if (target) {
      delete target.dataset.layers
      delete target.dataset.frame
    }
    const pair = windows.current
    if (pair) {
      pair.closed = true
      closeFrames(pair.base.frames)
      closeFrames(pair.inset.frames)
      windows.current = null
    }
    setError(playbackFailure)
  }

  function paintWindow(at: number) {
    const pair = windows.current
    if (!pair) return Promise.resolve(false)
    requestFrame.current?.abort()
    const flight = new AbortController()
    requestFrame.current = flight
    // Drain a canceled decoder before allocating another. At most one window
    // decode is in flight, and only the latest seek can commit both layers.
    const next = queued.current.then(async () => {
      if (flight.signal.aborted) return false
      try {
        const signal = AbortSignal.any([flight.signal, AbortSignal.timeout(5_000)])
        const verified = await prepareWindowFrame(pair, clock, at, signal)
        signal.throwIfAborted()
        if (!drawLayers(canvas.current, verified, layout, clock, at))
          throw Error('Could not paint both private sources.')
        position.current = at
        setFrame(at)
        return true
      } catch {
        if (!flight.signal.aborted) failPreview()
        return false
      }
    })
    queued.current = next
    return next
  }

  function seek(at: number) {
    stop()
    if (windows.current) {
      // Let consecutive keyboard steps target the requested position while decode catches up.
      setFrame(at)
      setSeeking(true)
      const pending = paintWindow(at)
      const ticket = requestFrame.current
      void pending.then(() => {
        if (ticket === requestFrame.current && !ticket?.signal.aborted) setSeeking(false)
      })
    } else if (!paint(at)) setError(playbackFailure)
    else setFrame(at)
  }

  async function playWindows() {
    const generation = ++playGeneration.current
    setSeeking(false)
    const start = position.current === layout.frames - 1 ? 0 : position.current
    setPlaying(true)
    if (!(await paintWindow(start)) || generation !== playGeneration.current) return
    const clock = performance.now()
    const tick = async (now: number) => {
      if (generation !== playGeneration.current) return
      const at = Math.min(
        layout.frames - 1,
        start + Math.floor((Math.max(0, now - clock) * 30) / 1000),
      )
      if (at !== position.current && !(await paintWindow(at))) return
      if (generation !== playGeneration.current) return
      if (at === layout.frames - 1) stop()
      else raf.current = requestAnimationFrame((time) => void tick(time))
    }
    raf.current = requestAnimationFrame((time) => void tick(time))
  }

  function play() {
    if (!ready || error) return
    if (playing) {
      stop()
      return
    }
    if (windows.current) {
      void playWindows()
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
        aria-busy={seeking}
        aria-label="Two-layer timeline picture"
      />
      {!ready && !error && <p role="status">Checking both private videos…</p>}
      {seeking && !error && <p role="status">Seeking both video layers…</p>}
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
