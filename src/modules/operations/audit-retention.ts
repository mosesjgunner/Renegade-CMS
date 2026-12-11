/**
 * HARD-12 / HC-112: security-audit retention.
 *
 * Before this pass the two audit stores grew without bound:
 * `identity-audit-events` (member identity/profile events) and the
 * raw `admin_auth_audit_events` table (staff passkey/recovery/auth
 * events). Jobs had a retention sweep since HARD-07; audit did not,
 * and the plan requires retention to be restricted and documented,
 * not just access.
 *
 * The daily `operations-audit-retention` task deletes rows older
 * than AUDIT_RETENTION_DAYS (default 365) from both stores, in
 * batches of 500. Setting AUDIT_RETENTION_DAYS=0 disables the sweep
 * entirely (an operator who must keep everything can say so
 * explicitly; silence keeps the default bound). Deletion is by
 * creation time only — the sweep never inspects event content, and
 * it reports counts, never row contents, through the HC-110
 * envelope.
 */

export const AUDIT_RETENTION_BATCH = 500
export const AUDIT_RETENTION_DEFAULT_DAYS = 365

/** Returns the retention window in days, or 0 when the sweep is disabled. */
export function auditRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AUDIT_RETENTION_DAYS
  if (raw == null || raw === '') return AUDIT_RETENTION_DEFAULT_DAYS
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) return AUDIT_RETENTION_DEFAULT_DAYS
  return parsed
}

type SqlPool = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rowCount?: number | null; rows: T[] }>
}

type AuditRetentionPayload = {
  find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
  delete: (...args: never[]) => Promise<unknown>
  db?: { pool?: SqlPool }
  collections?: Record<string, unknown>
}

export async function pruneExpiredAuditEvents(
  payload: AuditRetentionPayload,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ identityDeleted: number; staffDeleted: number; disabled: boolean }> {
  const days = auditRetentionDays(env)
  if (days === 0) return { identityDeleted: 0, staffDeleted: 0, disabled: true }
  const cutoff = new Date(now.getTime() - days * 86_400_000)
  const cutoffIso = cutoff.toISOString()

  let identityDeleted = 0
  if (payload.collections?.['identity-audit-events']) {
    for (let batch = 0; batch < 20; batch++) {
      const stale = await payload
        .find({
          collection: 'identity-audit-events',
          where: { createdAt: { less_than: cutoffIso } },
          limit: AUDIT_RETENTION_BATCH,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)
      if (!stale || stale.docs.length === 0) break
      for (const doc of stale.docs) {
        const removed = await payload
          .delete({
            collection: 'identity-audit-events',
            id: doc.id,
            overrideAccess: true,
          } as never)
          .then(() => true)
          .catch(() => false)
        if (removed) identityDeleted++
      }
      if (stale.docs.length < AUDIT_RETENTION_BATCH) break
    }
  }

  let staffDeleted = 0
  const pool = payload.db?.pool
  if (pool) {
    for (let batch = 0; batch < 20; batch++) {
      const result = await pool
        .query(
          `DELETE FROM admin_auth_audit_events
           WHERE id IN (
             SELECT id FROM admin_auth_audit_events
             WHERE created_at < $1
             ORDER BY created_at
             LIMIT $2
           )`,
          [cutoffIso, AUDIT_RETENTION_BATCH],
        )
        .catch(() => null)
      if (!result) break
      const deleted = result.rowCount ?? 0
      staffDeleted += deleted
      if (deleted < AUDIT_RETENTION_BATCH) break
    }
  }

  return { identityDeleted, staffDeleted, disabled: false }
}
