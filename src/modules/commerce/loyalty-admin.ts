import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import type { commerceTransactionDb } from './transactions'

type Db = ReturnType<typeof commerceTransactionDb>
type Scope = { siteId: string; currency: string }
export type LoyaltyRule = {
  revision: string | null
  enabled: boolean
  points: number
  amountMinor: string
}
export type LoyaltyRules = { earning: LoyaltyRule; reward: LoyaltyRule }
type RuleChange = LoyaltyRule & { kind: keyof LoyaltyRules }

const dbFor = (payload: Payload) => (payload.db as unknown as { drizzle: Db }).drizzle
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const validLoyaltyScope = (scope: Scope) =>
  uuid.test(scope.siteId) && /^[A-Z]{3}$/.test(scope.currency)

export function parseLoyaltyRule(input: unknown): RuleChange | null {
  if (!input || typeof input !== 'object') return null
  const { kind, revision, enabled, points, amountMinor } = input as Record<string, unknown>
  if (
    (kind !== 'earning' && kind !== 'reward') ||
    !(revision === null || (typeof revision === 'string' && uuid.test(revision))) ||
    typeof enabled !== 'boolean' ||
    typeof points !== 'number' ||
    !Number.isInteger(points) ||
    points < 1 ||
    points > 1000000 ||
    typeof amountMinor !== 'string' ||
    !/^[1-9][0-9]{0,17}$/.test(amountMinor)
  )
    return null
  return { kind, revision, enabled, points, amountMinor }
}

export async function canManageLoyalty(
  payload: Payload,
  user: Parameters<typeof resolveOperatorGrantContext>[1],
  siteId: string,
) {
  if (!['owner', 'administrator'].includes(String(user?.role))) return false
  const grant = await resolveOperatorGrantContext(payload, user)
  if (!grant.authorized || (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)))
    return false
  const platformOwner =
    grant.isGlobalOwner &&
    ((user as { isGlobalOwner?: boolean })?.isGlobalOwner === true || !grant.user.member)
  // A staff account can have unrelated publishing/moderation grants. Shop rules require
  // administrative authority on this specific active site, or platform owner authority.
  const result = await dbFor(payload).execute(sql`
    SELECT s.id FROM sites s
    WHERE s.id=${siteId}::uuid AND s.lifecycle='active'
    AND (${platformOwner} OR EXISTS (
      SELECT 1 FROM member_site_roles r
      JOIN members m ON m.id=r.member_id AND m.status='active'
      WHERE r.site_id=s.id AND r.member_id=${grant.user.member ?? null}::uuid
        AND r.role='community-manager'
    ))
  `)
  return result.rows.length === 1
}

function asRule(row?: Record<string, unknown>): LoyaltyRule {
  return row
    ? {
        revision: String(row.revision),
        enabled: row.enabled === true,
        points: Number(row.points),
        amountMinor: String(row.amount_minor),
      }
    : { revision: null, enabled: false, points: 1, amountMinor: '1' }
}

export async function readLoyaltyRules(
  payload: Payload,
  { siteId, currency }: Scope,
): Promise<LoyaltyRules> {
  const result = await dbFor(payload).execute(sql`
    SELECT 'earning' AS kind, revision, enabled, points_per_order AS points, minimum_paid_minor::text AS amount_minor
    FROM loyalty_checkout_policies WHERE site_id=${siteId} AND currency=${currency}
    UNION ALL
    SELECT 'reward' AS kind, revision, enabled, points, discount_minor::text AS amount_minor
    FROM loyalty_checkout_offers WHERE site_id=${siteId} AND currency=${currency}
  `)
  return {
    earning: asRule(result.rows.find((r) => r.kind === 'earning')),
    reward: asRule(result.rows.find((r) => r.kind === 'reward')),
  }
}

export async function saveLoyaltyRule(
  payload: Payload,
  { siteId, currency }: Scope,
  change: RuleChange,
) {
  const { enabled, points, amountMinor } = change
  const revision = randomUUID()
  const table =
    change.kind === 'earning' ? sql`loyalty_checkout_policies` : sql`loyalty_checkout_offers`
  const units = change.kind === 'earning' ? sql`points_per_order` : sql`points`
  const amount = change.kind === 'earning' ? sql`minimum_paid_minor` : sql`discount_minor`
  // Never replace a revision the operator did not review, including concurrent first saves.
  const result = await dbFor(payload).execute(
    change.revision === null
      ? sql`INSERT INTO ${table} (site_id, currency, revision, enabled, ${units}, ${amount})
          VALUES (${siteId}, ${currency}, ${revision}, ${enabled}, ${points}, ${amountMinor})
          ON CONFLICT (site_id,currency) DO NOTHING RETURNING revision`
      : sql`UPDATE ${table} SET revision=${revision}, enabled=${enabled}, ${units}=${points}, ${amount}=${amountMinor}
          WHERE site_id=${siteId} AND currency=${currency} AND revision=${change.revision}
          RETURNING revision`,
  )
  return result.rows.length === 1 ? { revision, enabled, points, amountMinor } : null
}
