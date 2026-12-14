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
  camera?: { checksum: string; sourceFrames: number }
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

const maxCameraBytes = 8 * 1024 * 1024

function seekNativePreview(video: HTMLVideoElement, seconds: number) {
  video.currentTime = seconds
}

async function readPrivatePreviewAsset(
  assetId: string,
  checksum: string,
  mime: 'video/mp4' | 'audio/wav',
  cap: number,
  signal: AbortSignal,
) {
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
  const size = contentLength === null ? cap : Number(contentLength)
  if (
    response.status !== 200 ||
    response.headers.get('content-type') !== mime ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > cap ||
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
  return checksum === 'sha256:' + actual ? received : undefined
}

async function checkCameraMetadata(url: string, expectedFrames: number, signal: AbortSignal) {
  const probe = document.createElement('video')
  probe.preload = 'metadata'
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(new Error('Camera picture could not be loaded'))
      signal.addEventListener('abort', abort, { once: true })
      probe.onerror = () => {
        signal.removeEventListener('abort', abort)
        abort()
      }
      probe.onloadedmetadata = () => {
        signal.removeEventListener('abort', abort)
        resolve()
      }
      if (signal.aborted) {
        signal.removeEventListener('abort', abort)
        abort()
      } else probe.src = url
    })
    const width = probe.videoWidth
    const height = probe.videoHeight
    if (
      !Number.isFinite(probe.duration) ||
      Math.abs(probe.duration - expectedFrames / 30) > 1 / 30 ||
      !width ||
      !height ||
      width > 1920 ||
      height > 1920 ||
      width * height > 1920 * 1080
    )
      throw new Error('Camera picture does not match the verified source')
  } finally {
    probe.onloadedmetadata = null
    probe.onerror = null
    probe.removeAttribute('src')
    probe.load()
  }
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
  const audioNodes = useRef<{ source: AudioBufferSourceNode; gain?: GainNode }[]>([])
  const audioBuffer = useRef<AudioBuffer | null>(null)
  const [wav, setWav] = useState<Uint8Array>()
  const camera = soundtrack && cuts.length === 1 ? cuts[0].camera : undefined
  const cameraAsset = camera ? cuts[0].assetId : undefined
  const cameraChecksum = camera?.checksum
  const cameraFrames = camera?.sourceFrames
  const cameraOut = camera ? cuts[0].to : undefined
  const [cameraMedia, setCameraMedia] = useState<{ audio: AudioBuffer; url: string }>()
  const [unavailable, setUnavailable] = useState(false)
  const audioAsset = soundtrack?.assetId
  const audioFrames = soundtrack?.sourceFrames
  const audioChecksum = soundtrack?.checksum
  const [ready, setReady] = useState<number[]>([])
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const available =
    !unavailable &&
    ready.length === cuts.length &&
    (!soundtrack || Boolean(wav)) &&
    (!camera || Boolean(cameraMedia))
  const atFrame = (at: number) =>
    cuts.findIndex((cut) => cut.start <= at && at < cut.start + cut.to - cut.from)

  const stop = useCallback(() => {
    generation.current++
    cancelAnimationFrame(animation.current)
    frameCallback.current?.video.cancelVideoFrameCallback(frameCallback.current.id)
    frameCallback.current = null
    for (const { source, gain } of audioNodes.current) {
      source.stop()
      source.disconnect()
      gain?.disconnect()
    }
    audioNodes.current = []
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
      if (!wav || (camera && !cameraMedia)) return fail()
      // Use one Web Audio clock for both sources. Pre-seek the muted video
      // before scheduling audio; only paint decoded frames within this cut.
      let context: AudioContext
      try {
        context = audioContext.current ?? new AudioContext()
        audioContext.current = context
      } catch {
        return fail()
      }
      const cameraCut = camera && cameraMedia ? cuts[0] : undefined
      const video = cameraCut ? videos.current[0] : undefined
      const cameraFirst = cameraCut ? Math.max(at, cameraCut.start) : at
      const cameraEnd = cameraCut ? cameraCut.start + cameraCut.to - cameraCut.from : at
      const seekTime = cameraCut
        ? (cameraCut.from + cameraFirst - cameraCut.start) * secondsPerFrame
        : 0
      const hasPicture = Boolean(cameraCut && cameraFirst < cameraEnd)
      if (hasPicture) {
        if (!video || typeof video.requestVideoFrameCallback !== 'function') return fail()
        seekNativePreview(video, seekTime)
      }
      const startGraph = () => {
        if (!current()) return
        try {
          const anchor = context.currentTime + 0.05
          const when = (frame: number) => anchor + (frame - at) * secondsPerFrame
          const schedule = (buffer: AudioBuffer, first: number, offset: number, last: number) => {
            const source = context.createBufferSource()
            source.buffer = buffer
            const gain = cameraMedia ? context.createGain() : undefined
            if (gain) {
              gain.gain.value = 0.5
              source.connect(gain)
              gain.connect(context.destination)
            } else source.connect(context.destination)
            const duration = Math.min((last - first) * secondsPerFrame, buffer.duration - offset)
            if (duration <= 0) {
              source.disconnect()
              gain?.disconnect()
              return
            }
            source.start(when(first), offset, duration)
            audioNodes.current.push({ source, gain })
          }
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
            schedule(
              audioBuffer.current,
              first,
              ((soundtrack.from + first - soundtrack.start) * soundtrackSamplesPerFrame) /
                soundtrackRate,
              end,
            )
          }
          if (hasPicture && cameraMedia)
            schedule(cameraMedia.audio, cameraFirst, seekTime, cameraEnd)
          let painted: number | undefined
          let started = false
          let lastDecoded: number | undefined
          const tick = () => {
            if (!current()) return
            if (context.state !== 'running') return fail()
            const now = context.currentTime
            const next = at + Math.floor(Math.max(0, now - anchor) / secondsPerFrame)
            if (next >= frames) return finish()
            if (hasPicture && video && cameraCut && !started && now >= when(cameraFirst)) {
              started = true
              const show: VideoFrameRequestCallback = (_, { mediaTime }) => {
                if (!current() || context.currentTime >= when(cameraEnd)) return
                const decoded = Math.round(mediaTime / secondsPerFrame)
                if (decoded >= cameraCut.from && decoded < cameraCut.to) {
                  lastDecoded = decoded
                  paint(video, 0)
                }
                frameCallback.current = { video, id: video.requestVideoFrameCallback(show) }
              }
              frameCallback.current = { video, id: video.requestVideoFrameCallback(show) }
              void video.play().catch(fail)
            }
            const nextCut = atFrame(next)
            if (nextCut !== painted) {
              painted = nextCut
              const still = images.current[nextCut]
              if (nextCut < 0) clearPicture()
              else if (still?.complete && still.naturalWidth) paint(still, nextCut)
              else if (!cameraCut || !video) return fail()
            }
            if (hasPicture && video && cameraCut && started) {
              if (now >= when(cameraEnd)) video.pause()
              else if (now - when(cameraFirst) >= 0.12) {
                const expected = cameraCut.from + (next - cameraCut.start)
                if (
                  video.error ||
                  video.seeking ||
                  video.paused ||
                  lastDecoded === undefined ||
                  Math.abs(lastDecoded - expected) > 3
                )
                  return fail()
              }
            }
            report(next)
            later(tick)
          }
          later(tick)
        } catch {
          fail()
        }
      }
      void context.resume().then(() => {
        if (!current()) return
        const requested = performance.now()
        const prepared: FrameRequestCallback = (now) => {
          if (!current()) return
          if (
            !hasPicture ||
            (video &&
              !video.seeking &&
              video.readyState >= 2 &&
              Math.abs(video.currentTime - seekTime) < secondsPerFrame / 2)
          )
            startGraph()
          else if (video?.error || now - requested > 4000) fail()
          else later(prepared)
        }
        later(prepared)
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
    seekNativePreview(video, displayedTime)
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
    void readPrivatePreviewAsset(
      audioAsset,
      audioChecksum,
      'audio/wav',
      soundtrackMaxBytes,
      AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    ).then((bytes) => {
      if (controller.signal.aborted) return
      const result = bytes && soundtrackPcm(bytes)
      if (result && result.frames === audioFrames) setWav(result.pcm)
      else failed()
    }, failed)
    return () => controller.abort()
  }, [audioAsset, audioChecksum, audioFrames])

  useEffect(() => {
    if (!cameraAsset || !cameraChecksum || !cameraFrames || !cameraOut) return
    const controller = new AbortController()
    let url: string | undefined
    const load = async () => {
      const bytes = await readPrivatePreviewAsset(
        cameraAsset,
        cameraChecksum,
        'video/mp4',
        maxCameraBytes,
        AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      )
      if (!bytes || controller.signal.aborted) throw new Error('Camera source unavailable')
      url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      await checkCameraMetadata(
        url,
        cameraFrames,
        AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      )
      if (controller.signal.aborted) return
      const decoder = new OfflineAudioContext(1, 1, soundtrackRate)
      const audio = await decoder.decodeAudioData(bytes.slice().buffer)
      if (controller.signal.aborted) return
      // Allow one AAC-LC packet of mux priming/padding, not missing sound.
      if (
        audio.numberOfChannels < 1 ||
        audio.numberOfChannels > 2 ||
        Math.abs(audio.length - cameraFrames * soundtrackSamplesPerFrame) > 1024 ||
        audio.length < cameraOut * soundtrackSamplesPerFrame - 1024
      )
        throw new Error('Camera timing could not be verified')
      setCameraMedia({ audio, url })
    }
    void load().catch(() => {
      if (url) URL.revokeObjectURL(url)
      if (controller.signal.aborted) return
      setUnavailable(true)
      setError(
        'This browser could not verify both picture and camera sound. Download the saved MP4 instead.',
      )
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [cameraAsset, cameraChecksum, cameraFrames, cameraOut])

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
              muted={Boolean(cut.camera)}
              src={
                cut.camera
                  ? cameraMedia?.url
                  : '/api/creator-studio/media-edits?asset=' +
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
