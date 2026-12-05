import { createHash } from 'node:crypto'

/**
 * RC4-10 Marketplace contracts (#52).
 *
 * The Market shape is the owner's ruling (Nov 22–23, 2026): free for
 * hosted sites (a buyer-traffic funnel); self-hosted submissions pay
 * $0.50 + 2% per transaction; discovery is local-centric (nearest shops
 * first, USPS shipping); shops stock by affiliate storefront, any
 * dropshipping API, or their own inventory. Checkout is always the
 * seller's own — Renegade never holds seller funds (no custody), so
 * the market fee is a recorded receivable against the seller, never a
 * withholding from money in flight.
 */

export type MarketHostingMode = 'hosted' | 'self-hosted'
export type MarketStockingMode = 'own-inventory' | 'affiliate' | 'dropship'
export type MarketSellerStatus = 'pending' | 'active' | 'suspended'
export type MarketListingStatus = 'listed' | 'delisted' | 'taken-down'
export type MarketFeeStatus = 'accrued' | 'reversed'
export type MarketFeeBasis = 'hosted-free' | 'flat-plus-percent'

/** $0.50 flat component of the self-hosted submission fee, in minor units. */
export const MARKET_FEE_FLAT_MINOR = 50n
/** 2% component of the self-hosted submission fee. */
export const MARKET_FEE_PERCENT_NUMERATOR = 2n
export const MARKET_FEE_PERCENT_DENOMINATOR = 100n

export type MarketFeeQuote = Readonly<{
  feeAmountMinor: string
  basis: MarketFeeBasis
  /** Human-readable, itemized explanation of the exact fee arithmetic. */
  explanation: string
}>

/**
 * The exact market fee for one transaction. Server-authoritative: the
 * only inputs are the seller's enrolled hosting mode and the persisted
 * order gross — never a client-supplied figure.
 *
 * Arithmetic (integer minor units, BigInt throughout): hosted → 0.
 * Self-hosted → 50 + round-half-up(gross × 2 / 100). The percent part
 * is floor((gross×2 + 50) / 100): adding half the divisor before the
 * floored division rounds halves up, exactly.
 */
export function computeMarketFee(input: {
  hostingMode: MarketHostingMode
  grossAmountMinor: string
}): MarketFeeQuote {
  if (!/^(0|[1-9][0-9]*)$/.test(input.grossAmountMinor))
    throw new Error('Market fee gross must be a non-negative integer minor unit.')
  const gross = BigInt(input.grossAmountMinor)
  if (input.hostingMode === 'hosted')
    return {
      feeAmountMinor: '0',
      basis: 'hosted-free',
      explanation: 'Hosted shop: the Market is free for hosted sites (buyer-traffic funnel).',
    }
  const percent = (gross * MARKET_FEE_PERCENT_NUMERATOR + 50n) / MARKET_FEE_PERCENT_DENOMINATOR
  const fee = MARKET_FEE_FLAT_MINOR + percent
  return {
    feeAmountMinor: fee.toString(),
    basis: 'flat-plus-percent',
    explanation:
      `Self-hosted submission fee: 50 minor flat + 2% of gross ${gross.toString()} ` +
      `(= ${percent.toString()}, rounded half-up) = ${fee.toString()} minor. ` +
      'Recorded as a receivable against the seller; never withheld from funds in flight.',
  }
}

export type CatalogItem = Readonly<{
  externalRef: string
  title: string
  priceAmountMinor: string
  currency: string
  stockingMode: MarketStockingMode
}>

const STOCKING_MODES: readonly string[] = ['own-inventory', 'affiliate', 'dropship']

export function assertCatalogItem(value: unknown, index: number): CatalogItem {
  const item = value as Record<string, unknown> | null
  if (!item || typeof item !== 'object') throw new Error(`Catalog item ${index} is not an object.`)
  const externalRef = String(item.externalRef ?? '').trim()
  const title = String(item.title ?? '').trim()
  const priceAmountMinor = String(item.priceAmountMinor ?? '')
  const currency = String(item.currency ?? '')
  const stockingMode = String(item.stockingMode ?? '')
  if (!externalRef) throw new Error(`Catalog item ${index} has no externalRef.`)
  if (!title) throw new Error(`Catalog item ${index} (${externalRef}) has no title.`)
  if (!/^(0|[1-9][0-9]*)$/.test(priceAmountMinor))
    throw new Error(`Catalog item ${index} (${externalRef}) has an invalid priceAmountMinor.`)
  if (!/^[A-Z]{3}$/.test(currency))
    throw new Error(`Catalog item ${index} (${externalRef}) has an invalid currency.`)
  if (!STOCKING_MODES.includes(stockingMode))
    throw new Error(`Catalog item ${index} (${externalRef}) has an invalid stockingMode.`)
  return {
    externalRef,
    title,
    priceAmountMinor,
    currency,
    stockingMode: stockingMode as MarketStockingMode,
  }
}

/**
 * The canonical signed form of a catalog submission. Deterministic:
 * items are sorted by externalRef and serialized with a fixed key
 * order, so the seller and the market compute the identical byte
 * string for the identical catalog. The signature covers exactly
 * this string (RSA-SHA256, the network module's algorithm).
 */
export function canonicalCatalogPayload(input: {
  sellerKeyId: string
  items: readonly CatalogItem[]
}): string {
  const items = [...input.items]
    .map((item) => ({
      currency: item.currency,
      externalRef: item.externalRef,
      priceAmountMinor: item.priceAmountMinor,
      stockingMode: item.stockingMode,
      title: item.title,
    }))
    .sort((a, b) => a.externalRef.localeCompare(b.externalRef))
  return JSON.stringify({ items, keyId: input.sellerKeyId, kind: 'renegade-market-catalog/v1' })
}

export function catalogChecksum(canonicalPayload: string): string {
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex')
}

/** Great-circle distance in kilometres between two WGS84 points. */
export function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(b.latitude - a.latitude)
  const dLng = rad(b.longitude - a.longitude)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** One currency's Market lines for a seller's Earn statement. */
export type MarketStatementBucket = Readonly<{
  currency: string
  grossMarketSalesMinor: string
  feesAccruedMinor: string
  feesReversedMinor: string
  feesOutstandingMinor: string
  orderCount: number
}>

export function validCoordinates(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  )
}
