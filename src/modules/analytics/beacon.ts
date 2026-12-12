/**
 * The client-side bridge for conversion events that originate outside
 * the ConsentManager island (SITE-02 PX-10). Producers — the
 * interaction runtime's overlay actions, today — dispatch a typed
 * window event; they never fetch, because they do not (and must not)
 * know the visitor's consent state. The single forwarder is
 * ConsentManager, which listens only inside the same consent-gated
 * effect that sends page views: no current analytics consent, no
 * listener, no beacon. The collect endpoint re-checks consent
 * server-side regardless, so a hand-dispatched event records nothing
 * on its own.
 *
 * This module is the analytics domain's public surface for client
 * code: it carries no server imports and no identity material. The
 * server derives the subject identity from the signed consent cookie;
 * a beacon never carries a caller-supplied identifier.
 */
export const ANALYTICS_BEACON_EVENT = 'renegade:analytics-event'

/** Event types a client producer may offer through this bridge. */
export const BEACON_EVENT_TYPES = ['overlay_open', 'overlay_close', 'product_click'] as const
export type BeaconEventType = (typeof BEACON_EVENT_TYPES)[number]

export type AnalyticsBeaconDetail = Readonly<{
  eventType: BeaconEventType
  /** The block id (overlay steps) or product id (product steps) the event is about. */
  contentId?: string
}>

export const isBeaconDetail = (value: unknown): value is AnalyticsBeaconDetail => {
  if (!value || typeof value !== 'object') return false
  const detail = value as { eventType?: unknown; contentId?: unknown }
  if (
    typeof detail.eventType !== 'string' ||
    !(BEACON_EVENT_TYPES as readonly string[]).includes(detail.eventType)
  )
    return false
  if (
    detail.contentId !== undefined &&
    (typeof detail.contentId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(detail.contentId))
  )
    return false
  return true
}

/** Dispatch a conversion observation for the consent-gated forwarder. */
export function emitAnalyticsBeacon(detail: AnalyticsBeaconDetail): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(ANALYTICS_BEACON_EVENT, { detail }))
}
