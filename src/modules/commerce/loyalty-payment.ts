import { sql } from 'drizzle-orm'
import {
  CheckoutLoyaltyRewardUnavailable,
  checkoutLoyaltyRewardKey,
  type CheckoutLoyaltyReward,
} from './loyalty-reward'
import type { commerceTransactionDb } from './transactions'

type PaymentQuote = {
  proposalId: string
  amountMinor: string
  integrityHash: string
  reward: CheckoutLoyaltyReward
  sessionId?: string
}

/** Check the persisted quote and its hold under the same wallet lock as expiry and reversals.
 * The caller must already have authenticated checkout ownership. */
export async function assertCheckoutLoyaltyPayment(
  db: ReturnType<typeof commerceTransactionDb>,
  quote: PaymentQuote,
) {
  const { reward } = quote
  checkoutLoyaltyRewardKey(reward)
  const holdKey = `checkout-proposal:${quote.proposalId}`
  const quoteScope = await db.execute(sql`
    SELECT w.site_id
    FROM checkout_proposals q
    JOIN carts c ON c.id=q.cart_id AND c.site_id=q.site_id
    JOIN loyalty_point_wallets w ON w.site_id=q.site_id AND w.member_id=COALESCE(c.member_id,c.owner_id)
    JOIN members m ON m.id=w.member_id AND m.status='active'
    JOIN member_site_roles r ON r.site_id=w.site_id AND r.member_id=w.member_id
    WHERE q.id=${quote.proposalId} AND q.site_id=${reward.siteId}
      AND w.member_id=${reward.memberId} AND q.currency=${reward.currency}
      AND q.customer->>'memberId'=${reward.memberId}
      AND q.pricing_snapshot->'loyaltyReward'=${JSON.stringify(reward)}::jsonb
      AND q.pricing_snapshot->>'grandTotalMinor'=${quote.amountMinor}
      AND q.integrity_hash=${quote.integrityHash}
      AND c.state='active' AND c.version=q.cart_version
      AND q.expires_at>clock_timestamp()
      AND (${quote.sessionId ?? null}::uuid IS NULL AND q.state='active'
        OR q.state IN ('active','consumed') AND EXISTS (
          SELECT 1 FROM checkout_sessions s
          WHERE s.id=${quote.sessionId ?? null}::uuid AND s.site_id=q.site_id AND s.cart_id=c.id
            AND s.proposal_id=q.id AND s.amount_minor=${quote.amountMinor}
            AND s.currency=q.currency AND s.state='open' AND s.expires_at>clock_timestamp()
        ))
    FOR SHARE OF q,c,m,r FOR UPDATE OF w
  `)
  if (!quoteScope.rows.length) throw new CheckoutLoyaltyRewardUnavailable()

  const hold = await db.execute(sql`
    SELECT 1 FROM loyalty_point_holds h
    WHERE h.site_id=${reward.siteId} AND h.member_id=${reward.memberId}
      AND h.hold_key=${holdKey} AND h.units=${reward.points}
      AND h.state='reserved' AND h.expires_at>clock_timestamp()
  `)
  if (!hold.rows.length) throw new CheckoutLoyaltyRewardUnavailable()
}
