'use client'

import { useEffect, useState } from 'react'

/**
 * ACQ-01E — invite intent while browsing (charter §8).
 *
 * A visitor who arrived through `/invite/<token>` lands on real
 * content and browses freely — no forced signup. This banner is
 * the explicit, dismissible join offer that preserves the invite
 * and the page they are on (`next`) into the member sign-in flow,
 * so joining returns them to what they were reading. The token is
 * kept in sessionStorage for this tab only, so browsing onward
 * does not lose it; dismissing clears it. Nothing is tracked and
 * no cookie is set.
 */
const STORAGE_KEY = 'renegade-invite-token'
const TOKEN_PATTERN = /^inv_[A-Za-z0-9_-]{40,64}$/

export function InviteBanner() {
  const [token, setToken] = useState<string | null>(null)
  const [nextPath, setNextPath] = useState('/')
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const presented = params.get('invite')
    if (presented && TOKEN_PATTERN.test(presented)) {
      window.sessionStorage.setItem(STORAGE_KEY, presented)
      setToken(presented)
    } else {
      const stored = window.sessionStorage.getItem(STORAGE_KEY)
      if (stored && TOKEN_PATTERN.test(stored)) setToken(stored)
    }
    setNextPath(window.location.pathname)
  }, [])
  if (!token) return null
  const joinHref = `/member-auth?invite=${encodeURIComponent(token)}&next=${encodeURIComponent(nextPath)}`
  return (
    <div
      role="region"
      aria-label="Member invite"
      className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 bg-stone-900 px-4 py-3 text-sm text-stone-50 dark:bg-stone-100 dark:text-stone-900"
    >
      <span>You were invited to join this community. Browse as long as you like.</span>
      <a href={joinHref} className="font-semibold underline">
        Join with this invite
      </a>
      <button
        type="button"
        className="underline"
        onClick={() => {
          window.sessionStorage.removeItem(STORAGE_KEY)
          setToken(null)
        }}
      >
        Dismiss
      </button>
    </div>
  )
}
