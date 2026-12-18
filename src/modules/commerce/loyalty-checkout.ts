import { sql } from 'drizzle-orm'
import type { commerceTransactionDb } from './transactions'

/** Freeze a site's current opt-in terms at the first authoritative shop settlement.
 * Promotional points only. No checkout price, coupon, fee or payment change. */
export async function recordCheckoutEarning(
  db: ReturnType<typeof commerceTransactionDb>,
  orderId: string,
  memberId: string,
) {
  const eligible = await db.execute(sql`
    SELECT o.site_id, o.currency, o.amount_minor, o.receipt->>'verifiedAt' AS verified_at,
      p.revision, p.points_per_order, p.minimum_paid_minor
    FROM orders o
    JOIN checkout_sessions s ON s.id=o.checkout_session_id AND s.site_id=o.site_id
    JOIN carts c ON c.id=s.cart_id AND c.site_id=o.site_id
    JOIN loyalty_checkout_policies p ON p.site_id=o.site_id AND p.currency=o.currency
    JOIN member_site_roles r ON r.site_id=o.site_id AND r.member_id=${memberId}::uuid
    JOIN members m ON m.id=r.member_id AND m.status='active'
    WHERE o.id=${orderId}::uuid AND COALESCE(c.member_id,c.owner_id)=m.id
      AND p.enabled AND o.state='paid' AND o.receipt->>'state'='issued'
      AND o.receipt->>'currency'=o.currency AND o.receipt->>'amountMinor'=o.amount_minor
      AND CASE WHEN o.amount_minor ~ '^[0-9]{1,18}$'
        THEN o.amount_minor::bigint >= p.minimum_paid_minor ELSE false END
    LIMIT 1 FOR SHARE OF m,r
  `)
  const row = eligible.rows[0]
  if (!row) return
  const siteId = String(row.site_id)
  await db.execute(sql`
    INSERT INTO loyalty_point_wallets (site_id,member_id) VALUES (${siteId},${memberId})
    ON CONFLICT DO NOTHING
  `)
  await db.execute(sql`
    SELECT 1 FROM loyalty_point_wallets
    WHERE site_id=${siteId} AND member_id=${memberId} FOR UPDATE
  `)
  const snapshot = await db.execute(sql`
    INSERT INTO loyalty_checkout_earnings (
      order_id,site_id,member_id,policy_revision,currency,captured_minor,minimum_paid_minor,points,
      verified_at
    ) VALUES (${orderId},${siteId},${memberId},${String(row.revision)},${String(row.currency)},
      ${String(row.amount_minor)},${String(row.minimum_paid_minor)},${Number(row.points_per_order)},
      ${String(row.verified_at)}::timestamptz)
    ON CONFLICT (order_id) DO NOTHING RETURNING order_id
  `)
  if (!snapshot.rows.length) return
  await db.execute(sql`
    INSERT INTO loyalty_point_awards (site_id,member_id,source_key,units,available_at)
    VALUES (${siteId},${memberId},${`checkout-order:${orderId}`},
      ${Number(row.points_per_order)},${String(row.verified_at)}::timestamptz)
  `)
}
