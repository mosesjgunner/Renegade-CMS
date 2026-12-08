'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import {
  commerceStateLabel,
  operatorMoney,
  operatorRefundMinor,
  refundCurrencyDigits,
  refundProviderMode,
} from './refund-display'

export type RefundOrder = {
  id: string
  orderNumber: string
  siteName?: string | null
  state: string
  amountMinor: string
  currency: string
}
export type RefundRow = {
  id: string
  orderId: string
  orderNumber?: string | null
  siteName?: string | null
  state: string
  amountMinor: string
  currency: string
  kind?: string
  canApprove?: boolean
  needsLocalReconciliation?: boolean
  providerMode?: string | null
  providerKey?: string | null
}
type Quote = {
  reviewToken: string
  providerMode: string
  providerKey: string
  currency: string
  preview: {
    requestedAmountMinor: string
    refundableBeforeMinor: string
    remainingAfterMinor: string
    outcome: 'full' | 'partial'
    requiresSecondApproval: boolean
  }
}
type Request = { action: 'request'; order: RefundOrder; quote: Quote; reason: string }
type Review = Request | { action: 'approve' | 'reconcile'; refund: RefundRow }
type RefundReply = {
  error?: string
  refund?: {
    id: string
    state: string
    providerEvidence?: { localReconciliationRequired?: boolean }
  } | null
  reconcileRequired?: boolean
  replay?: boolean
}

export function RefundOperations({
  orders,
  refunds,
  onRefresh,
}: {
  orders: RefundOrder[]
  refunds: RefundRow[]
  onRefresh: () => Promise<void>
}) {
  const [orderId, setOrderId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [unconfirmed, setUnconfirmed] = useState<Request | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const result = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!review) return
    const previous = document.activeElement
    const element = dialog.current
    element?.showModal()
    cancel.current?.focus()
    return () => {
      if (element?.open) element.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [review])

  const order = orders.find((item) => item.id === orderId)
  const eligible = orders.filter((item) =>
    ['paid', 'fulfilling', 'fulfilled', 'exception'].includes(item.state),
  )
  const post = (body: object) =>
    fetch('/api/admin/commerce/refunds', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  function report(receipt: RefundReply) {
    switch (receipt.refund?.state) {
      case 'awaiting-approval':
        setNotice(
          'Refund requested. No refund has been sent; a different operator must approve it.',
        )
        break
      case 'succeeded':
        setNotice(
          receipt.reconcileRequired || receipt.refund.providerEvidence?.localReconciliationRequired
            ? 'The provider confirmed the refund. Local order or receipt updates still need reconciliation.'
            : 'Refund confirmed by the configured provider. This is not confirmation that the customer received their receipt.',
        )
        break
      case 'unknown':
        setError(
          'Refund outcome unknown. Do not submit another refund. Verify the provider evidence and refresh the ledger.',
        )
        break
      case 'failed':
        setError('The recorded refund failed. Review the ledger before taking further action.')
        break
      default:
        setNotice('The refund is not confirmed. Refresh the ledger before taking further action.')
    }
  }

  async function preview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!order || locked.current || unconfirmed) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const amountMinor = operatorRefundMinor(amount, order.currency)
      if (!reason.trim()) throw new Error('Enter the reason to record in the audit log.')
      const response = await post({
        action: 'preview',
        orderId: order.id,
        amountMinor,
        reason: reason.trim(),
      })
      const quote = await response.json()
      if (!response.ok || !quote.reviewToken)
        throw new Error(quote.error || 'The refund could not be previewed.')
      if (quote.currency !== order.currency)
        throw new Error('The order currency changed. Refresh before refunding.')
      setReview({ action: 'request', order, quote, reason: reason.trim() })
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not preview the refund.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function submit(confirmed: Review) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    setReview(null)
    try {
      const response = await post(
        confirmed.action === 'request'
          ? {
              action: 'request',
              orderId: confirmed.order.id,
              amountMinor: confirmed.quote.preview.requestedAmountMinor,
              reason: confirmed.reason,
              reviewToken: confirmed.quote.reviewToken,
            }
          : { action: confirmed.action, refundId: confirmed.refund.id },
      )
      const receipt: RefundReply = await response.json()
      if (!response.ok && !receipt.refund) {
        if (response.status >= 500) throw new Error('Refund response unavailable.')
        setError(receipt.error || 'No action was confirmed.')
      } else if (receipt.refund) {
        report(receipt)
        if (confirmed.action === 'request') {
          setAmount('')
          setReason('')
        }
      } else throw new Error('No refund receipt was returned.')
    } catch {
      if (confirmed.action === 'request') setUnconfirmed(confirmed)
      setError(
        'No response confirmed the action. Check the existing request or refresh the ledger; do not submit it again.',
      )
    } finally {
      await onRefresh().catch(() => undefined)
      locked.current = false
      setBusy(false)
      result.current?.focus()
    }
  }

  async function checkRequest() {
    if (!unconfirmed || locked.current) return
    locked.current = true
    setBusy(true)
    try {
      const response = await post({
        action: 'check',
        orderId: unconfirmed.order.id,
        reviewToken: unconfirmed.quote.reviewToken,
      })
      if (!response.ok) throw new Error()
      const receipt: RefundReply = await response.json()
      setError('')
      setNotice('')
      if (receipt.refund) report(receipt)
      else
        setNotice(
          'No refund was recorded for that confirmation. Review the order before starting again.',
        )
      setUnconfirmed(null)
      await onRefresh().catch(() => undefined)
    } catch {
      setError('The recorded request could not be checked. Do not create a replacement refund.')
    } finally {
      locked.current = false
      setBusy(false)
      result.current?.focus()
    }
  }

  const quote = review?.action === 'request' ? review.quote : null
  return (
    <section aria-labelledby="refund-operations-heading">
      <h2 id="refund-operations-heading">Refunds</h2>
      <div tabIndex={-1} ref={result}>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      {unconfirmed && (
        <button type="button" disabled={busy} onClick={() => void checkRequest()}>
          Check this refund request
        </button>
      )}
      {eligible.length ? (
        <form onSubmit={preview} style={{ maxWidth: '42rem', display: 'grid', gap: 8 }}>
          <fieldset disabled={busy || Boolean(unconfirmed)}>
            <legend>Request a refund on a recent order</legend>
            <label>
              Order{' '}
              <select
                value={orderId}
                required
                onChange={(event) => {
                  setOrderId(event.target.value)
                  setAmount('')
                }}
              >
                <option value="">Choose an order</option>
                {eligible.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.orderNumber} · {item.siteName ?? 'Authorized site'} ·{' '}
                    {operatorMoney(item.amountMinor, item.currency)}
                  </option>
                ))}
              </select>
            </label>
            {order && (
              <>
                <p>
                  {commerceStateLabel(order.state)}. The server checks the remaining balance when
                  you preview.
                </p>
                <label>
                  Refund amount ({order.currency}){' '}
                  <input
                    required
                    inputMode={refundCurrencyDigits(order.currency) ? 'decimal' : 'numeric'}
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    maxLength={32}
                  />
                </label>
                <label>
                  Reason for the audit log{' '}
                  <textarea
                    required
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <button type="submit">Preview refund</button>
              </>
            )}
          </fieldset>
        </form>
      ) : (
        <p>No recent orders with a potentially refundable status.</p>
      )}
      <ul>
        {refunds.map((row) => (
          <li key={row.id}>
            <Link href={`/admin/collections/commerce-refunds/${encodeURIComponent(row.id)}`}>
              {commerceStateLabel(row.state)} refund
            </Link>
            {' · '}
            {operatorMoney(row.amountMinor, row.currency)}
            {row.orderNumber && ` · ${row.orderNumber}`}
            {row.siteName && ` · ${row.siteName}`}
            {row.state === 'unknown' && (
              <p>Do not retry. Verify the existing refund with the provider first.</p>
            )}
            {row.state === 'awaiting-approval' &&
              (row.canApprove ? (
                <button
                  type="button"
                  disabled={busy || Boolean(unconfirmed)}
                  onClick={() => setReview({ action: 'approve', refund: row })}
                >
                  Review second approval
                </button>
              ) : (
                <p>The requester cannot approve this refund.</p>
              ))}
            {row.needsLocalReconciliation && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setReview({ action: 'reconcile', refund: row })}
              >
                Review local reconciliation
              </button>
            )}
          </li>
        ))}
      </ul>
      {!refunds.length && <p>No recent refunds.</p>}
      {review && (
        <dialog
          ref={dialog}
          aria-labelledby="refund-confirmation-title"
          onCancel={(event) => {
            event.preventDefault()
            setReview(null)
          }}
          style={{ maxWidth: 'min(36rem, calc(100vw - 2rem))', padding: '1.5rem' }}
        >
          <h3 id="refund-confirmation-title">
            {review.action === 'request'
              ? 'Confirm refund request'
              : review.action === 'approve'
                ? 'Confirm second approval'
                : 'Confirm local reconciliation'}
          </h3>
          {review.action === 'request' && quote ? (
            <>
              <p>
                {review.order.orderNumber} · {review.order.siteName ?? 'Authorized site'}
              </p>
              <dl>
                <dt>Refund amount</dt>
                <dd>{operatorMoney(quote.preview.requestedAmountMinor, quote.currency)}</dd>
                <dt>Remaining refundable after success</dt>
                <dd>{operatorMoney(quote.preview.remainingAfterMinor, quote.currency)}</dd>
                <dt>Payment provider</dt>
                <dd>
                  {quote.providerKey} · {refundProviderMode(quote.providerMode)}
                </dd>
                <dt>Reason for the audit log</dt>
                <dd>{review.reason}</dd>
              </dl>
              <p>
                {quote.preview.requiresSecondApproval
                  ? 'This records the request only. A second operator must approve it.'
                  : 'This submits the refund to the original payment provider. It cannot be undone here.'}
              </p>
              <p>
                {quote.preview.outcome === 'full'
                  ? 'After confirmation, a full refund can revoke digital access.'
                  : 'This partial refund retains digital access.'}{' '}
                Physical returns and fulfillment require separate review.
              </p>
            </>
          ) : (
            review.action !== 'request' && (
              <>
                <p>
                  {review.refund.orderNumber ?? 'Order record'} ·{' '}
                  {review.refund.siteName ?? 'Authorized site'}
                </p>
                <p>
                  {operatorMoney(review.refund.amountMinor, review.refund.currency)} ·{' '}
                  {refundProviderMode(review.refund.providerMode ?? undefined)}
                </p>
                <p>
                  {review.action === 'approve'
                    ? 'Approving sends the refund to the provider. It cannot be undone here. A full refund can revoke digital access.'
                    : 'This repairs local order, access and receipt records for an already confirmed refund. It does not request another provider refund.'}
                </p>
              </>
            )
          )}
          <button ref={cancel} type="button" onClick={() => setReview(null)}>
            Cancel
          </button>{' '}
          <button type="button" disabled={busy} onClick={() => void submit(review)}>
            {review.action === 'request'
              ? quote?.preview.requiresSecondApproval
                ? 'Request second approval'
                : 'Submit refund'
              : review.action === 'approve'
                ? 'Approve and submit refund'
                : 'Reconcile local records'}
          </button>
        </dialog>
      )}
    </section>
  )
}
