'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { RefundOperations, type RefundOrder, type RefundRow } from './RefundOperations'
import { commerceStateLabel, operatorMoney, refundProviderMode } from './refund-display'
import { DonationReconciliationPanel } from './DonationReconciliationPanel'
import { LoyaltyRuleSettings } from './LoyaltyRuleSettings'

type Dashboard = {
  summary: {
    counts: Record<string, number>
    totalsMinorByCurrency: Record<string, Record<string, string>>
    oldestAgeMs: Record<string, number>
  }
  summaryScope: { sampled: boolean; rows: number; totalRows: number }
  health: Array<{
    providerKey: string
    mode?: string
    ready: boolean
    health: string
    reason?: string
  }>
  orders?: Array<
    RefundOrder & {
      receiptNumber: string | null
      createdAt: string
      auditEntries: string[]
    }
  >
  pendingActions: Array<{
    id: string
    state: string
    amountMinor: string
    currency: string
    createdAt: string
    safeActions: string[]
  }>
  refunds: RefundRow[]
  disputes: Array<{
    id: string
    state: string
    amountMinor: string
    currency: string
    deadlineAt: string | null
  }>
  webhookFailures: Array<{
    id: string
    state: string
    providerKey: string
    verifiedAt: string
    error: string | null
  }>
  reconciliationCases: Array<{
    id: string
    reason: string
    createdAt: string
    status: string
  }>
  disclaimer: string
}

export function CommerceOperations() {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retrying, setRetrying] = useState<string | null>(null)
  const load = async () => {
    try {
      const response = await fetch('/api/admin/commerce/dashboard', { cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) setError(body.error ?? 'Commerce operations are unavailable.')
      else {
        setError('')
        setData(body)
      }
    } catch {
      setError('Commerce records could not be refreshed. Check the connection and try again.')
    }
  }
  useEffect(() => {
    void load()
  }, [])
  if (error)
    return (
      <main>
        <h1>Commerce operations</h1>
        <p role="alert">{error}</p>
      </main>
    )
  if (!data)
    return (
      <main>
        <h1>Commerce operations</h1>
        <p role="status">Loading payment operations…</p>
      </main>
    )
  const states = Object.keys(data.summary.counts).sort()
  const recordUrl = (collection: string, id: string) =>
    `/admin/collections/${collection}/${encodeURIComponent(id)}`
  return (
    <main>
      <h1>Commerce operations</h1>
      <p>
        <Link href="/commerce/referrals">Referral attribution and commission drilldowns</Link>
      </p>
      {error && <p role="alert">{error} The records below are from the last successful check.</p>}
      {notice && <p role="status">{notice}</p>}
      <p>{data.disclaimer}</p>
      {data.summaryScope.sampled && (
        <p role="status">
          Payment summary covers the latest {data.summaryScope.rows} of{' '}
          {data.summaryScope.totalRows} attempts. Use the payment ledger for complete history.
        </p>
      )}
      <nav aria-label="Commerce work areas">
        <Link href="/admin/catalog">Catalog and readiness</Link>
        {' | '}
        <Link href="/admin/fulfillment">POD and fulfillment</Link>
        {' | '}
        <Link href="/admin/collections/orders">Orders and audit</Link>
        {' | '}
        <Link href="/admin/collections/subscriptions">Subscriptions and dunning</Link>
        {' | '}
        <Link href="/admin/collections/entitlements">Entitlements</Link>
        {' | '}
        <Link href="/admin/collections/donation-campaigns">Fundraising</Link>
      </nav>
      <LoyaltyRuleSettings />
      <button type="button" onClick={() => void load()}>
        Refresh server truth
      </button>
      <button
        type="button"
        onClick={async () => {
          try {
            const response = await fetch('/api/admin/commerce/reconcile', { method: 'POST' })
            const body = await response.json()
            setNotice(
              response.ok && body.queued
                ? 'Reconciliation queued for your authorized sites.'
                : (body.error ?? 'Reconciliation was not queued.'),
            )
            await load()
          } catch {
            setNotice(
              'Reconciliation could not be confirmed. Refresh server truth before trying again.',
            )
          }
        }}
      >
        Queue reconciliation
      </button>
      <button
        type="button"
        onClick={async () => {
          try {
            const response = await fetch('/api/admin/commerce/reconcile', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ kind: 'subscriptions' }),
            })
            const body = await response.json()
            setNotice(
              response.ok && body.queued
                ? 'Reconciliation queued for your authorized sites.'
                : (body.error ?? 'Reconciliation was not queued.'),
            )
            await load()
          } catch {
            setNotice(
              'Reconciliation could not be confirmed. Refresh server truth before trying again.',
            )
          }
        }}
      >
        Queue subscription reconciliation
      </button>
      <h2>Provider health</h2>
      <ul>
        {data.health.map((item) => (
          <li key={item.providerKey}>
            {item.providerKey}: {item.health} · {refundProviderMode(item.mode)}
            {item.reason ? ` — ${item.reason}` : ''}
          </li>
        ))}
      </ul>
      <h2>Payment state and age</h2>
      <table>
        <thead>
          <tr>
            <th>State</th>
            <th>Count</th>
            <th>Totals by currency</th>
            <th>Oldest age</th>
          </tr>
        </thead>
        <tbody>
          {states.map((state) => (
            <tr key={state}>
              <th>{commerceStateLabel(state)}</th>
              <td>{data.summary.counts[state]}</td>
              <td>
                {Object.entries(data.summary.totalsMinorByCurrency)
                  .filter(([, totals]) => totals[state] !== undefined)
                  .map(([currency, totals]) => operatorMoney(totals[state], currency))
                  .join(', ')}
              </td>
              <td>{Math.floor((data.summary.oldestAgeMs[state] ?? 0) / 60000)} min</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Needs attention</h2>
      {data.pendingActions.length ? (
        <ul>
          {data.pendingActions.map((item) => (
            <li key={item.id}>
              <Link href={recordUrl('payment-attempts', item.id)}>
                {commerceStateLabel(item.state)} payment
              </Link>
              : {operatorMoney(item.amountMinor, item.currency)}; opened {item.createdAt}; actions:{' '}
              {item.safeActions.join(', ') || 'inspect'}
            </li>
          ))}
        </ul>
      ) : (
        <p>No pending payment exceptions.</p>
      )}
      <h2>Orders and audit</h2>
      {(data.orders ?? []).length ? (
        <ul>
          {(data.orders ?? []).map((item) => (
            <li key={item.id}>
              <Link href={recordUrl('orders', item.id)}>{item.orderNumber}</Link>:{' '}
              {commerceStateLabel(item.state)}; {operatorMoney(item.amountMinor, item.currency)};
              receipt {item.receiptNumber ?? 'pending'}; audit:{' '}
              {item.auditEntries.join(' → ') || 'none'}
            </li>
          ))}
        </ul>
      ) : (
        <p>No recent orders.</p>
      )}
      <RefundOperations orders={data.orders ?? []} refunds={data.refunds} onRefresh={load} />
      <h2>Disputes</h2>
      <ul>
        {data.disputes.map((item) => (
          <li key={item.id}>
            <Link href={recordUrl('commerce-disputes', item.id)}>{item.state} dispute</Link>:{' '}
            {operatorMoney(item.amountMinor, item.currency)}; deadline{' '}
            {item.deadlineAt ?? 'not supplied'}
          </li>
        ))}
      </ul>
      {!data.disputes.length && <p>No recent disputes.</p>}
      <h2>Webhook and ordering gaps</h2>
      <ul>
        {data.webhookFailures.map((item) => (
          <li key={item.id}>
            <Link href={recordUrl('payment-webhook-events', item.id)}>{item.state} event</Link>:{' '}
            {item.providerKey}; verified {item.verifiedAt}; {item.error ?? 'inspect event'}
            {item.state === 'failed' && (
              <button
                type="button"
                disabled={retrying !== null}
                onClick={async () => {
                  setRetrying(item.id)
                  try {
                    const response = await fetch(
                      `/api/admin/commerce/webhooks/${encodeURIComponent(item.id)}/retry`,
                      { method: 'POST' },
                    )
                    const body = await response.json()
                    setNotice(
                      response.ok && body.queued
                        ? 'Verified event retry queued. Refresh to inspect the worker outcome.'
                        : (body.error ?? 'Event retry was not queued.'),
                    )
                    await load()
                  } catch {
                    setNotice(
                      'Event retry could not be confirmed. Refresh server truth before trying again.',
                    )
                  } finally {
                    setRetrying(null)
                  }
                }}
              >
                Retry verified payment event
              </button>
            )}
          </li>
        ))}
      </ul>
      {!data.webhookFailures.length && <p>No recent webhook failures or ordering gaps.</p>}
      <h2>Quarantined reconciliation cases</h2>
      <ul>
        {data.reconciliationCases.map((item) => (
          <li key={item.id}>
            <Link href={recordUrl('commerce-reconciliation-cases', item.id)}>
              {item.status} case
            </Link>
            : {item.reason}; opened {item.createdAt}
          </li>
        ))}
      </ul>
      {!data.reconciliationCases.length && <p>No quarantined cases.</p>}
      <DonationReconciliationPanel />
    </main>
  )
}
