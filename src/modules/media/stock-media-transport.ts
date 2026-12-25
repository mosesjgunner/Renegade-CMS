import { createHmac } from 'node:crypto'
import type { Lookup } from '../core/external-boundary'

/** The native path deliberately supplies neither injected fetch nor DNS.
 * safeFetch then uses its validated socket resolver, not a second DNS lookup
 * outside the guard. Injected pairs are for trusted local proof only. */
export type StockMediaTransport =
  | { keySecret: string; liveAuthorized: true; fetcher?: never; resolve?: never }
  | { keySecret: string; liveAuthorized?: never; fetcher: typeof fetch; resolve: Lookup }

export function validStockMediaTransport(transport: StockMediaTransport) {
  return (
    transport.keySecret.length >= 32 &&
    (transport.liveAuthorized === true
      ? transport.fetcher === undefined && transport.resolve === undefined
      : typeof transport.fetcher === 'function' && typeof transport.resolve === 'function')
  )
}

/** Installation-owned opt-in. Never read request fields, automatically enable
 * a provider, or use provider keys to derive signing/cache keys. */
export function stockMediaTransport(
  env: Record<string, string | undefined> = process.env,
): StockMediaTransport | null {
  if (
    env.STOCK_MEDIA_PROVIDER_REQUESTS !== 'enabled' ||
    !env.PAYLOAD_SECRET ||
    env.PAYLOAD_SECRET.length < 32
  )
    return null
  return {
    liveAuthorized: true,
    keySecret: createHmac('sha256', env.PAYLOAD_SECRET)
      .update('renegade-stock-media:v1')
      .digest('hex'),
  }
}
