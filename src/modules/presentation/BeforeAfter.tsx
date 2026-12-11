'use client'

import { useId, useState, type ReactNode } from 'react'

/**
 * Before/after image comparison for `publisher.before-after`
 * (SITE-02 PX-05).
 *
 * Platform-first: the control is a native `<input type="range">` —
 * keyboard-operable (arrows, Home/End), focusable, and labelled —
 * and this island only maps its value to the top layer's clip. The
 * server render shows both images with the split at the configured
 * starting position, so the comparison is visible with no JavaScript;
 * the slider is inert until hydration. Movement is a clip change,
 * not an animation, and the transition on the clip is disabled under
 * `prefers-reduced-motion` in the stylesheet.
 */
export function BeforeAfter({
  before,
  after,
  beforeLabel,
  afterLabel,
  initial = 50,
}: {
  before: ReactNode
  after: ReactNode
  beforeLabel: string
  afterLabel: string
  initial?: number
}) {
  const [position, setPosition] = useState(
    Number.isFinite(initial) ? Math.min(100, Math.max(0, initial)) : 50,
  )
  const inputId = useId()
  return (
    <div className="rg-before-after">
      <div className="rg-before-after-stage">
        <div className="rg-before-after-layer">{after}</div>
        <div
          className="rg-before-after-layer rg-before-after-top"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        >
          {before}
        </div>
        <div className="rg-before-after-handle" style={{ left: `${position}%` }} aria-hidden="true">
          <span className="rg-before-after-tag rg-before-after-tag-before">{beforeLabel}</span>
          <span className="rg-before-after-tag rg-before-after-tag-after">{afterLabel}</span>
        </div>
      </div>
      <div className="rg-before-after-control">
        <label htmlFor={inputId}>
          Comparison slider — {position}% {beforeLabel}
        </label>
        <input
          id={inputId}
          type="range"
          min={0}
          max={100}
          step={1}
          value={position}
          aria-valuetext={`${position}% ${beforeLabel}, ${100 - position}% ${afterLabel}`}
          onChange={(event) => setPosition(Number(event.target.value))}
        />
      </div>
    </div>
  )
}
