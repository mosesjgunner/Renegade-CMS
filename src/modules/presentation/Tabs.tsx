'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

export type TabsItem = { id: string; label: string; body: ReactNode }

/**
 * Tabs chrome for `publisher.tabs` (SITE-02 PX-06) — the styled,
 * ARIA-complete tabs the draft §4 names, built platform-first like
 * the PX-05 islands (no Radix, no library).
 *
 * Progressive shape, the MotionReveal rule: the server render shows
 * every panel (content is never gated on JavaScript) with the first
 * tab marked selected; this island then applies the WAI-ARIA tabs
 * pattern imperatively — non-active panels hide, the roving tabindex
 * is set, and ArrowLeft/ArrowRight/Home/End move selection with
 * automatic activation, per the APG tabs pattern. Panels keep their
 * server-rendered content; only visibility and focus state change.
 */
export function Tabs({ label, items }: { label: string; items: TabsItem[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const baseId = useId().replaceAll(':', '')

  useEffect(() => {
    const root = ref.current
    if (!root) return
    const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const panels = Array.from(root.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
    if (tabs.length === 0) return
    let selected = 0

    const apply = (index: number, focus = false) => {
      selected = index
      tabs.forEach((tab, i) => {
        tab.setAttribute('aria-selected', i === index ? 'true' : 'false')
        tab.tabIndex = i === index ? 0 : -1
      })
      panels.forEach((panel, i) => {
        if (i === index) panel.removeAttribute('hidden')
        else panel.setAttribute('hidden', '')
      })
      if (focus) tabs[index].focus()
    }
    const onClick = (event: Event) => {
      const index = tabs.indexOf(event.currentTarget as HTMLButtonElement)
      if (index >= 0) apply(index)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const index = tabs.indexOf(event.currentTarget as HTMLButtonElement)
      if (index < 0) return
      let next: number | null = null
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
      else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = tabs.length - 1
      if (next === null) return
      event.preventDefault()
      apply(next, true)
    }
    tabs.forEach((tab) => {
      tab.addEventListener('click', onClick)
      tab.addEventListener('keydown', onKeyDown)
    })
    apply(0)
    return () => {
      tabs.forEach((tab) => {
        tab.removeEventListener('click', onClick)
        tab.removeEventListener('keydown', onKeyDown)
      })
    }
  }, [items])

  if (items.length === 0) return null
  return (
    <div className="rg-tabs" ref={ref}>
      <div role="tablist" aria-label={label || 'Tabs'}>
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${baseId}-tab-${item.id}`}
            aria-selected={index === 0}
            aria-controls={`${baseId}-panel-${item.id}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${baseId}-panel-${item.id}`}
          aria-labelledby={`${baseId}-tab-${item.id}`}
        >
          {item.body}
        </div>
      ))}
    </div>
  )
}
