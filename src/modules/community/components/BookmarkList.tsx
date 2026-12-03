'use client'

import Link from 'next/link'
import React, { useCallback, useEffect, useState } from 'react'

import type { BookmarkEntry } from '../bookmarks'

/** RC4-05: the signed-in member's private saved list. */
export function BookmarkList({ siteId }: { siteId: string }) {
  const [entries, setEntries] = useState<BookmarkEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/community/bookmarks?siteId=${encodeURIComponent(siteId)}`)
      if (!res.ok) throw new Error('unavailable')
      const data = (await res.json()) as { entries: BookmarkEntry[] }
      setEntries(data.entries ?? [])
    } catch {
      setError('Your saved list could not be loaded. Please retry.')
    } finally {
      setLoading(false)
    }
  }, [siteId])

  useEffect(() => {
    void load()
  }, [load])

  if (loading) return <p className="text-sm text-stone-500">Loading your saved posts…</p>
  if (error) return <p className="text-sm text-red-600">{error}</p>
  if (entries.length === 0)
    return (
      <p className="text-sm text-stone-500" data-testid="bookmarks-empty">
        Nothing saved yet. Use Save on any post or thread and it will be waiting here — only you can
        see this list.
      </p>
    )

  return (
    <ul className="space-y-3" data-testid="bookmarks-list">
      {entries.map((entry) => (
        <li key={entry.id} className="rounded-lg border border-stone-200 dark:border-stone-800 p-4">
          {entry.canonicalPath ? (
            <Link href={entry.canonicalPath} className="text-sm font-semibold hover:underline">
              {entry.title ?? 'Saved post'}
            </Link>
          ) : (
            <span className="text-sm font-semibold">{entry.title ?? 'Saved post'}</span>
          )}
          {entry.body ? (
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">{entry.body}</p>
          ) : null}
          <p className="mt-2 text-xs text-stone-400">
            Saved {new Date(entry.createdAt).toLocaleString()}
          </p>
        </li>
      ))}
    </ul>
  )
}
