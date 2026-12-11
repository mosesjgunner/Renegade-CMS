'use client'

import { Children, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { KitIcon } from './icons'

/**
 * Carousel chrome for the SITE-02 PX-05 media components
 * (`publisher.carousel`, the carousel display of
 * `publisher.testimonials`).
 *
 * Platform-first (PX-00 dependency decisions): the track is a CSS
 * scroll-snap scroller rendered by the server — every slide is in the
 * static HTML, reachable by scroll/swipe with no JavaScript at all.
 * This island only adds the chrome the WAI carousel pattern asks for:
 * previous/next buttons, slide dots, arrow-key operation on the
 * focused track, and an opt-in autoplay that (a) never starts under
 * `prefers-reduced-motion`, (b) pauses on hover, focus, or any manual
 * navigation, and (c) carries an explicit pause/play toggle. No
 * carousel library is used: scroll-snap plus native buttons meet the
 * keyboard/pause/ARIA bar Embla was held as a candidate for.
 *
 * Slides arrive as server-rendered children; each child is one slide
 * (the caller wraps it with role="group" aria-roledescription="slide"
 * and its "n of m" label).
 */
export function Carousel({
  label,
  autoplay = false,
  children,
}: {
  label: string
  autoplay?: boolean
  children: ReactNode
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(0)
  // The slide count is known at render time from the server-rendered
  // children, so the controls are part of the static HTML too — the
  // effect below only re-syncs after hydration.
  const [count, setCount] = useState(() => Children.count(children))
  const [playing, setPlaying] = useState(false)
  const [held, setHeld] = useState(false)

  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    setCount(track.children.length)
    if (!autoplay) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    setPlaying(true)
  }, [autoplay])

  useEffect(() => {
    if (!playing || held || count < 2) return
    const timer = window.setInterval(() => {
      const track = trackRef.current
      if (!track || document.hidden) return
      const next = (Math.round(track.scrollLeft / track.clientWidth) + 1) % count
      track.scrollTo({
        left: next * track.clientWidth,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      })
    }, 5000)
    return () => window.clearInterval(timer)
  }, [playing, held, count])

  const goTo = (target: number) => {
    const track = trackRef.current
    if (!track || count === 0) return
    const clamped = ((target % count) + count) % count
    track.scrollTo({
      left: clamped * track.clientWidth,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
    setIndex(clamped)
  }

  const onScroll = () => {
    const track = trackRef.current
    if (!track || track.clientWidth === 0) return
    setIndex(Math.round(track.scrollLeft / track.clientWidth))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setHeld(true)
      goTo(index - 1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setHeld(true)
      goTo(index + 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setHeld(true)
      goTo(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setHeld(true)
      goTo(count - 1)
    }
  }

  return (
    <div
      className="rg-carousel"
      role="region"
      aria-roledescription="carousel"
      aria-label={label}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div
        className="rg-carousel-track"
        ref={trackRef}
        tabIndex={0}
        role="group"
        aria-label={`${label} — use the arrow keys or the buttons to browse`}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
      {count > 1 ? (
        <div className="rg-carousel-controls">
          <button
            type="button"
            className="rg-carousel-button"
            aria-label="Previous slide"
            onClick={() => {
              setHeld(true)
              goTo(index - 1)
            }}
          >
            <KitIcon name="chevron-left" />
          </button>
          <div className="rg-carousel-dots" role="group" aria-label="Choose slide">
            {Array.from({ length: count }, (_, dot) => (
              <button
                key={dot}
                type="button"
                className="rg-carousel-dot"
                aria-label={`Go to slide ${dot + 1} of ${count}`}
                aria-current={dot === index ? 'true' : undefined}
                onClick={() => {
                  setHeld(true)
                  goTo(dot)
                }}
              />
            ))}
          </div>
          <button
            type="button"
            className="rg-carousel-button"
            aria-label="Next slide"
            onClick={() => {
              setHeld(true)
              goTo(index + 1)
            }}
          >
            <KitIcon name="chevron-right" />
          </button>
          {autoplay ? (
            <button
              type="button"
              className="rg-carousel-button"
              aria-label={playing && !held ? 'Pause autoplay' : 'Play autoplay'}
              aria-pressed={playing && !held ? 'true' : 'false'}
              onClick={() => {
                if (playing && !held) setPlaying(false)
                else {
                  setHeld(false)
                  setPlaying(true)
                }
              }}
            >
              <KitIcon name={playing && !held ? 'pause' : 'play'} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
