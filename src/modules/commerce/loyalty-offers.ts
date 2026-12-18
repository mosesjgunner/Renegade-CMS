import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import { checkoutLoyaltyRewardKey, CheckoutLoyaltyRewardUnavailable } from './loyalty-reward'
import type { CheckoutLoyaltyReward } from './loyalty-reward'
import type { commerceTransactionDb } from './transactions'

type CommerceDb = ReturnType<typeof commerceTransactionDb>
type OfferScope = { siteId: string; memberId: string; currency: string }

async function policyReward(db: CommerceDb, scope: OfferScope, lock: boolean) {
  const result = await db.execute(sql`
    SELECT o.revision, o.points, o.discount_minor::text AS discount_minor
    FROM loyalty_checkout_offers o
    JOIN member_site_roles r ON r.site_id=o.site_id AND r.member_id=${scope.memberId}
    JOIN members m ON m.id=r.member_id AND m.status='active'
    WHERE o.site_id=${scope.siteId} AND o.currency=${scope.currency} AND o.enabled
    LIMIT 1
    ${lock ? sql`FOR SHARE OF o,r,m` : sql``}
  `)
  const row = result.rows[0]
  if (!row) throw new CheckoutLoyaltyRewardUnavailable()
  const reward: CheckoutLoyaltyReward = {
    ...scope,
    revision: String(row.revision),
    points: Number(row.points),
    discountMinor: String(row.discount_minor),
  }
  checkoutLoyaltyRewardKey(reward)
  return reward
}

export function readCheckoutOffer(payload: Payload, scope: OfferScope) {
  const db = (payload.db as unknown as { drizzle: CommerceDb }).drizzle
  return policyReward(db, scope, false)
}

/** Lock and revalidate the exact revision after pricing, before storing the hold. */
export async function verifyCheckoutOffer(db: CommerceDb, reward: CheckoutLoyaltyReward) {
  const { siteId, memberId, currency } = reward
  const current = await policyReward(db, { siteId, memberId, currency }, true)
  if (checkoutLoyaltyRewardKey(current) !== checkoutLoyaltyRewardKey(reward))
    throw new CheckoutLoyaltyRewardUnavailable()
}

/** Return the reservation for a replaced quote only if payment never started.
 * The cart was already locked and the superseded quote cancelled by this transaction. */
export async function releaseReplacedCheckoutOffers(
  db: CommerceDb,
  scope: { siteId: string; memberId: string; cartId: string; proposalIds: string[] },
) {
  if (!scope.proposalIds.length) return
  await db.execute(sql`
    SELECT 1 FROM loyalty_point_wallets
    WHERE site_id=${scope.siteId} AND member_id=${scope.memberId} FOR UPDATE
  `)
  await db.execute(sql`
    UPDATE loyalty_point_holds h SET state='released'
    FROM checkout_proposals q
    WHERE h.site_id=${scope.siteId} AND h.member_id=${scope.memberId}
      AND h.hold_key='checkout-proposal:' || q.id::text
      AND h.state='reserved' AND h.checkout_order_id IS NULL
      AND q.id=ANY(${sql.param(scope.proposalIds)}::uuid[]) AND q.site_id=h.site_id
      AND q.cart_id=${scope.cartId} AND q.state='cancelled'
      AND q.customer->>'memberId'=h.member_id::text
      AND NOT EXISTS (SELECT 1 FROM checkout_sessions s WHERE s.proposal_id=q.id)
      AND NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.proposal_id=q.id)
  `)
}
