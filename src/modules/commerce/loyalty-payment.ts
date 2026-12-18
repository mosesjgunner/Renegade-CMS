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

/** Debit allocations in the same transaction as the paid order and its receipt.
 * A debit is idempotent only for the original order and payment binding. */
export async function settleCheckoutLoyaltyPayment(
  db: ReturnType<typeof commerceTransactionDb>,
  payment: {
    orderId: string
    sessionId: string
    intentId: string
    providerKey: string
    amountMinor: string
    currency: string
    allowNewDebit: boolean
    reward: CheckoutLoyaltyReward
  },
) {
  const { reward } = payment
  if (!reward) throw new CheckoutLoyaltyRewardUnavailable()
  checkoutLoyaltyRewardKey(reward)
  if (!/^[1-9][0-9]{0,17}$/.test(payment.amountMinor) || payment.currency !== reward.currency)
    throw new CheckoutLoyaltyRewardUnavailable()
  const bound = await db.execute(sql`
    SELECT q.id AS proposal_id
    FROM orders o
    JOIN checkout_sessions s ON s.id=o.checkout_session_id AND s.site_id=o.site_id
    JOIN checkout_proposals q ON q.id=s.proposal_id AND q.site_id=s.site_id AND q.cart_id=s.cart_id
    JOIN loyalty_point_wallets w ON w.site_id=q.site_id AND w.member_id=${reward.memberId}
    WHERE o.id=${payment.orderId} AND s.id=${payment.sessionId} AND o.site_id=${reward.siteId}
      AND q.customer->>'memberId'=${reward.memberId}
      AND o.party_snapshot->>'memberId'=${reward.memberId}
      AND q.pricing_snapshot->'loyaltyReward'=${JSON.stringify(reward)}::jsonb
      AND o.totals_snapshot->'loyaltyReward'=q.pricing_snapshot->'loyaltyReward'
      AND q.pricing_snapshot->>'grandTotalMinor'=${payment.amountMinor}
      AND o.amount_minor=${payment.amountMinor} AND s.amount_minor=o.amount_minor
      AND o.currency=${payment.currency} AND s.currency=o.currency AND q.currency=o.currency
      AND o.source_snapshot->>'checkoutSessionId'=s.id::text
      AND o.source_snapshot->>'proposalId'=q.id::text
      AND o.source_snapshot->>'paymentIntentId'=${payment.intentId}
      AND o.state IN ('paid','fulfilling','fulfilled') AND o.receipt->>'state'='issued'
      AND o.receipt->>'paymentIntentId'=${payment.intentId}
      AND o.receipt->>'providerKey'=${payment.providerKey}
      AND o.receipt->>'amountMinor'=o.amount_minor AND o.receipt->>'currency'=o.currency
    FOR UPDATE OF w
  `)
  if (!bound.rows.length) throw new CheckoutLoyaltyRewardUnavailable()
  const holdKey = `checkout-proposal:${String(bound.rows[0].proposal_id)}`
  const debited = await db.execute(sql`
    UPDATE loyalty_point_holds
    SET state='settled', checkout_order_id=${payment.orderId}
    WHERE site_id=${reward.siteId} AND member_id=${reward.memberId}
      AND hold_key=${holdKey} AND units=${reward.points}
      AND ${payment.allowNewDebit} AND state='reserved'
      AND expires_at>clock_timestamp() AND checkout_order_id IS NULL
    RETURNING checkout_order_id
  `)
  if (debited.rows.length) return
  const replay = await db.execute(sql`
    SELECT 1 FROM loyalty_point_holds
    WHERE site_id=${reward.siteId} AND member_id=${reward.memberId}
      AND hold_key=${holdKey} AND units=${reward.points}
      AND state='settled' AND checkout_order_id=${payment.orderId}
  `)
  if (!replay.rows.length) throw new CheckoutLoyaltyRewardUnavailable()
}

/** Give points back only after verified terminal nonpayment. The worker calls this
 * after persisting the exact attempt result, before acknowledging its inbox row. */
export async function releaseFailedCheckoutLoyaltyPayment(
  db: ReturnType<typeof commerceTransactionDb>,
  failure: { attemptId: string; sessionId: string; state: 'failed' | 'cancelled' },
) {
  const bound = await db.execute(sql`
    SELECT q.id::text AS proposal_id, w.site_id::text, w.member_id::text
    FROM payment_attempts a
    JOIN payment_intents i ON i.id=a.payment_intent_id AND i.site_id=a.site_id
      AND i.checkout_session_id=a.checkout_session_id
    JOIN checkout_sessions s ON s.id=i.checkout_session_id AND s.site_id=i.site_id
      AND s.proposal_id=a.proposal_id
    JOIN checkout_proposals q ON q.id=s.proposal_id AND q.site_id=s.site_id AND q.cart_id=s.cart_id
    JOIN loyalty_point_wallets w ON w.site_id=q.site_id
      AND w.member_id::text=q.customer->>'memberId'
    WHERE a.id=${failure.attemptId} AND s.id=${failure.sessionId}
      AND a.state=${failure.state} AND i.state::text=a.state::text AND s.state::text=a.state::text
      AND a.amount_minor=i.amount_minor AND i.amount_minor=s.amount_minor
      AND q.pricing_snapshot->>'grandTotalMinor'=s.amount_minor
      AND a.currency=i.currency AND i.currency=s.currency AND s.currency=q.currency
      AND q.pricing_snapshot->'loyaltyReward'->>'siteId'=q.site_id::text
      AND q.pricing_snapshot->'loyaltyReward'->>'memberId'=w.member_id::text
      AND q.pricing_snapshot->'loyaltyReward'->>'currency'=q.currency
    FOR UPDATE OF w
  `)
  if (!bound.rows.length) return
  const { site_id, member_id, proposal_id } = bound.rows[0]
  await db.execute(sql`
    UPDATE loyalty_point_holds h SET state='released'
    WHERE h.site_id=${String(site_id)} AND h.member_id=${String(member_id)}
      AND h.hold_key=${`checkout-proposal:${String(proposal_id)}`}
      AND h.state='reserved' AND h.checkout_order_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM orders o
        JOIN checkout_sessions s ON s.id=o.checkout_session_id AND s.site_id=o.site_id
        WHERE s.site_id=h.site_id AND s.proposal_id=${String(proposal_id)}
          AND o.receipt->>'state'='issued'
      )
      AND NOT EXISTS (
        SELECT 1 FROM payment_attempts other
        WHERE other.site_id=h.site_id AND other.proposal_id=${String(proposal_id)}
          AND other.id<>${failure.attemptId}
          AND (
            other.state NOT IN ('failed','cancelled')
            OR NOT EXISTS (
              SELECT 1 FROM payment_webhook_events witness
              WHERE witness.provider_key=other.provider_key
                AND witness.provider_reference=other.provider_reference
                AND witness.sanitized_evidence->>'attemptId'=other.id::text
                AND witness.normalized_kind::text=other.state::text
                AND witness.processing_state IN ('processing','processed')
                AND (witness.sanitized_evidence->'verifiedUnpaidHostedExpiry'='true'::jsonb
                  OR witness.sanitized_evidence->'verifiedLocalTerminalNonpayment'='true'::jsonb)
            )
          )
      )
  `)
}
