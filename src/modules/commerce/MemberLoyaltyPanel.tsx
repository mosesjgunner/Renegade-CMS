'use client'

import { useEffect, useState } from 'react'
import type { MemberLoyaltyView } from './member-loyalty'

const labels = { earned: 'Earned', redeemed: 'Redeemed', adjusted: 'Adjusted' }

export function MemberLoyaltyPanel() {
  const [points, setPoints] = useState<MemberLoyaltyView | null>(null)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch('/api/commerce/loyalty', {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (response.status === 401) return
        if (!response.ok) throw new Error('Points could not be loaded.')
        const body = await response.json()
        if (!controller.signal.aborted) {
          setPoints(body.loyalty)
          setError(false)
        }
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    })()
    return () => controller.abort()
  }, [reload])

  if (error)
    return (
      <section aria-label="Loyalty points" className="mt-8 rounded border p-4">
        <p role="status">Your points could not be loaded.</p>
        <button type="button" onClick={() => setReload((current) => current + 1)}>
          Try again
        </button>
      </section>
    )
  if (!points) return null
  const format = (value: string) => new Intl.NumberFormat().format(BigInt(value))
  return (
    <section id="loyalty" aria-labelledby="loyalty-title" className="mt-8 rounded border p-4">
      <h2 id="loyalty-title" className="text-xl font-semibold">
        Loyalty points
      </h2>
      <dl className="my-3">
        <dt>Available</dt>
        <dd>{format(points.available)} points</dd>
        <dt>Reserved for checkout</dt>
        <dd>{format(points.reserved)} points</dd>
      </dl>
      <h3>Recent points activity</h3>
      {points.history.length ? (
        <ul>
          {points.history.map((entry, index) => (
            <li key={`${entry.at}:${entry.kind}:${index}`}>
              {labels[entry.kind]}: {format(entry.units)} points{' '}
              <time dateTime={entry.at}>{new Date(entry.at).toLocaleDateString()}</time>
            </li>
          ))}
        </ul>
      ) : (
        <p>No points activity yet.</p>
      )}
    </section>
  )
}
