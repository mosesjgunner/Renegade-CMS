'use client'

import { useRef, useState } from 'react'

type Props = {
  assetId: string
  sourceInFrame: number
  sourceOutFrame: number
  timelineStartFrame: number
  rate: { num: number; den: number }
}

export function TimelineClipPreview({
  assetId,
  sourceInFrame,
  sourceOutFrame,
  timelineStartFrame,
  rate,
}: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const [offset, setOffset] = useState(0)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const secondsPerFrame = rate.den / rate.num
  const start = sourceInFrame * secondsPerFrame
  const end = sourceOutFrame * secondsPerFrame
  const frameCount = sourceOutFrame - sourceInFrame
  const source = '/api/creator-studio/media-edits?asset=' + encodeURIComponent(assetId)
  const seek = (frame: number) => {
    const element = video.current
    if (!element || !ready) return
    element.pause()
    element.currentTime = (sourceInFrame + frame + 0.25) * secondsPerFrame
    setOffset(frame)
  }
  const play = async () => {
    const element = video.current
    if (!element || !ready) return
    if (element.currentTime < start || element.currentTime >= end - secondsPerFrame / 2) seek(0)
    try {
      await element.play()
    } catch {
      setError('Playback could not start. Try playing the clip again.')
    }
  }

  return (
    <section aria-label="Source clip preview" className="space-y-2">
      <video
        aria-label="Trimmed source video"
        className="aspect-video w-full max-w-xl rounded bg-black object-contain"
        ref={video}
        src={source + '#t=' + start + ',' + end}
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => {
          const element = event.currentTarget
          if (!Number.isFinite(element.duration) || element.duration + secondsPerFrame / 2 < end) {
            setError('The source no longer matches this clip.')
            return
          }
          element.currentTime = (sourceInFrame + 0.25) * secondsPerFrame
          setReady(true)
        }}
        onTimeUpdate={(event) => {
          const element = event.currentTarget
          if (element.currentTime >= end) {
            element.pause()
            element.currentTime = (sourceOutFrame - 0.5) * secondsPerFrame
            setOffset(frameCount - 1)
            return
          }
          setOffset(
            Math.max(
              0,
              Math.min(
                frameCount - 1,
                Math.floor(element.currentTime / secondsPerFrame) - sourceInFrame,
              ),
            ),
          )
        }}
        onPlay={() => {
          setError('')
          setPlaying(true)
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setPlaying(false)
          setReady(false)
          setError('This private clip could not be loaded or decoded in this browser.')
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="min-h-10 rounded border border-current px-3"
          disabled={!ready}
          onClick={() => {
            if (playing) video.current?.pause()
            else void play()
          }}
        >
          {playing ? 'Pause clip' : 'Play clip'}
        </button>
        <label className="flex items-center gap-2">
          Clip frame
          <input
            type="range"
            min={0}
            max={frameCount - 1}
            step={1}
            value={offset}
            aria-valuetext={'Timeline frame ' + (timelineStartFrame + offset)}
            disabled={!ready || frameCount === 1}
            onChange={(event) => seek(Number(event.currentTarget.value))}
          />
        </label>
        <output aria-hidden="true">Timeline frame {timelineStartFrame + offset}</output>
      </div>
      <p className="text-sm">Previews this source clip only, without other tracks or effects.</p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
