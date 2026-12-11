'use client'

import { useEffect, useRef, type ReactNode } from 'react'

import type { BlockMotion, MotionRecipe } from './block-motion'

// User data only selects a fixed recipe and duration. No selectors, authored
// keyframes, animation chains, or cross-block side effects are evaluated.
const starts: Record<MotionRecipe, Keyframe> = {
  reveal: { clipPath: 'inset(8% 0 0 0)', opacity: 0.76 },
  fade: { opacity: 0.65 },
  slide: { transform: 'translateY(12px)', opacity: 0.8 },
  scale: { scale: '0.98', opacity: 0.8 },
}
const ends: Record<MotionRecipe, Keyframe> = {
  reveal: { clipPath: 'inset(0)', opacity: 1 },
  fade: { opacity: 1 },
  slide: { transform: 'translateY(0)', opacity: 1 },
  scale: { scale: '1', opacity: 1 },
}

export function BlockMotionScope({
  motion,
  children,
}: {
  motion?: BlockMotion
  children: ReactNode
}) {
  const recipe = motion?.recipe
  const trigger = motion?.trigger
  const ms = motion?.ms
  const wrapper = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = wrapper.current
    const view = root?.ownerDocument.defaultView
    if (!root || !view || !recipe || !trigger || !ms || typeof view.matchMedia !== 'function')
      return
    const preference = view.matchMedia('(prefers-reduced-motion: reduce)')
    // The server and no-JS states are the normal, fully visible render.
    if (preference.matches) return
    const target = root.firstElementChild
    if (!target || typeof target.animate !== 'function') return
    let observer: IntersectionObserver | undefined
    let active: Animation | undefined
    let started = false
    const cancel = () => active?.cancel()
    const start = () => {
      observer?.disconnect()
      if (started) return
      started = true
      if (preference.matches || target.matches(':focus-within')) return
      active = target.animate([starts[recipe], ends[recipe]], { duration: ms, easing: 'ease-out' })
    }
    if (trigger === 'load') start()
    else if (typeof view.IntersectionObserver !== 'undefined') {
      observer = new view.IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) start()
      })
      observer.observe(target)
    }
    target.addEventListener('focusin', cancel)
    preference.addEventListener?.('change', cancel)
    return () => {
      cancel()
      observer?.disconnect()
      target.removeEventListener('focusin', cancel)
      preference.removeEventListener?.('change', cancel)
    }
  }, [recipe, trigger, ms])
  if (!motion?.ms) return <>{children}</>
  return (
    <div ref={wrapper} style={{ display: 'contents' }} data-block-motion={motion.recipe}>
      {children}
    </div>
  )
}
