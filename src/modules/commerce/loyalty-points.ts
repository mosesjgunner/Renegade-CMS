import { type SQL, sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { Pool, PoolClient } from 'pg'
import type { Payload } from 'payload'
import { commerceTransactionDb } from './transactions'

export type PointsWallet = { siteId: string; memberId: string }
type HoldState = 'reserved' | 'settled' | 'released' | 'expired'
type Hold = { units: number; expires_at: Date; state: Exclude<HoldState, 'expired'> }
type Lot = { source_key: string; expires_at: Date | null; remaining: string }
type PointsExecutor = { execute: (query: SQL) => Promise<{ rows: unknown[] }> }
type WalletScope = [string, string]
const dialect = new PgDialect()

function pointsExecutor(client: PoolClient): PointsExecutor {
  return {
    execute: (statement) => {
      const compiled = dialect.sqlToQuery(statement)
      return client.query(compiled.sql, compiled.params)
    },
  }
}

async function lockMemberWallet(db: PointsExecutor, [siteId, memberId]: WalletScope) {
  const member = await db.execute(sql`
    SELECT m.id FROM members m JOIN member_site_roles r ON r.member_id=m.id
    WHERE m.id=${memberId} AND r.site_id=${siteId} AND m.status='active' FOR SHARE OF m,r
  `)
  if (!member.rows.length) throw new Error('Points wallet unavailable')
  await db.execute(sql`
    INSERT INTO loyalty_point_wallets (site_id,member_id) VALUES (${siteId},${memberId})
    ON CONFLICT DO NOTHING
  `)
  await db.execute(sql`
    SELECT 1 FROM loyalty_point_wallets WHERE site_id=${siteId} AND member_id=${memberId} FOR UPDATE
  `)
  const {
    rows: [clock],
  } = await db.execute(sql`SELECT clock_timestamp() AS now`)
  return date(new Date((clock as { now: Date | string }).now))
}

function key(value: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value)) throw new Error('Invalid points key')
  return value
}

function amount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new Error('Invalid points amount')
  }
  return value
}

function date(value: Date) {
  if (!Number.isFinite(value.getTime())) throw new Error('Invalid points date')
  return value
}

async function locked<T>(
  pool: Pool,
  wallet: PointsWallet,
  run: (client: PoolClient, scope: [string, string], now: Date) => Promise<T>,
) {
  const client = await pool.connect()
  const scope: [string, string] = [wallet.siteId, wallet.memberId]
  try {
    await client.query('BEGIN')
    const now = await lockMemberWallet(pointsExecutor(client), scope)
    const result = await run(client, scope, now)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function lots(db: PointsExecutor, [siteId, memberId]: WalletScope, now: Date) {
  return (
    await db.execute(sql`
    SELECT a.source_key, a.expires_at, a.units - COALESCE((
      SELECT sum(r.applied_units) FROM loyalty_point_reversals r
      WHERE r.site_id=a.site_id AND r.member_id=a.member_id AND r.source_key=a.source_key
    ), 0) - COALESCE((
      SELECT sum(x.units) FROM loyalty_point_allocations x
      JOIN loyalty_point_holds h USING (site_id, member_id, hold_key)
      WHERE x.site_id=a.site_id AND x.member_id=a.member_id AND x.source_key=a.source_key
      AND (h.state='settled' OR (h.state='reserved' AND h.expires_at>${now.toISOString()}::timestamptz))
    ), 0) AS remaining
    FROM loyalty_point_awards a
    WHERE a.site_id=${siteId} AND a.member_id=${memberId}
      AND a.available_at<=${now.toISOString()}::timestamptz
      AND (a.expires_at IS NULL OR a.expires_at>${now.toISOString()}::timestamptz)
    ORDER BY a.expires_at NULLS LAST, a.source_key
  `)
  ).rows as Lot[]
}

function effective(hold: Hold, now: Date): HoldState {
  return hold.state === 'reserved' && hold.expires_at <= now ? 'expired' : hold.state
}

/** Trusted server-only primitives. Callers must authorize the principal and program before use. */
export function awardPoints(
  pool: Pool,
  wallet: PointsWallet,
  input: {
    sourceKey: string
    units: number
    availableAt: Date
    expiresAt?: Date
  },
) {
  const source = key(input.sourceKey)
  const units = amount(input.units)
  const available = date(input.availableAt)
  const expires = input.expiresAt ? date(input.expiresAt) : null
  if (expires && expires <= available) throw new Error('Invalid points award window')
  return locked(pool, wallet, async (client, scope) => {
    const result = await client.query(
      `
      INSERT INTO loyalty_point_awards VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING RETURNING source_key
    `,
      [...scope, source, units, available, expires],
    )
    if (result.rowCount) return { created: true }
    const replay = await client.query(
      `
      SELECT 1 FROM loyalty_point_awards
      WHERE site_id=$1 AND member_id=$2 AND source_key=$3 AND units=$4 AND available_at=$5
      AND expires_at IS NOT DISTINCT FROM $6::timestamptz
    `,
      [...scope, source, units, available, expires],
    )
    if (!replay.rowCount) throw new Error('Conflicting points award replay')
    return { created: false }
  })
}

type ReserveResult = HoldState | 'insufficient'

async function reserveLocked(
  db: PointsExecutor,
  scope: WalletScope,
  now: Date,
  { holdKey, units, quoteExpiresAt }: { holdKey: string; units: number; quoteExpiresAt?: Date },
): Promise<ReserveResult> {
  const [siteId, memberId] = scope
  const { rows } = await db.execute(sql`
    SELECT units, expires_at, state FROM loyalty_point_holds
    WHERE site_id=${siteId} AND member_id=${memberId} AND hold_key=${holdKey}
  `)
  const prior = rows[0] as Hold | undefined
  if (prior) {
    if (prior.units !== units) throw new Error('Conflicting points hold replay')
    return effective({ ...prior, expires_at: new Date(prior.expires_at) }, now)
  }
  let remaining = units
  let expires = new Date(now.getTime() + 10 * 60 * 1000)
  if (quoteExpiresAt && quoteExpiresAt < expires) expires = quoteExpiresAt
  if (expires <= now) return 'expired'
  const allocations: Array<[string, number]> = []
  for (const lot of await lots(db, scope, now)) {
    const used = Math.min(remaining, Number(lot.remaining))
    if (used <= 0) continue
    allocations.push([lot.source_key, used])
    const lotExpiry = lot.expires_at ? new Date(lot.expires_at) : null
    if (lotExpiry && lotExpiry < expires) expires = lotExpiry
    remaining -= used
    if (!remaining) break
  }
  if (remaining) return 'insufficient'
  await db.execute(sql`
    INSERT INTO loyalty_point_holds (site_id,member_id,hold_key,units,expires_at,state)
    VALUES (${siteId},${memberId},${holdKey},${units},${expires.toISOString()}::timestamptz,'reserved')
  `)
  await db.execute(sql`
    INSERT INTO loyalty_point_allocations (site_id,member_id,hold_key,source_key,units)
    SELECT ${siteId}::uuid, ${memberId}::uuid, ${holdKey}, source_key, units
    FROM unnest(
      ${sql.param(allocations.map(([source]) => source))}::text[],
      ${sql.param(allocations.map(([, n]) => n))}::integer[]
    ) AS a(source_key, units)
  `)
  return 'reserved'
}

export function reservePoints(
  pool: Pool,
  wallet: PointsWallet,
  input: { holdKey: string; units: number },
) {
  const holdKey = key(input.holdKey)
  const units = amount(input.units)
  return locked(pool, wallet, (client, scope, now) =>
    reserveLocked(pointsExecutor(client), scope, now, { holdKey, units }),
  )
}

/** Hold only a server-authorized reward. The caller owns the same Commerce
 * transaction as the quote write; rolling it back also rolls back the hold. */
export async function reservePointsInCheckoutTransaction(
  payload: Payload,
  transactionID: string | number,
  wallet: PointsWallet,
  input: { proposalId: string; units: number },
): Promise<ReserveResult> {
  const db = commerceTransactionDb(payload, transactionID)
  const holdKey = key(`checkout-proposal:${input.proposalId}`)
  const units = amount(input.units)
  const {
    rows: [quote],
  } = await db.execute(sql`
    SELECT q.expires_at FROM checkout_proposals q
    JOIN carts c ON c.id=q.cart_id AND c.site_id=q.site_id
    WHERE q.id=${input.proposalId} AND q.site_id=${wallet.siteId} AND q.state='active'
      AND COALESCE(c.member_id,c.owner_id)=${wallet.memberId}
      AND c.state='active' AND c.version=q.cart_version
    FOR SHARE OF q,c
  `)
  if (!quote) throw new Error('Points quote unavailable')
  const quoteExpiresAt = date(new Date((quote as { expires_at: Date | string }).expires_at))
  const scope: WalletScope = [wallet.siteId, wallet.memberId]
  const now = await lockMemberWallet(db, scope)
  return reserveLocked(db, scope, now, { holdKey, units, quoteExpiresAt })
}

/** Release a quote hold when Commerce abandons its own checkout.
 * Take the wallet lock used by reservations and refund reconciliation.
 * The former buyer need not still have a site role for cleanup. */
export async function releaseAbandonedCheckoutPoints(
  payload: Payload,
  transactionID: string | number,
  sessionId: string,
) {
  const db = commerceTransactionDb(payload, transactionID)
  const {
    rows: [bound],
  } = await db.execute(sql`
    SELECT w.site_id, w.member_id, h.hold_key
    FROM checkout_sessions s
    JOIN checkout_proposals q ON q.id=s.proposal_id AND q.site_id=s.site_id
    JOIN carts c ON c.id=q.cart_id AND c.site_id=q.site_id
    JOIN loyalty_point_wallets w
      ON w.site_id=q.site_id AND w.member_id=COALESCE(c.member_id,c.owner_id)
    JOIN loyalty_point_holds h
      ON h.site_id=w.site_id AND h.member_id=w.member_id
      AND h.hold_key='checkout-proposal:' || q.id::text
    WHERE s.id=${sessionId} AND s.state='abandoned' AND q.state='expired'
    FOR UPDATE OF w
  `)
  if (!bound) return
  const {
    site_id: siteId,
    member_id: memberId,
    hold_key: holdKey,
  } = bound as {
    site_id: string
    member_id: string
    hold_key: string
  }
  await db.execute(sql`
    UPDATE loyalty_point_holds SET state='released'
    WHERE site_id=${siteId} AND member_id=${memberId} AND hold_key=${holdKey} AND state='reserved'
  `)
}

export function closePointsHold(
  pool: Pool,
  wallet: PointsWallet,
  holdKey: string,
  outcome: 'settled' | 'released',
) {
  key(holdKey)
  return locked(pool, wallet, async (client, scope, now): Promise<HoldState | 'not_found'> => {
    const {
      rows: [prior],
    } = await client.query<Hold>(
      'SELECT units, expires_at, state FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
      [...scope, holdKey],
    )
    if (!prior) return 'not_found'
    const state = effective(prior, now)
    if (state !== 'reserved') return state
    await client.query(
      'UPDATE loyalty_point_holds SET state=$4 WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
      [...scope, holdKey, outcome],
    )
    return outcome
  })
}

/**
 * Reverse a source award without creating negative points. An affected open
 * reservation is released in full so Commerce must requote the checkout.
 */
export function reversePointsAward(
  pool: Pool,
  wallet: PointsWallet,
  input: { reversalKey: string; sourceKey: string; units: number },
) {
  const reversalKey = key(input.reversalKey)
  const sourceKey = key(input.sourceKey)
  const units = amount(input.units)
  return locked(pool, wallet, (client, scope, now) =>
    reverseLockedAward(client, scope, now, { reversalKey, sourceKey, units }),
  )
}

async function reverseLockedAward(
  client: PoolClient,
  scope: [string, string],
  now: Date,
  { reversalKey, sourceKey, units }: { reversalKey: string; sourceKey: string; units: number },
) {
  const {
    rows: [prior],
  } = await client.query<{
    source_key: string
    requested_units: number
    applied_units: number
  }>(
    'SELECT source_key, requested_units, applied_units FROM loyalty_point_reversals WHERE site_id=$1 AND member_id=$2 AND reversal_key=$3',
    [...scope, reversalKey],
  )
  if (prior) {
    if (prior.source_key !== sourceKey || prior.requested_units !== units) {
      throw new Error('Conflicting points reversal replay')
    }
    return { applied: prior.applied_units, shortfall: units - prior.applied_units }
  }
  const {
    rows: [award],
  } = await client.query<{
    units: number
    requested: string
    applied: string
    settled: string
  }>(
    `
      SELECT a.units,
        COALESCE((SELECT sum(r.requested_units) FROM loyalty_point_reversals r
          WHERE r.site_id=a.site_id AND r.member_id=a.member_id AND r.source_key=a.source_key),0) AS requested,
        COALESCE((SELECT sum(r.applied_units) FROM loyalty_point_reversals r
          WHERE r.site_id=a.site_id AND r.member_id=a.member_id AND r.source_key=a.source_key),0) AS applied,
        COALESCE((SELECT sum(x.units) FROM loyalty_point_allocations x
          JOIN loyalty_point_holds h USING (site_id,member_id,hold_key)
          WHERE x.site_id=a.site_id AND x.member_id=a.member_id AND x.source_key=a.source_key
          AND h.state='settled'),0) AS settled
      FROM loyalty_point_awards a WHERE a.site_id=$1 AND a.member_id=$2 AND a.source_key=$3
    `,
    [...scope, sourceKey],
  )
  if (!award) throw new Error('Points award unavailable')
  if (Number(award.requested) + units > award.units) {
    throw new Error('Points reversals exceed original award')
  }
  const applied = Math.min(
    units,
    Math.max(0, award.units - Number(award.applied) - Number(award.settled)),
  )
  if (applied > 0) {
    await client.query(
      `
        UPDATE loyalty_point_holds h SET state='released'
        WHERE h.site_id=$1 AND h.member_id=$2 AND h.state='reserved' AND h.expires_at>$4
        AND EXISTS (SELECT 1 FROM loyalty_point_allocations x
          WHERE x.site_id=h.site_id AND x.member_id=h.member_id
          AND x.hold_key=h.hold_key AND x.source_key=$3)
      `,
      [...scope, sourceKey, now],
    )
  }
  await client.query(
    `
      INSERT INTO loyalty_point_reversals (site_id,member_id,reversal_key,source_key,requested_units,applied_units)
      VALUES ($1,$2,$3,$4,$5,$6)
    `,
    [...scope, reversalKey, sourceKey, units, applied],
  )
  return { applied, shortfall: units - applied }
}

/** Trusted Commerce reconciliation, not a member wallet operation. The original site and
 * buyer are taken from the immutable paid-order snapshot even if membership has ended. */
export async function reconcileCheckoutRefundPoints(pool: Pool, orderId: string) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const {
      rows: [earning],
    } = await client.query<{
      site_id: string
      member_id: string
      captured_minor: string
      currency: string
      points: number
    }>(
      `SELECT e.site_id,e.member_id,e.captured_minor,e.currency,e.points
      FROM loyalty_checkout_earnings e
      JOIN loyalty_point_wallets w USING(site_id,member_id)
      WHERE e.order_id=$1 FOR UPDATE OF w`,
      [orderId],
    )
    if (earning) {
      const scope: [string, string] = [earning.site_id, earning.member_id]
      const sourceKey = `checkout-order:${orderId}`
      const {
        rows: [state],
      } = await client.query<{ refunded: string; reversed: string; now: Date }>(
        // Stripe publishes a charge summary in addition to individual refund
        // objects. Legacy partial summaries store the original charge amount,
        // not an attributable refund. Never sum them as another refund.
        `SELECT
          COALESCE((SELECT GREATEST(
            sum(CASE WHEN r.provider_evidence->>'eventType' IS DISTINCT FROM 'charge.refunded'
                       AND r.amount_minor ~ '^[0-9]{1,18}$' THEN r.amount_minor::numeric ELSE 0 END),
            max(CASE WHEN r.provider_evidence->>'eventType'='charge.refunded' AND r.kind='full'
                       AND r.amount_minor ~ '^[0-9]{1,18}$' THEN r.amount_minor::numeric ELSE 0 END))
            FROM commerce_refunds r
            JOIN payment_attempts a ON a.id=r.payment_attempt_id AND a.site_id=r.site_id
            JOIN orders o ON o.id=r.order_id AND o.site_id=r.site_id
              AND o.checkout_session_id=a.checkout_session_id
            WHERE r.order_id=$1 AND r.site_id=$2 AND r.currency=$4 AND r.state='succeeded'
              AND NULLIF(r.provider_refund_reference, '') IS NOT NULL),0)::text AS refunded,
          COALESCE((SELECT sum(requested_units) FROM loyalty_point_reversals
            WHERE site_id=$2 AND member_id=$3 AND source_key=$5),0)::text AS reversed,
          clock_timestamp() AS now`,
        [orderId, ...scope, earning.currency, sourceKey],
      )
      const captured = BigInt(earning.captured_minor)
      const refunded = BigInt(state.refunded)
      const target =
        ((refunded < captured ? refunded : captured) * BigInt(earning.points)) / captured
      const difference = target - BigInt(state.reversed)
      if (difference > 0n) {
        await reverseLockedAward(client, scope, state.now, {
          sourceKey,
          reversalKey: `checkout-refund:${orderId}:${target}`,
          units: Number(difference),
        })
      }
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
