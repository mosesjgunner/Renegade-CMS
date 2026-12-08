/** A datetime-local field may intentionally represent UTC instead of the browser's zone. */
export function parseUtcSchedule(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const date = new Date(`${value}:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== value) return null
  return date.toISOString()
}

export function formatUtcSchedule(value: string) {
  return (
    new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date(value)) + ' UTC'
  )
}

export function socialDispatchReceipt(result?: {
  skipped?: boolean
  reason?: string
  status?: string
}) {
  if (!result) return 'No dispatch result was returned. Check the queue before retrying.'
  if (result.skipped) {
    if (result.reason === 'not-due')
      return 'Not dispatched. This post is not due yet and remains scheduled.'
    if (result.status === 'unknown')
      return 'Not dispatched. Reconcile the unknown outcome before retrying.'
    if (result.reason === 'not-retryable')
      return 'Not retried. The queue item is not eligible for retry.'
    return 'No dispatch took place. Check the queue item before retrying.'
  }
  if (result.status === 'published')
    return 'A publication receipt was recorded. Check the queue item for the destination and receipt type.'
  if (result.status === 'failed')
    return 'Dispatch failed. Check the recorded reason before retrying.'
  if (result.status === 'unknown') return 'Dispatch outcome unknown. Reconcile before retrying.'
  return 'No publication was confirmed. Check the queue item for its current status.'
}

export type AudienceTransport = {
  provider: string
  mode: 'disabled' | 'sink' | 'live'
  from: string
}
export const audienceTransportLabel = (transport: AudienceTransport | null) =>
  transport?.mode === 'sink'
    ? 'Local test sink (no external mail)'
    : transport?.mode === 'live'
      ? `Live provider (${transport.provider}); delivery not verified`
      : transport?.mode === 'disabled'
        ? 'Disabled; no mail will be sent'
        : 'Delivery configuration unavailable'
