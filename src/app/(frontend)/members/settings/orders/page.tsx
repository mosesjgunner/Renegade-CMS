'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { formatMinorMoney } from '@/modules/commerce/catalog'

type MemberOrder = {
  id: string
  orderNumber: string
  state: string
  amountMinor: string
  currency: string
  createdAt: string
  receiptNumber: string | null
  sessionId: string
  itemCount: number
}

type OrdersState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'load-failed' }
  | { kind: 'loaded'; orders: MemberOrder[] }

export default function MemberOrdersPage() {
  const [state, setState] = useState<OrdersState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    void fetch('/api/commerce/orders')
      .then(async (response) => {
        if (cancelled) return
        // UXF-042/UXF-050: a signed-out visitor gets a sign-in prompt,
        // never the signed-in empty state ("No orders yet.") — that
        // list would claim an account state the visitor does not have.
        if (response.status === 401) return setState({ kind: 'signed-out' })
        if (!response.ok) return setState({ kind: 'load-failed' })
        const data = await response.json()
        if (!cancelled) setState({ kind: 'loaded', orders: data.orders ?? [] })
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'load-failed' })
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  return (
    <main className="max-w-3xl mx-auto p-8 space-y-6">
      <h1 className="text-3xl font-black">Your orders</h1>
      {state.kind === 'loading' ? <p role="status">Loading your orders…</p> : null}
      {state.kind === 'signed-out' ? (
        <div className="p-8 rounded-xl border border-stone-200 bg-stone-50 dark:border-stone-800 dark:bg-stone-900 text-center">
          <p className="text-base text-stone-700 dark:text-stone-300">
            Sign in to see your orders. Your order history is only visible to you while you are
            signed in.
          </p>
          <div className="mt-5">
            <Link
              href="/member-auth"
              className="inline-block px-5 py-2.5 rounded-lg bg-stone-900 text-white font-medium hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white transition"
            >
              Sign in or create account &rarr;
            </Link>
          </div>
        </div>
      ) : null}
      {state.kind === 'load-failed' ? (
        <div>
          <p role="alert">Your orders could not be loaded.</p>
          <button type="button" className="btn mt-3" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : null}
      {state.kind === 'loaded' && state.orders.length === 0 ? (
        <p>
          No orders yet.{' '}
          <Link href="/store" className="underline font-semibold">
            Browse the store →
          </Link>
        </p>
      ) : null}
      {state.kind === 'loaded' && state.orders.length > 0 ? (
        <ul className="space-y-3">
          {state.orders.map((order) => (
            <li key={order.id} className="rounded border p-4 flex justify-between gap-4">
              <div>
                <p className="font-bold">
                  <Link
                    className="underline"
                    href={`/checkout/return?session=${encodeURIComponent(order.sessionId)}`}
                  >
                    Order {order.orderNumber}
                  </Link>
                </p>
                <p className="text-sm text-muted-foreground">
                  {new Date(order.createdAt).toLocaleDateString()} · {order.itemCount}{' '}
                  {order.itemCount === 1 ? 'item' : 'items'} · {order.state}
                  {order.receiptNumber ? ` · Receipt ${order.receiptNumber}` : ''}
                </p>
              </div>
              <p className="font-semibold">{formatMinorMoney(order.amountMinor, order.currency)}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  )
}
