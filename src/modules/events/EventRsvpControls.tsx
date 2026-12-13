'use client'

import Link from 'next/link'
import { useState } from 'react'

/**
 * V1-16 INV-02 controls leg (UX2-05): the member-facing RSVP controls
 * for the existing `/api/events/[id]/rsvp` route. Before this component
 * the route had no production caller — the public event page only
 * linked to an external registration URL. A 401 is a signed-out gate,
 * so it offers the sign-in next action instead of a text-only dead end.
 */
type RsvpStatus = 'confirmed' | 'waitlisted' | 'cancelled'

const csrfHeaders = () => {
  const token = document.cookie
    .split('; ')
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return {
    'content-type': 'application/json',
    'x-member-csrf': token ? decodeURIComponent(token) : '',
  }
}

export function EventRsvpControls({ eventId }: { eventId: string }) {
  const [status, setStatus] = useState<RsvpStatus | null>(null)
  const [message, setMessage] = useState('')
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [busy, setBusy] = useState(false)

  async function act(method: 'POST' | 'DELETE') {
    setBusy(true)
    setMessage('')
    setNeedsSignIn(false)
    try {
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/rsvp`, {
        method,
        headers: csrfHeaders(),
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      })
      const data = (await response.json().catch(() => ({}))) as {
        error?: string
        rsvp?: { status: RsvpStatus }
        cancelled?: { status: RsvpStatus }
      }
      if (response.status === 401) {
        setNeedsSignIn(true)
        setMessage('Sign in to RSVP to this event.')
        return
      }
      if (!response.ok) throw new Error(data.error || 'RSVP request failed.')
      if (method === 'POST') {
        setStatus(data.rsvp?.status ?? null)
        setMessage(
          data.rsvp?.status === 'waitlisted'
            ? 'You are on the waitlist for this event.'
            : 'You are registered for this event.',
        )
      } else {
        setStatus(null)
        setMessage('Your RSVP has been cancelled.')
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'RSVP request failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {status === 'confirmed' || status === 'waitlisted' ? (
        <button type="button" disabled={busy} onClick={() => void act('DELETE')}>
          Cancel RSVP
        </button>
      ) : (
        <button type="button" disabled={busy} onClick={() => void act('POST')}>
          RSVP
        </button>
      )}
      {message && <p role="status">{message}</p>}
      {needsSignIn && (
        <p>
          <Link className="underline" href="/login?reason=signin-required">
            Sign in
          </Link>{' '}
          to RSVP.
        </p>
      )}
    </div>
  )
}
