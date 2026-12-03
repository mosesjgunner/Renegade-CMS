'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { PollView } from '../polls'

function csrfHeader(): Record<string, string> {
  const token = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

interface PollCardProps {
  siteId: string
  postId: string
  /** The signed-in member authored this post and may attach a poll. */
  canCreate?: boolean
}

/**
 * RC4-05: native poll attached to a discussion post. Renders the
 * poll when one exists (vote / change vote until close, results
 * with percentages); offers the author a compact create form when
 * none does.
 */
export function PollCard({ siteId, postId, canCreate = false }: PollCardProps) {
  const [poll, setPoll] = useState<PollView | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<string[]>(['', ''])
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/community/polls?siteId=${encodeURIComponent(siteId)}&postId=${encodeURIComponent(postId)}`,
      )
      if (res.ok) {
        const data = (await res.json()) as { poll: PollView | null }
        setPoll(data.poll)
      }
    } catch {
      // Polls are an enhancement; the post renders without them.
    } finally {
      setLoaded(true)
    }
  }, [siteId, postId])

  useEffect(() => {
    void load()
  }, [load])

  async function vote(optionId: string) {
    if (!poll || busy || poll.closed) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/community/polls/vote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({ siteId, pollId: poll.id, optionId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Vote failed')
      setPoll(data as PollView)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vote failed')
    } finally {
      setBusy(false)
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/community/polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({
          siteId,
          postId,
          question: question.trim(),
          options: options.map((o) => o.trim()).filter(Boolean),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Could not create poll')
      setPoll(data as PollView)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create poll')
    } finally {
      setBusy(false)
    }
  }

  if (!loaded) return null

  if (!poll) {
    if (!canCreate) return null
    return (
      <form
        onSubmit={create}
        className="mt-3 space-y-2 rounded-lg border border-stone-200 dark:border-stone-800 p-3"
        data-testid="poll-create"
      >
        <p className="text-xs font-semibold text-stone-600 dark:text-stone-300">Add a poll</p>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask a question…"
          maxLength={300}
          className="w-full px-2 py-1.5 text-sm rounded border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900"
        />
        {options.map((option, i) => (
          <input
            key={i}
            value={option}
            onChange={(e) =>
              setOptions((prev) => prev.map((o, j) => (j === i ? e.target.value : o)))
            }
            placeholder={`Option ${i + 1}`}
            maxLength={120}
            className="w-full px-2 py-1.5 text-sm rounded border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900"
          />
        ))}
        {options.length < 6 ? (
          <button
            type="button"
            onClick={() => setOptions((prev) => [...prev, ''])}
            className="text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200"
          >
            + Add option
          </button>
        ) : null}
        {error ? <p className="text-xs text-red-600">{error}</p> : null}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy || !question.trim() || options.filter((o) => o.trim()).length < 2}
            className="px-3 py-1.5 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700 disabled:opacity-50"
          >
            Create poll
          </button>
        </div>
      </form>
    )
  }

  return (
    <div
      className="mt-3 space-y-2 rounded-lg border border-stone-200 dark:border-stone-800 p-3"
      data-testid="poll-card"
    >
      <p className="text-sm font-semibold text-stone-800 dark:text-stone-100">{poll.question}</p>
      <div className="space-y-1.5">
        {poll.options.map((option) => {
          const mine = poll.viewerOptionId === option.id
          return (
            <button
              key={option.id}
              type="button"
              disabled={busy || poll.closed}
              onClick={() => void vote(option.id)}
              aria-pressed={mine}
              className={`relative w-full overflow-hidden rounded border px-3 py-2 text-left text-sm transition-colors ${
                mine
                  ? 'border-red-400 dark:border-red-600 font-semibold'
                  : 'border-stone-200 dark:border-stone-800 hover:bg-stone-50 dark:hover:bg-stone-900'
              }`}
            >
              <span
                aria-hidden
                className="absolute inset-y-0 left-0 bg-red-100 dark:bg-red-950/60"
                style={{ width: `${option.percentage}%` }}
              />
              <span className="relative flex items-center justify-between gap-2">
                <span>{option.label}</span>
                <span className="text-xs text-stone-500">
                  {option.votes} · {option.percentage}%
                </span>
              </span>
            </button>
          )
        })}
      </div>
      <p className="text-xs text-stone-500">
        {poll.totalVotes} vote{poll.totalVotes === 1 ? '' : 's'}
        {poll.closed
          ? ' · Closed'
          : poll.closesAt
            ? ` · Closes ${new Date(poll.closesAt).toLocaleString()}`
            : ''}
      </p>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  )
}
