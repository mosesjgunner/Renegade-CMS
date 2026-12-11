'use client'

import { useEffect, useRef, type ReactNode } from 'react'

/**
 * Bounded reveal runtime for the SITE-02 PX-05 component motion
 * layer.
 *
 * This is deliberately NOT the layout-wide R1 interaction engine —
 * that execution assignment is PX-06's (contract revision R1 §5).
 * This island executes only the component-scoped `motion: 'reveal'`
 * declarations of the PX-05 components that opt in: an
 * IntersectionObserver adds `data-revealed` as the wrapped content
 * enters the viewport, and the stylesheet transitions it in.
 *
 * Safety properties: the server render is fully visible; the hidden
 * starting state is applied by this island only after it has
 * confirmed both IntersectionObserver support and that the visitor
 * has not requested reduced motion — so no-JS, no-IO, and
 * reduced-motion visitors all keep the content exactly as rendered.
 * Once revealed, an element is unobserved; nothing here runs
 * continuously.
 */
export function MotionReveal({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (typeof IntersectionObserver === 'undefined') return
    element.dataset.motionPending = 'true'
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          element.dataset.revealed = 'true'
          delete element.dataset.motionPending
          observer.disconnect()
        }
      },
      { threshold: 0.15 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="rg-motion-reveal" ref={ref}>
      {children}
    </div>
  )
}
