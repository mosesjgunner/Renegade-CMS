'use client'

import { useEffect, useRef, type ReactNode } from 'react'

/** Separate sticky blocks with static sections between them need responsive
 * offsets. All-sticky regions stack in CSS alone. Static blocks never move. */
export function GlobalChrome({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const pinned = [...root.querySelectorAll<HTMLElement>('[data-block][data-sticky="sticky"]')]
    if (
      pinned.length < 2 ||
      !root.querySelector('[data-block]:not([data-sticky="sticky"]), [data-unavailable-component]')
    )
      return

    function measure() {
      const heights = pinned.map((block) => block.getBoundingClientRect().height)
      let offset = 0
      pinned.forEach((block, index) => {
        block.style.setProperty('--rg-sticky-offset', `${offset}px`)
        offset += heights[index]
      })
    }

    measure()
    root.dataset.stickyOffsets = 'ready'
    const observer = new ResizeObserver(measure)
    pinned.forEach((block) => observer.observe(block, { box: 'border-box' }))
    return () => {
      observer.disconnect()
      delete root.dataset.stickyOffsets
      pinned.forEach((block) => block.style.removeProperty('--rg-sticky-offset'))
    }
  }, [children])

  return (
    <div ref={ref} className="rg-global-chrome">
      {children}
    </div>
  )
}
