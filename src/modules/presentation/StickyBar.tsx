'use client'

import { useRef } from 'react'

/**
 * Dismissal chrome for `publisher.sticky-bar` (SITE-02 PX-07).
 *
 * Progressive shape, the Tabs/Accordion rule: the server render shows
 * the bar, with the dismiss button present when the author enabled
 * it. This island wires the button: activating it hides the bar for
 * the rest of this page view and moves focus to the page's main
 * landmark when the shell provides one (the bar held focus; leaving
 * it on a hidden element would strand keyboard users). Dismissal is
 * deliberately NOT persisted — no storage is written, so the bar
 * returns on the next load; per-visitor persistence is a consent
 * question filed forward, not a silent localStorage write.
 */
export function StickyBarDismiss() {
  const ref = useRef<HTMLButtonElement>(null)

  return (
    <button
      type="button"
      className="rg-sticky-bar-dismiss"
      aria-label="Dismiss announcement"
      ref={ref}
      onClick={() => {
        const bar = ref.current?.closest<HTMLElement>('.rg-sticky-bar')
        if (!bar) return
        const hadFocus = bar.contains(document.activeElement)
        // Hide the whole announcement block, including its title and spacing.
        const block = bar.closest<HTMLElement>('[data-component="publisher.sticky-bar"]')
        const announcement = block ?? bar
        announcement.hidden = true
        if (hadFocus) document.querySelector<HTMLElement>('#publication-main')?.focus()
      }}
    >
      <span aria-hidden="true">×</span>
    </button>
  )
}
