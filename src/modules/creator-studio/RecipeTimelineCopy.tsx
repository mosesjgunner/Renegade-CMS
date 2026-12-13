'use client'

import Link from 'next/link'
import { useState } from 'react'
import { captureRequest } from './capture-sync'

export function RecipeTimelineCopy({
  id,
  revision,
  disabled,
  buttonClass,
}: {
  id: string
  revision: number
  disabled: boolean
  buttonClass: string
}) {
  const [copy, setCopy] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function convert() {
    if (pending || disabled) return
    setPending(true)
    setError('')
    try {
      const result = await captureRequest<{ id: string }>(
        '/api/creator-studio/media-edits?format=video-project-v2&id=' + encodeURIComponent(id),
        'POST',
        { action: 'convert-still-recipe', revision },
      )
      setCopy(result.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the timeline copy.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section
      aria-label="Timeline copy"
      className="space-y-2 rounded-lg border border-current/20 p-4"
    >
      <h2 className="font-semibold">Try the timeline editor with a copy</h2>
      <p className="text-sm">
        This creates a separate private copy with its undo history. Your original stays in this
        editor. Only short, plain still-image projects can be copied right now.
      </p>
      {copy ? (
        <Link
          href={'/studio/media-edit?format=video-project-v2&project=' + encodeURIComponent(copy)}
          className="underline"
          prefetch={false}
        >
          Open timeline copy
        </Link>
      ) : (
        <button
          type="button"
          className={buttonClass}
          disabled={disabled || pending}
          onClick={() => void convert()}
        >
          {pending ? 'Creating timeline copy…' : 'Create timeline copy'}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
