'use client'

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { KitIcon } from './icons'

/**
 * Dismissal behavior for the announcement bar (SITE-02 PX-09).
 *
 * The bar is server-rendered visible — an announcement is content, and
 * no script is required to read it. This island only adds the dismiss
 * button's behavior: dismissal is remembered in `sessionStorage`
 * under a key derived from the bar's content, so the bar stays
 * dismissed for the rest of the browser session and an owner editing
 * the message (which changes the key) brings the bar back — the
 * frequency cap is by construction, not by a settings panel. Storage
 * failures (private mode, disabled storage) fail open: the bar stays
 * visible and the button still dismisses for the current page.
 *
 * When the dismiss button holds focus at dismissal time, focus is
 * explicitly released to the document body so a keyboard user is never
 * left on a detached node.
 */
export function AnnouncementBar({
  storageKey,
  closeLabel,
  children,
}: {
  storageKey: string
  closeLabel: string
  children: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [dismissed, setDismissed] = useState(false)

  useLayoutEffect(() => {
    try {
      if (window.sessionStorage.getItem(storageKey)) setDismissed(true)
    } catch {
      // Storage unavailable: the bar simply stays visible.
    }
  }, [storageKey])

  if (dismissed) return null

  const dismiss = () => {
    try {
      window.sessionStorage.setItem(storageKey, '1')
    } catch {
      // Dismissal still applies to this page render.
    }
    const active = document.activeElement
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur()
    setDismissed(true)
  }

  return (
    <div className="rg-announcement-bar" ref={rootRef}>
      <div className="rg-announcement-content">{children}</div>
      <button
        type="button"
        className="rg-announcement-dismiss"
        aria-label={closeLabel}
        onClick={dismiss}
      >
        <KitIcon name="close" />
      </button>
    </div>
  )
}
