'use client'

import Link from 'next/link'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { FeedEntry, FeedPage } from '../feed'

interface CommunityFeedProps {
  siteId: string
  mode: 'member' | 'placed'
  emptyMessage?: string
}

/**
 * RC4-05: chronological community feed. Newest first, cursor
 * paged, no ranking — the order the server returns is the order
 * rendered, and the server only knows time.
 */
export function CommunityFeed(props: CommunityFeedProps) {
  return <ScopedCommunityFeed key={JSON.stringify([props.siteId, props.mode])} {...props} />
}

function ScopedCommunityFeed({ siteId, mode, emptyMessage }: CommunityFeedProps) {
  const [entries, setEntries] = useState<FeedEntry[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const requestInFlight = useRef(false)

  const load = useCallback(
    async (nextCursor?: string) => {
      if (requestInFlight.current) return
      requestInFlight.current = true
      setLoading(true)
      setError('')
      try {
        const params = new URLSearchParams({ siteId, mode })
        if (nextCursor) params.set('cursor', nextCursor)
        const res = await fetch(`/api/community/feed?${params.toString()}`)
        if (!res.ok) throw new Error('feed unavailable')
        const page = (await res.json()) as FeedPage
        setEntries((prev) => (nextCursor ? [...prev, ...page.entries] : page.entries))
        setCursor(page.nextCursor)
      } catch {
        setError(nextCursor ? 'Older posts could not be loaded.' : 'The feed could not be loaded.')
      } finally {
        requestInFlight.current = false
        setLoading(false)
      }
    },
    [siteId, mode],
  )

  useEffect(() => {
    void load()
  }, [load])

  if (loading && entries.length === 0)
    return <p className="text-sm text-stone-600 dark:text-stone-400">Loading the newest posts…</p>
  if (error && entries.length === 0) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-stone-200 px-3 py-2 text-sm dark:border-stone-800"
        >
          Retry feed
        </button>
      </div>
    )
  }
  if (entries.length === 0) {
    return (
      <p className="text-sm text-stone-600 dark:text-stone-400" data-testid="feed-empty">
        {emptyMessage ??
          'Nothing new yet. When people you follow post, it shows up here — newest first.'}
      </p>
    )
  }

  return (
    <div className="space-y-3" data-testid="community-feed">
      {entries.map((entry) => (
        <article
          key={`${entry.kind}:${entry.id}`}
          className="rounded-lg border border-stone-200 dark:border-stone-800 p-4"
        >
          <header className="flex items-baseline justify-between gap-2">
            {entry.canonicalPath ? (
              <Link
                href={entry.canonicalPath}
                className="text-sm font-semibold text-stone-800 dark:text-stone-100 hover:underline"
              >
                {entry.discussionTitle ?? 'Post'}
              </Link>
            ) : (
              <span className="text-sm font-semibold text-stone-800 dark:text-stone-100">
                {entry.discussionTitle ?? 'Post'}
              </span>
            )}
            <time className="shrink-0 text-xs text-stone-500">
              {new Date(entry.createdAt).toLocaleString()}
            </time>
          </header>
          <p className="mt-1 text-sm text-stone-700 dark:text-stone-300">{entry.body}</p>
          <p className="mt-2 text-xs uppercase tracking-wide text-stone-400">
            {entry.kind === 'publication' ? 'Publication' : entry.source}
          </p>
        </article>
      ))}
      {error ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
      {cursor ? (
        <button
          type="button"
          onClick={() => void load(cursor)}
          disabled={loading}
          className="w-full rounded border border-stone-200 dark:border-stone-800 py-2 text-sm hover:bg-stone-50 dark:hover:bg-stone-900"
        >
          {loading
            ? 'Loading older posts…'
            : error
              ? 'Retry loading older posts'
              : 'Load older posts'}
        </button>
      ) : null}
    </div>
  )
}
