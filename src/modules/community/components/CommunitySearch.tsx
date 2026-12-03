'use client'

import Link from 'next/link'
import React, { useState } from 'react'

import type { CommunitySearchHit } from '../discussion-operations'

/**
 * RC4-05: full-text community search box. Searches post bodies and
 * thread titles; the server only ever returns public, published,
 * moderation-clear content.
 */
export function CommunitySearch({ siteId }: { siteId: string }) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<CommunitySearchHit[] | null>(null)
  const [busy, setBusy] = useState(false)

  async function search(e: React.FormEvent) {
    e.preventDefault()
    if (!query.trim()) return
    setBusy(true)
    try {
      const res = await fetch(
        `/api/community/search?siteId=${encodeURIComponent(siteId)}&q=${encodeURIComponent(query.trim())}`,
      )
      if (res.ok) {
        const data = (await res.json()) as { hits: CommunitySearchHit[] }
        setHits(data.hits ?? [])
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Search the community" data-testid="community-search">
      <form onSubmit={search} className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search posts and threads…"
          aria-label="Search posts and threads"
          className="min-w-0 flex-1 rounded border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={busy || !query.trim()}
          className="px-3 py-2 bg-red-600 text-white rounded text-sm font-medium hover:bg-red-700 disabled:opacity-50"
        >
          Search
        </button>
      </form>
      {hits !== null ? (
        hits.length === 0 ? (
          <p className="mt-2 text-sm text-stone-500">No public posts match that search.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {hits.map((hit) => (
              <li
                key={hit.postId}
                className="rounded border border-stone-200 dark:border-stone-800 p-3"
              >
                <Link href={hit.canonicalPath} className="text-sm font-semibold hover:underline">
                  {hit.discussionTitle}
                </Link>
                <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">{hit.excerpt}</p>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </section>
  )
}
