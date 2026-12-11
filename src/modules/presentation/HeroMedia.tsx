'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Background-media stage for `publisher.hero-media` (SITE-02 PX-05).
 *
 * The server render is the poster/image background alone — complete
 * and readable with no JavaScript. This island may upgrade the stage
 * to a muted, looping native video background, and only when every
 * gate passes: a native video URL was resolved by the media
 * publishing policy, the visitor has NOT asked for reduced motion,
 * and the connection is not in data-saver mode. The video is purely
 * decorative (`aria-hidden`, no controls, never any sound — background
 * media never autoplays audio, and this video is muted by
 * construction). Parallax, when the block opts in, is a bounded
 * transform on the background layer driven by a rAF-throttled scroll
 * listener, and it is never installed under reduced motion.
 */
export function HeroMedia({
  videoSrc,
  poster,
  parallax = false,
  children,
  background,
}: {
  videoSrc?: string
  poster?: string
  parallax?: boolean
  background: ReactNode
  children: ReactNode
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const backgroundRef = useRef<HTMLDivElement>(null)
  const [showVideo, setShowVideo] = useState(false)

  useEffect(() => {
    if (!videoSrc) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    if (connection?.saveData) return
    setShowVideo(true)
  }, [videoSrc])

  useEffect(() => {
    if (!parallax) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const stage = stageRef.current
    const layer = backgroundRef.current
    if (!stage || !layer) return
    let frame = 0
    const update = () => {
      frame = 0
      const rect = stage.getBoundingClientRect()
      const viewport = window.innerHeight || 1
      if (rect.bottom < 0 || rect.top > viewport) return
      const progress = (rect.top + rect.height / 2 - viewport / 2) / viewport
      const shift = Math.max(-24, Math.min(24, progress * -24))
      layer.style.transform = `translateY(${shift}px)`
    }
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [parallax])

  return (
    <div className="rg-hero-media" ref={stageRef}>
      <div className="rg-hero-media-background" ref={backgroundRef} aria-hidden="true">
        {showVideo && videoSrc ? (
          <video
            className="rg-hero-media-video"
            src={videoSrc}
            poster={poster}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            tabIndex={-1}
          />
        ) : (
          background
        )}
      </div>
      <div className="rg-hero-media-content">{children}</div>
    </div>
  )
}
