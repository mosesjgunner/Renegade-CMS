'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { LeaderboardEntry, LeaderboardWindow } from '../xp'

const WINDOWS: { key: LeaderboardWindow; label: string }[] = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'all', label: 'All time' },
]

/** RC4-05: XP leaderboard with 7/30/all-time windows. */
export function Leaderboard({ siteId }: { siteId: string }) {
  const [window, setWindow] = useState<LeaderboardWindow>('all')
  const [entries, setEntries] = useState<LeaderboardEntry[]>([])
  const [hidden, setHidden] = useState(false)

  const load = useCallback(
    async (w: LeaderboardWindow) => {
      try {
        const res = await fetch(
          `/api/community/xp/leaderboard?siteId=${encodeURIComponent(siteId)}&window=${w}`,
        )
        if (res.status === 403) {
          setHidden(true)
          return
        }
        if (!res.ok) return
        const data = (await res.json()) as { entries: LeaderboardEntry[] }
        setEntries(data.entries ?? [])
      } catch {
        // The board is an enhancement; the page renders without it.
      }
    },
    [siteId],
  )

  useEffect(() => {
    void load(window)
  }, [load, window])

  if (hidden) return null

  return (
    <section aria-label="Leaderboard" data-testid="leaderboard">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Leaderboard</h2>
        <div className="ml-auto flex gap-1">
          {WINDOWS.map((w) => (
            <button
              key={w.key}
              type="button"
              onClick={() => setWindow(w.key)}
              aria-pressed={window === w.key}
              className={`px-2 py-1 text-xs rounded-full border ${
                window === w.key
                  ? 'border-red-400 bg-red-50 dark:bg-red-950/50 font-semibold'
                  : 'border-stone-200 dark:border-stone-800'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
          No points yet in this window.
        </p>
      ) : (
        <ol className="mt-2 space-y-1">
          {entries.map((entry) => (
            <li
              key={entry.memberId}
              className="flex items-center justify-between rounded border border-stone-200 dark:border-stone-800 px-3 py-1.5 text-sm"
            >
              <span>
                <span className="mr-2 font-semibold">#{entry.rank}</span>
                <span className="text-stone-500">{entry.memberId.slice(0, 8)}…</span>
              </span>
              <span className="font-medium">{entry.points} pts</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
