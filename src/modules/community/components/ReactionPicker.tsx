'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { ReactionSummaryEntry } from '../reactions'

function csrfHeader(): Record<string, string> {
  const token = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

interface ReactionPickerProps {
  siteId: string
  targetType: 'post' | 'discussion' | 'content' | 'message'
  targetId: string
  /** Hide entirely when the viewer cannot react (e.g. signed out). */
  canReact?: boolean
}

/**
 * RC4-05: the finished reaction picker. One vocabulary (named
 * codes), the site's configured set, counts and viewer state from
 * the summary endpoint. Works for posts, discussions, content and
 * — new in this pass — direct messages.
 */
export function ReactionPicker({
  siteId,
  targetType,
  targetId,
  canReact = true,
}: ReactionPickerProps) {
  const [entries, setEntries] = useState<ReactionSummaryEntry[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/community/reactions?siteId=${encodeURIComponent(siteId)}&targetType=${targetType}&targetIds=${encodeURIComponent(targetId)}`,
      )
      if (!res.ok) return
      const data = (await res.json()) as {
        targets?: Record<string, ReactionSummaryEntry[]>
      }
      setEntries(data.targets?.[targetId] ?? [])
    } catch {
      // Reactions are an enhancement; the surface renders without them.
    }
  }, [siteId, targetType, targetId])

  useEffect(() => {
    void load()
  }, [load])

  async function toggle(code: string) {
    if (busy || !canReact) return
    setBusy(true)
    try {
      const res = await fetch('/api/community/reactions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({ siteId, targetType, targetId, emoji: code }),
      })
      if (res.ok) await load()
    } finally {
      setBusy(false)
    }
  }

  if (entries.length === 0) return null

  return (
    <div className="flex items-center gap-1.5" data-testid="reaction-picker">
      {entries.map((entry) => (
        <button
          key={entry.code}
          type="button"
          disabled={!canReact || busy}
          onClick={() => void toggle(entry.code)}
          aria-pressed={entry.viewerReacted}
          title={entry.label}
          className={`inline-flex min-h-6 min-w-6 items-center gap-1 px-2.5 py-1 text-xs rounded-full border transition-colors ${
            entry.viewerReacted
              ? 'border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 font-semibold'
              : 'border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-900/50 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-300'
          }`}
        >
          <span>{entry.emoji}</span>
          {entry.count > 0 ? <span className="font-medium">{entry.count}</span> : null}
        </button>
      ))}
    </div>
  )
}
