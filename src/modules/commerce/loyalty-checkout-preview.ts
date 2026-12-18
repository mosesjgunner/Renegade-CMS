import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import type { VersionedCart } from './cart'
import type { PricingSnapshot } from './pricing'
import type { commerceTransactionDb } from './transactions'
import { readCheckoutOffer } from './loyalty-offers'
import { memberLoyaltyView } from './member-loyalty'
import { localTestCheckoutEnabled } from './local-test-checkout'

export type LoyaltyCheckoutPreview = { points: number; discountMinor: string }

export function supportsLocalLoyaltyMethod(method: {
  providerKey?: string | null
  family?: string | null
  flow?: string | null
}) {
  return (
    method.providerKey === 'deterministic-test' &&
    method.family !== 'crypto' &&
    method.flow === 'hosted'
  )
}

type Db = ReturnType<typeof commerceTransactionDb>
const dbFor = (payload: Payload) => (payload.db as unknown as { drizzle: Db }).drizzle

export async function localLoyaltyRailAvailable(
  db: Db,
  {
    merchantId,
    siteId,
    spaceId,
    currency,
  }: {
    merchantId: string
    siteId: string
    spaceId: string | null
    currency: string
  },
): Promise<boolean> {
  if (!merchantId) return false
  const result = await db.execute(sql`
      SELECT 1 FROM merchant_connections m
      JOIN payment_method_capabilities p
        ON p.merchant_connection_id=m.id AND p.site_id=m.site_id AND p.space_id IS NOT DISTINCT FROM m.space_id
      WHERE m.id=${merchantId} AND m.site_id=${siteId}
        AND m.space_id IS NOT DISTINCT FROM ${spaceId}::uuid
        AND m.provider_key='deterministic-test' AND m.status='active'
        AND p.provider_key=m.provider_key AND p.flow='hosted' AND p.family<>'crypto'
        AND p.enabled AND p.health='healthy'
        AND (p.merchant_countries='[]'::jsonb OR p.merchant_countries ? m.merchant_country)
        AND (p.presentment_currencies='[]'::jsonb OR p.presentment_currencies ? ${currency})
      LIMIT 1
    `)
  return result.rows.length === 1
}

/** Read-only hint for the owned cart; the quote and payment still revalidate independently. */
export async function loyaltyCheckoutPreview(
  payload: Payload,
  input: {
    requestUrl: string
    memberId: string | null
    siteId: string
    spaceId: string | null
    cart: VersionedCart
    pricing: PricingSnapshot
  },
): Promise<LoyaltyCheckoutPreview | null> {
  const { cart, pricing, memberId, siteId, spaceId } = input
  if (
    !memberId ||
    !localTestCheckoutEnabled(input.requestUrl) ||
    cart.siteId !== siteId ||
    cart.customerId !== memberId ||
    !cart.merchantConnectionId ||
    !cart.items.length ||
    cart.appliedCouponCodes.length ||
    cart.items.some((line) => line.kind !== 'physical' && line.kind !== 'digital')
  )
    return null

  try {
    const reward = await readCheckoutOffer(payload, { siteId, memberId, currency: cart.currency })
    if (BigInt(reward.discountMinor) >= BigInt(pricing.subtotalMinor)) return null

    if (
      !(await localLoyaltyRailAvailable(dbFor(payload), {
        merchantId: cart.merchantConnectionId,
        siteId,
        spaceId,
        currency: cart.currency,
      }))
    )
      return null
    const wallet = await memberLoyaltyView(payload, { siteId, memberId })
    if (!wallet || BigInt(wallet.available) < BigInt(reward.points)) return null

    return { points: reward.points, discountMinor: reward.discountMinor }
  } catch {
    // An unavailable optional points preview must not block ordinary shopping.
    return null
  }
}
