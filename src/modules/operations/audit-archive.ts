/**
 * HARD-13 / HC-127: audit-archive export — the HARD-12 filing.
 *
 * HARD-12 (HC-112) gave the two audit stores a retention window:
 * `identity-audit-events` (member identity/profile events) and the raw
 * `admin_auth_audit_events` table (staff passkey/recovery/auth
 * events) are pruned past `AUDIT_RETENTION_DAYS` (default 365). A
 * sweep that only deletes is a data-protection liability for an
 * operator who must keep the record — tax, legal, incident review —
 * so this seam exports exactly the rows a prune would delete, BEFORE
 * any prune runs, to a local archive the operator owns:
 *
 *   <outDir>/audit-archive-<timestamp>/
 *     identity-audit-events.jsonl
 *     admin-auth-audit-events.jsonl
 *     manifest.json        (counts, time range, SHA-256 per file)
 *
 * The window semantics deliberately mirror HC-112's
 * `auditRetentionDays` (same env var, same default, same
 * 0 = disabled, same junk-falls-back-to-default) so the export window
 * and the prune window cannot drift apart: export with the default
 * configuration archives precisely the set the retention task would
 * remove. On a base where the retention task has not landed yet the
 * seam stands alone — it reads the same two stores with the same
 * cutoff — and the operating procedure (docs/operations) is: run the
 * export first, verify the manifest, then let retention prune.
 *
 * Sensitivity: identity audit `details` can carry private profile
 * history values. The archive is therefore an operator-only artifact:
 * the archive directory is pinned 0700 and every file 0600 (the
 * HARD-09 backup pattern), the export reports counts and digests
 * only, and row contents are never written to any log.
 */
import { createHash } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const AUDIT_ARCHIVE_BATCH = 500
export const AUDIT_ARCHIVE_DEFAULT_DAYS = 365

/**
 * Returns the archive window in days, or 0 when archiving is disabled.
 * Mirrors HC-112's auditRetentionDays exactly — same env var
 * (AUDIT_RETENTION_DAYS), same default, same disable and fallback —
 * so export-before-prune covers one and the same set of rows.
 */
export function auditArchiveWindowDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AUDIT_RETENTION_DAYS
  if (raw == null || raw === '') return AUDIT_ARCHIVE_DEFAULT_DAYS
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) return AUDIT_ARCHIVE_DEFAULT_DAYS
  return parsed
}

export function auditArchiveCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000)
}

type SqlPool = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rowCount?: number | null; rows: T[] }>
}

export type AuditArchivePayload = {
  find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
  db?: { pool?: SqlPool }
  collections?: Record<string, unknown>
}

export type AuditStoreArchive = {
  file: string
  rows: number
  sha256: string
  earliest: string | null
  latest: string | null
}

export type AuditArchiveManifest = {
  tool: 'operational-audit-archive'
  version: 1
  exportedAt: string
  cutoff: string
  windowDays: number
  stores: {
    'identity-audit-events': AuditStoreArchive
    'admin-auth-audit-events': AuditStoreArchive
  }
}

export type AuditArchiveResult =
  | { disabled: true; windowDays: 0 }
  | { disabled: false; archiveDir: string; manifest: AuditArchiveManifest }

function rowTimestamp(row: Record<string, unknown>): string | null {
  const raw = row.createdAt ?? row.created_at
  if (raw == null) return null
  const date = raw instanceof Date ? raw : new Date(String(raw))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function summarize(rows: Record<string, unknown>[], file: string, body: string): AuditStoreArchive {
  let earliest: string | null = null
  let latest: string | null = null
  for (const row of rows) {
    const at = rowTimestamp(row)
    if (!at) continue
    if (earliest === null || at < earliest) earliest = at
    if (latest === null || at > latest) latest = at
  }
  return {
    file,
    rows: rows.length,
    sha256: createHash('sha256').update(body).digest('hex'),
    earliest,
    latest,
  }
}

function toJsonl(rows: Record<string, unknown>[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : '')
}

async function collectIdentityEvents(
  payload: AuditArchivePayload,
  cutoffIso: string,
): Promise<Record<string, unknown>[]> {
  if (!payload.collections?.['identity-audit-events']) return []
  const rows: Record<string, unknown>[] = []
  for (let page = 1; page <= 10_000; page++) {
    const result = await payload.find({
      collection: 'identity-audit-events',
      where: { createdAt: { less_than: cutoffIso } },
      limit: AUDIT_ARCHIVE_BATCH,
      page,
      sort: 'createdAt',
      depth: 0,
      overrideAccess: true,
    } as never)
    rows.push(...result.docs)
    if (result.docs.length < AUDIT_ARCHIVE_BATCH) break
  }
  return rows
}

async function collectStaffEvents(
  pool: SqlPool | undefined,
  cutoffIso: string,
): Promise<Record<string, unknown>[]> {
  if (!pool) return []
  const rows: Record<string, unknown>[] = []
  for (let offset = 0; ; offset += AUDIT_ARCHIVE_BATCH) {
    const result = await pool.query(
      `SELECT id, user_id, event, credential_id, ip_hash, detail, created_at
         FROM admin_auth_audit_events
        WHERE created_at < $1
        ORDER BY created_at ASC, id ASC
        LIMIT $2 OFFSET $3`,
      [cutoffIso, AUDIT_ARCHIVE_BATCH, offset],
    )
    rows.push(...result.rows)
    if (result.rows.length < AUDIT_ARCHIVE_BATCH) break
  }
  return rows
}

/**
 * Exports every audit row older than the retention cutoff from both
 * stores into a new timestamped archive directory. Read-only against
 * the stores: exporting never deletes. Returns counts and digests via
 * the manifest; row contents go only into the archive files.
 */
export async function exportExpiredAuditEvents(
  payload: AuditArchivePayload,
  options: { outDir: string; now?: Date; env?: NodeJS.ProcessEnv },
): Promise<AuditArchiveResult> {
  const env = options.env ?? process.env
  const days = auditArchiveWindowDays(env)
  if (days === 0) return { disabled: true, windowDays: 0 }

  const now = options.now ?? new Date()
  const cutoff = auditArchiveCutoff(now, days)
  const cutoffIso = cutoff.toISOString()

  const [identityRows, staffRows] = await Promise.all([
    collectIdentityEvents(payload, cutoffIso),
    collectStaffEvents(payload.db?.pool, cutoffIso),
  ])

  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const archiveDir = path.join(options.outDir, `audit-archive-${stamp}`)
  await mkdir(archiveDir, { recursive: true, mode: 0o700 })
  await chmod(archiveDir, 0o700)

  const identityBody = toJsonl(identityRows)
  const staffBody = toJsonl(staffRows)
  const identityFile = 'identity-audit-events.jsonl'
  const staffFile = 'admin-auth-audit-events.jsonl'
  for (const [file, body] of [
    [identityFile, identityBody],
    [staffFile, staffBody],
  ] as const) {
    const target = path.join(archiveDir, file)
    await writeFile(target, body, { mode: 0o600 })
    await chmod(target, 0o600)
  }

  const manifest: AuditArchiveManifest = {
    tool: 'operational-audit-archive',
    version: 1,
    exportedAt: now.toISOString(),
    cutoff: cutoffIso,
    windowDays: days,
    stores: {
      'identity-audit-events': summarize(identityRows, identityFile, identityBody),
      'admin-auth-audit-events': summarize(staffRows, staffFile, staffBody),
    },
  }
  const manifestPath = path.join(archiveDir, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  await chmod(manifestPath, 0o600)

  return { disabled: false, archiveDir, manifest }
}
