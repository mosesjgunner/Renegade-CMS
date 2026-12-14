'use client'

import Image from 'next/image'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { StillCaptionCue } from './video-project/still-captions'
import {
  soundtrackMaxBytes,
  soundtrackPcm,
  soundtrackRate,
  soundtrackSamplesPerFrame,
} from './video-project/soundtrack-wav'

export type PreviewCut = {
  kind: 'image' | 'video'
  assetId: string
  title: string
  start: number
  from: number
  to: number
}

type PreviewSoundtrack = {
  assetId: string
  checksum: string
  sourceFrames: number
  start: number
  from: number
  to: number
}

async function readPrivateSoundtrack(assetId: string, checksum: string, signal: AbortSignal) {
  const response = await fetch(
    '/api/creator-studio/media-edits?asset=' + encodeURIComponent(assetId),
    {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal,
    },
  )
  // A chunked response can legitimately omit Content-Length. The stream
  // is capped and the saved digest still checks the exact decoded bytes.
  const contentLength = response.headers.get('content-length')
  const size = contentLength === null ? soundtrackMaxBytes : Number(contentLength)
  if (
    response.status !== 200 ||
    response.headers.get('content-type') !== 'audio/wav' ||
    !Number.isSafeInteger(size) ||
    size <= 44 ||
    size > soundtrackMaxBytes ||
    !response.body
  ) {
    await response.body?.cancel()
    return
  }
  const bytes = new Uint8Array(size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > size) return
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
  }
  if (contentLength !== null && offset !== size) return
  const received = bytes.subarray(0, offset)
  const digest = await crypto.subtle.digest('SHA-256', received)
  const actual = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return checksum === 'sha256:' + actual ? soundtrackPcm(received) : undefined
}

export function TimelineSequencePreview({
  cuts,
  captions,
  soundtrack,
  frames,
  secondsPerFrame,
  width,
  height,
  onClose,
}: {
  cuts: PreviewCut[]
  captions?: readonly StillCaptionCue[]
  soundtrack?: PreviewSoundtrack
  frames: number
  secondsPerFrame: number
  width: number
  height: number
  onClose: () => void
}) {
  const videos = useRef<Array<HTMLVideoElement | null>>([])
  const images = useRef<Array<HTMLImageElement | null>>([])
  const picture = useRef<HTMLCanvasElement>(null)
  const frameCallback = useRef<{ video: HTMLVideoElement; id: number } | null>(null)
  const generation = useRef(0)
  const animation = useRef(0)
  const position = useRef(0)
  const finished = useRef(false)
  const audioContext = useRef<AudioContext | null>(null)
  const audioNode = useRef<AudioBufferSourceNode | null>(null)
  const audioBuffer = useRef<AudioBuffer | null>(null)
  const [wav, setWav] = useState<Uint8Array>()
  const audioAsset = soundtrack?.assetId
  const audioFrames = soundtrack?.sourceFrames
  const audioChecksum = soundtrack?.checksum
  const [ready, setReady] = useState<number[]>([])
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const available = ready.length === cuts.length && (!soundtrack || Boolean(wav))
  const atFrame = (at: number) =>
    cuts.findIndex((cut) => cut.start <= at && at < cut.start + cut.to - cut.from)

  const stop = useCallback(() => {
    generation.current++
    cancelAnimationFrame(animation.current)
    frameCallback.current?.video.cancelVideoFrameCallback(frameCallback.current.id)
    frameCallback.current = null
    if (audioNode.current) {
      audioNode.current.stop()
      audioNode.current.disconnect()
      audioNode.current = null
    }
    for (const video of videos.current) video?.pause()
  }, [])

  function clearPicture() {
    const canvas = picture.current
    if (!canvas) return
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    delete canvas.dataset.cut
  }

  function paint(source: HTMLVideoElement | HTMLImageElement, index: number) {
    const canvas = picture.current
    const context = canvas?.getContext('2d')
    const width = 'videoWidth' in source ? source.videoWidth : source.naturalWidth
    const height = 'videoHeight' in source ? source.videoHeight : source.naturalHeight
    if (!canvas || !context || !width || !height) return
    const scale = Math.min(canvas.width / width, canvas.height / height)
    const w = width * scale
    const h = height * scale
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
    canvas.dataset.cut = String(index)
  }

  function report(at: number) {
    if (position.current !== at) {
      position.current = at
      setFrame(at)
    }
  }

  function positionAt(at: number, run: boolean) {
    stop()
    const command = generation.current
    const current = () => command === generation.current
    const later = (tick: FrameRequestCallback) => {
      if (current()) animation.current = requestAnimationFrame(tick)
    }
    const fail = () => {
      if (!current()) return
      stop()
      setPlaying(false)
      clearPicture()
      setError('This preview could not play the saved cut. Try again or download the export.')
    }
    const advance = (next: number) => {
      if (next < frames) positionAt(next, true)
      else finish()
    }
    const finish = () => {
      positionAt(frames - 1, false)
      finished.current = true
    }
    report(at)
    setPlaying(run)
    clearPicture()
    setError('')
    finished.current = false
    const index = atFrame(at)
    const cut = cuts[index]
    if (soundtrack && run) {
      if (!wav || cuts.some((one) => one.kind !== 'image')) return fail()
      // The AudioContext clock drives both the still canvas and soundtrack.
      // No per-cut restart: an audio-only gap stays black without pausing sound.
      let context: AudioContext
      try {
        context = audioContext.current ?? new AudioContext()
        audioContext.current = context
      } catch {
        return fail()
      }
      void context.resume().then(() => {
        if (!current()) return
        try {
          const anchor = context.currentTime + 0.04
          const end = soundtrack.start + soundtrack.to - soundtrack.from
          const first = Math.max(at, soundtrack.start)
          if (first < end) {
            if (!audioBuffer.current) {
              const samples = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
              const buffer = context.createBuffer(1, wav.byteLength / 2, soundtrackRate)
              const channel = buffer.getChannelData(0)
              for (let i = 0; i < channel.length; i++)
                channel[i] = samples.getInt16(i * 2, true) / 32768
              audioBuffer.current = buffer
            }
            const node = context.createBufferSource()
            node.buffer = audioBuffer.current
            node.connect(context.destination)
            audioNode.current = node
            node.start(
              anchor + ((first - at) * soundtrackSamplesPerFrame) / soundtrackRate,
              ((soundtrack.from + first - soundtrack.start) * soundtrackSamplesPerFrame) /
                soundtrackRate,
              ((end - first) * soundtrackSamplesPerFrame) / soundtrackRate,
            )
          }
          let painted: number | undefined
          const tick = () => {
            if (!current()) return
            if (context.state !== 'running') return fail()
            const next =
              at + Math.floor(Math.max(0, context.currentTime - anchor) / secondsPerFrame)
            if (next >= frames) return finish()
            const nextCut = atFrame(next)
            if (nextCut !== painted) {
              painted = nextCut
              const still = images.current[nextCut]
              if (nextCut < 0) clearPicture()
              else if (still?.complete && still.naturalWidth) paint(still, nextCut)
              else return fail()
            }
            report(next)
            later(tick)
          }
          later(tick)
        } catch {
          fail()
        }
      }, fail)
      return
    }
    if (!cut || cut.kind === 'image') {
      if (cut) {
        const image = images.current[index]
        if (!image?.complete || !image.naturalWidth) return fail()
        paint(image, index)
      }
      if (!run) return
      const end = cut
        ? cut.start + cut.to - cut.from
        : (cuts.find((one) => one.start > at)?.start ?? frames)
      const start = performance.now()
      const hold: FrameRequestCallback = (now) => {
        if (!current()) return
        const next = at + Math.floor((now - start) / (secondsPerFrame * 1000))
        if (next >= end) advance(end)
        else {
          report(next)
          later(hold)
        }
      }
      later(hold)
      return
    }

    const video = videos.current[index]
    if (!video || video.readyState < 1) return fail()
    const start = cut.from * secondsPerFrame
    const end = cut.to * secondsPerFrame
    const nextCutFrame = cut.start + cut.to - cut.from
    const displayedTime = (cut.from + at - cut.start + (run ? 0 : 0.25)) * secondsPerFrame
    const requested = performance.now()
    video.currentTime = displayedTime
    const waitForPicture: FrameRequestCallback = (now) => {
      if (!current()) return
      if (video.error || now - requested > 8000) return fail()
      if (video.seeking || video.readyState < 2) return later(waitForPicture)
      if (video.currentTime < start - 0.001 || video.currentTime >= end) return fail()
      if (!run) {
        paint(video, index)
        return
      }
      if (typeof video.requestVideoFrameCallback !== 'function') return fail()
      const present: VideoFrameRequestCallback = (_, { mediaTime }) => {
        if (!current()) return
        // Render only decoded frames inside the saved cut. The native media
        // clock can be a few milliseconds ahead of the displayed frame.
        const decodedFrame = Math.round(mediaTime / secondsPerFrame)
        if (decodedFrame >= cut.to) return advance(nextCutFrame)
        if (decodedFrame >= cut.from) paint(video, index)
        frameCallback.current = { video, id: video.requestVideoFrameCallback(present) }
      }
      frameCallback.current = { video, id: video.requestVideoFrameCallback(present) }
      let lastTime = video.currentTime
      let lastProgress = now
      const check: FrameRequestCallback = (tick) => {
        if (!current()) return
        if (video.currentTime >= end || (video.paused && video.currentTime >= end - 0.005))
          return advance(nextCutFrame)
        if (video.error || video.paused) return fail()
        if (video.currentTime > lastTime) {
          lastTime = video.currentTime
          lastProgress = tick
        }
        if (tick - lastProgress > 8000) return fail()
        report(
          Math.max(
            cut.start,
            Math.min(
              nextCutFrame - 1,
              cut.start + Math.floor((video.currentTime - start) / secondsPerFrame),
            ),
          ),
        )
        later(check)
      }
      // Start audio and picture together using the browser's own media clock.
      void video.play().then(() => later(check), fail)
    }
    later(waitForPicture)
  }

  useEffect(() => {
    if (!audioAsset || !audioChecksum) return
    const controller = new AbortController()
    const failed = () => {
      if (!controller.signal.aborted)
        setError('The private soundtrack could not be loaded or no longer matches this timeline.')
    }
    void readPrivateSoundtrack(
      audioAsset,
      audioChecksum,
      AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    ).then((result) => {
      if (controller.signal.aborted) return
      if (result && result.frames === audioFrames) setWav(result.pcm)
      else failed()
    }, failed)
    return () => controller.abort()
  }, [audioAsset, audioChecksum, audioFrames])

  useEffect(() => {
    const mounted = videos.current.slice()
    const pauseHidden = () => {
      if (!document.hidden) return
      stop()
      setPlaying(false)
    }
    document.addEventListener('visibilitychange', pauseHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseHidden)
      stop()
      if (audioContext.current) {
        void audioContext.current.close().catch(() => {})
        audioContext.current = null
        audioBuffer.current = null
      }
      for (const video of mounted) video?.pause()
    }
  }, [stop])

  function readySource(index: number) {
    setReady((previous) => (previous.includes(index) ? previous : [...previous, index]))
  }
  function brokenSource(index: number) {
    stop()
    setPlaying(false)
    clearPicture()
    setReady((previous) => previous.filter((one) => one !== index))
    setError('A private source could not be loaded or decoded in this browser.')
  }

  const currentCut = atFrame(frame)
  const caption =
    available && !error
      ? captions?.find((cue) => frame >= cue.startFrame && frame < cue.endFrame)
      : undefined
  return (
    <section aria-label="Timeline preview" className="space-y-2">
      <h2 className="font-semibold">Timeline preview</h2>
      <div
        className="relative w-full overflow-hidden rounded bg-black"
        style={{ aspectRatio: width + '/' + height }}
      >
        {cuts.map((cut, index) =>
          cut.kind === 'image' ? (
            // Unoptimized: the canvas decoder must fetch the same-origin,
            // authenticated bytes, never an image optimizer or shared cache.
            <Image
              key={index}
              ref={(image) => {
                images.current[index] = image
              }}
              alt=""
              aria-hidden="true"
              role="presentation"
              className="pointer-events-none absolute inset-0 size-full opacity-0"
              src={'/api/creator-studio/media-edits?asset=' + encodeURIComponent(cut.assetId)}
              width={width}
              height={height}
              unoptimized
              loading="eager"
              onLoad={() => readySource(index)}
              onError={() => brokenSource(index)}
            />
          ) : (
            <video
              key={index}
              ref={(video) => {
                videos.current[index] = video
              }}
              aria-hidden="true"
              data-preview-cut={index}
              className="pointer-events-none absolute inset-0 size-full opacity-0"
              src={
                '/api/creator-studio/media-edits?asset=' +
                encodeURIComponent(cut.assetId) +
                '#t=' +
                cut.from * secondsPerFrame +
                ',' +
                cut.to * secondsPerFrame
              }
              preload="auto"
              playsInline
              onLoadedMetadata={(event) => {
                const duration = event.currentTarget.duration
                if (!Number.isFinite(duration) || duration + 0.001 < cut.to * secondsPerFrame) {
                  setError('A source no longer matches its saved cut.')
                  return
                }
                readySource(index)
              }}
              onError={() => brokenSource(index)}
            />
          ),
        )}
        <canvas
          aria-label="Timeline picture"
          role="img"
          className="relative block size-full"
          ref={picture}
          width={width}
          height={height}
        />
        {caption && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center px-3">
            <span
              role="status"
              aria-label="Preview caption"
              aria-live="off"
              className="max-w-full break-words rounded bg-black/90 px-2 py-1 text-center text-sm text-white"
            >
              {caption.text}
            </span>
          </div>
        )}
      </div>
      <p>{currentCut < 0 ? 'Empty timeline frame' : cuts[currentCut].title}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="min-h-10 rounded border border-current px-3"
          disabled={!available}
          onClick={() => {
            if (playing) positionAt(position.current, false)
            else positionAt(finished.current ? 0 : position.current, true)
          }}
        >
          {playing ? 'Pause timeline' : 'Play timeline'}
        </button>
        <label className="flex items-center gap-2">
          Timeline frame
          <input
            type="range"
            min={0}
            max={frames - 1}
            step={1}
            value={frame}
            aria-valuetext={'Timeline frame ' + frame}
            disabled={!available}
            onChange={(event) => positionAt(Number(event.currentTarget.value), false)}
          />
        </label>
        <output aria-hidden="true">Timeline frame {frame}</output>
        <button
          type="button"
          onClick={onClose}
          className="min-h-10 rounded border border-current px-3"
        >
          Close timeline preview
        </button>
      </div>
      {!available && !error && (
        <p role="status">Loading private {soundtrack ? 'clips and soundtrack' : 'clips'}…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
