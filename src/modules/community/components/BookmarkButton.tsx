'use client'

import React, { useState } from 'react'

function csrfHeader(): Record<string, string> {
  const token = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

interface BookmarkButtonProps {
  siteId: string
  targetType: 'post' | 'discussion'
  targetId: string
  initialSaved?: boolean
}

/** RC4-05: save/unsave a post or thread to the member's private list. */
export function BookmarkButton({
  siteId,
  targetType,
  targetId,
  initialSaved = false,
}: BookmarkButtonProps) {
  const [saved, setSaved] = useState(initialSaved)
  const [busy, setBusy] = useState(false)

  async function toggle() {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/community/bookmarks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({ siteId, targetType, targetId }),
      })
      if (res.ok) {
        const data = (await res.json()) as { saved: boolean }
        setSaved(data.saved)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      aria-pressed={saved}
      className={`inline-flex min-h-6 items-center gap-1 px-2.5 py-1 text-xs rounded-full border transition-colors ${
        saved
          ? 'border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 font-semibold'
          : 'border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-900/50 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-300'
      }`}
    >
      {saved ? 'Saved' : 'Save'}
    </button>
  )
}
