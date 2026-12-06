import type { Payload } from 'payload'

import { requireAdminUser } from './passkey-auth'

export type SecurityEvent = {
  source: 'staff' | 'member'
  event: string
  actor: string | null
  credentialId: string | null
  at: string
}

export type SecurityCenterStatus = {
  staffPasskeyCount: number
  ownerPasskeyCount: number
  unusedRecoveryCodes: number
  lastRecoveryRotationAt: string | null
  failedAuthLast24h: number
}

type SqlPool = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rowCount?: number | null; rows: T[] }>
}

/** Pure merge: newest first, then the requested page. Unit-tested via the warnings suite seams. */
export function mergeSecurityEvents(
  staff: SecurityEvent[],
  member: SecurityEvent[],
  limit: number,
  offset: number,
): { events: SecurityEvent[]; total: number } {
  const merged = [...staff, ...member].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  return { events: merged.slice(offset, offset + limit), total: merged.length }
}

const STAFF_FAILURE_EVENTS = [
  'passkey.authentication.failed',
  'recovery_code.failed',
  'auth.rate_limited',
]
const MEMBER_FAILURE_EVENTS = ['member.passkey.login.failed', 'member.recovery_code.failed']

/**
 * Security Center read model (#66): staff audit rows live in the raw
 * admin_auth_audit_events table, member events in the identity-audit-events
 * collection. Both are merged newest-first with source labels. Owner-only —
 * the log names actors and failure patterns, so staff accounts do not get it.
 */
export async function getSecurityCenterData(
  payload: Payload,
  secret: string,
  headers: Headers,
  page: { limit: number; offset: number },
): Promise<{ events: SecurityEvent[]; total: number; status: SecurityCenterStatus }> {
  const user = await requireAdminUser(payload, secret, headers)
  if (user.role !== 'owner') {
    throw new Error('Only the installation owner can view security events.')
  }
  const pool = (payload.db as typeof payload.db & { pool?: SqlPool }).pool
  if (!pool) throw new Error('PostgreSQL is unavailable.')
  const fetchCount = page.limit + page.offset

  const staffRows = await pool.query<{
    event: string
    user_id: string | null
    credential_id: string | null
    created_at: Date
  }>(
    `SELECT event, user_id, credential_id, created_at FROM admin_auth_audit_events
     ORDER BY created_at DESC LIMIT $1`,
    [fetchCount],
  )
  const memberResult = await payload.find({
    collection: 'identity-audit-events',
    sort: '-createdAt',
    limit: fetchCount,
    depth: 0,
    overrideAccess: true,
  } as never)
  const memberDocs = (memberResult as unknown as { docs: Array<Record<string, unknown>> }).docs

  const staffEvents: SecurityEvent[] = staffRows.rows.map((row) => ({
    source: 'staff',
    event: row.event,
    actor: row.user_id,
    credentialId: row.credential_id,
    at: new Date(row.created_at).toISOString(),
  }))
  const memberEvents: SecurityEvent[] = memberDocs.map((doc) => ({
    source: 'member',
    event: String(doc.event),
    actor:
      typeof doc.member === 'string'
        ? doc.member
        : ((doc.member as { id?: string } | undefined)?.id ?? null),
    credentialId: null,
    at: new Date(String(doc.createdAt)).toISOString(),
  }))

  const [passkeyCounts, recoveryStatus, staffFailures] = await Promise.all([
    pool.query<{ total: string; owner_total: string }>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE user_id = $1) AS owner_total FROM passkeys`,
      [user.id],
    ),
    pool.query<{ unused: string; last_rotation: Date | null }>(
      `SELECT
         (SELECT count(*) FROM recovery_codes WHERE user_id = $1 AND used_at IS NULL) AS unused,
         (SELECT max(created_at) FROM admin_auth_audit_events
          WHERE user_id = $1 AND event IN ('recovery_codes.rotated', 'installation.completed')) AS last_rotation`,
      [user.id],
    ),
    pool.query<{ count: string }>(
      `SELECT count(*) FROM admin_auth_audit_events
       WHERE event = ANY($1) AND created_at > now() - interval '24 hours'`,
      [STAFF_FAILURE_EVENTS],
    ),
  ])
  const memberFailures = await payload
    .count({
      collection: 'identity-audit-events',
      where: {
        and: [
          { event: { in: MEMBER_FAILURE_EVENTS } },
          { createdAt: { greater_than: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() } },
        ],
      },
      overrideAccess: true,
    } as never)
    .catch(() => ({ totalDocs: 0 }))

  const status: SecurityCenterStatus = {
    staffPasskeyCount: Number(passkeyCounts.rows[0]?.total ?? 0),
    ownerPasskeyCount: Number(passkeyCounts.rows[0]?.owner_total ?? 0),
    unusedRecoveryCodes: Number(recoveryStatus.rows[0]?.unused ?? 0),
    lastRecoveryRotationAt: recoveryStatus.rows[0]?.last_rotation
      ? new Date(recoveryStatus.rows[0].last_rotation).toISOString()
      : null,
    failedAuthLast24h:
      Number(staffFailures.rows[0]?.count ?? 0) +
      Number((memberFailures as { totalDocs?: number }).totalDocs ?? 0),
  }
  const { events, total } = mergeSecurityEvents(staffEvents, memberEvents, page.limit, page.offset)
  return { events, total, status }
}
