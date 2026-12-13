'use client'

import { useEffect, useState } from 'react'

/**
 * V1-16 INV-02 roster leg (UX2-05): the authorized operator roster for
 * an event, read from the GET leg of `/api/events/[id]/rsvp`. The
 * server enforces the operator grant; anyone without it (including
 * ordinary members and signed-out visitors) gets a 401/403 and this
 * component renders nothing — the roster is never leaked client-side.
 */
type RosterEntry = {
  id: string
  memberId: string
  status: 'confirmed' | 'waitlisted' | 'cancelled'
  createdAt: string
}

export function EventRsvpRoster({ eventId }: { eventId: string }) {
  const [roster, setRoster] = useState<RosterEntry[] | null>(null)

  useEffect(() => {
    let active = true
    void fetch(`/api/events/${encodeURIComponent(eventId)}/rsvp`, { cache: 'no-store' })
      .then(async (response) => {
        if (!active || !response.ok) return
        const data = (await response.json()) as { rsvps?: RosterEntry[] }
        if (active && Array.isArray(data.rsvps)) setRoster(data.rsvps)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [eventId])

  if (!roster) return null
  const activeEntries = roster.filter((entry) => entry.status !== 'cancelled')
  return (
    <section aria-label="Event RSVP roster" className="space-y-2">
      <h3>RSVP roster</h3>
      {activeEntries.length === 0 ? (
        <p>No RSVPs yet.</p>
      ) : (
        <ul>
          {activeEntries.map((entry) => (
            <li key={entry.id}>
              Member {entry.memberId} — {entry.status}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
