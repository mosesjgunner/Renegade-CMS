import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import type { commerceTransactionDb } from './transactions'

export type MemberLoyaltyView = {
  available: string
  reserved: string
  history: { kind: 'earned' | 'redeemed' | 'adjusted'; units: string; at: string }[]
}

/** Read the member's own wallet in one PostgreSQL snapshot. Never expose source/hold keys. */
export async function memberLoyaltyView(
  payload: Payload,
  scope: { siteId: string; memberId: string },
): Promise<MemberLoyaltyView | null> {
  const db = (payload.db as unknown as { drizzle: ReturnType<typeof commerceTransactionDb> })
    .drizzle
  const result = await db.execute(sql`
    WITH access AS (
      SELECT r.site_id, r.member_id
      FROM member_site_roles r JOIN members m ON m.id=r.member_id AND m.status='active'
      WHERE r.site_id=${scope.siteId} AND r.member_id=${scope.memberId}
      LIMIT 1
    ), wallet AS (
      SELECT w.site_id,w.member_id FROM loyalty_point_wallets w JOIN access USING (site_id,member_id)
    ), awards AS (
      SELECT a.* FROM loyalty_point_awards a JOIN wallet USING (site_id,member_id)
    ), holds AS (
      SELECT h.* FROM loyalty_point_holds h JOIN wallet USING (site_id,member_id)
    ), reversals AS (
      SELECT r.* FROM loyalty_point_reversals r JOIN wallet USING (site_id,member_id)
    ), spent_by_lot AS (
      SELECT x.source_key,sum(x.units) AS units
      FROM loyalty_point_allocations x JOIN holds h USING (site_id,member_id,hold_key)
      WHERE h.state='settled' OR (h.state='reserved' AND h.expires_at>statement_timestamp())
      GROUP BY x.source_key
    ), reversed_by_lot AS (
      SELECT source_key,sum(applied_units) AS units FROM reversals GROUP BY source_key
    ), activity AS (
      SELECT 'earned' AS kind, units, available_at AS happened_at, source_key AS stable_key
      FROM awards WHERE available_at<=statement_timestamp()
      UNION ALL
      SELECT 'adjusted', -applied_units, recorded_at, reversal_key FROM reversals WHERE applied_units>0
      UNION ALL
      SELECT 'redeemed', -h.units, (o.receipt->>'verifiedAt')::timestamptz, h.hold_key
      FROM holds h JOIN orders o ON o.id=h.checkout_order_id AND o.site_id=h.site_id
      WHERE h.state='settled' AND o.receipt->>'state'='issued' AND o.receipt->>'verifiedAt' IS NOT NULL
    ), recent AS (
      SELECT kind,units,happened_at,stable_key FROM activity
      ORDER BY happened_at DESC, kind, stable_key LIMIT 20
    )
    SELECT
      (SELECT COALESCE(sum(GREATEST(0,a.units-COALESCE(s.units,0)-COALESCE(r.units,0))),0)::text
        FROM awards a LEFT JOIN spent_by_lot s USING (source_key)
        LEFT JOIN reversed_by_lot r USING (source_key)
        WHERE a.available_at<=statement_timestamp()
          AND (a.expires_at IS NULL OR a.expires_at>statement_timestamp())) AS available,
      (SELECT COALESCE(sum(units),0)::text FROM holds
        WHERE state='reserved' AND expires_at>statement_timestamp()) AS reserved,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'units',units::text,'at',happened_at)
        ORDER BY happened_at DESC,kind,stable_key),'[]'::jsonb) FROM recent) AS history
    FROM access
    WHERE EXISTS (SELECT 1 FROM wallet)
      OR EXISTS (SELECT 1 FROM loyalty_checkout_policies p WHERE p.site_id=access.site_id AND p.enabled)
  `)
  const row = result.rows[0]
  return row
    ? {
        available: String(row.available),
        reserved: String(row.reserved),
        history: row.history as MemberLoyaltyView['history'],
      }
    : null
}
