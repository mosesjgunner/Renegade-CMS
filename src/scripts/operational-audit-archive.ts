/**
 * HARD-13 / HC-127: operator entry point for the audit-archive export.
 *
 *   npm run audit:archive -- --out /path/to/archives
 *
 * Exports every audit row older than the retention cutoff (both
 * stores; see src/modules/operations/audit-archive.ts) into a new
 * timestamped, permission-pinned archive directory and prints the
 * manifest summary — counts and digests only, never row contents.
 * Run this BEFORE the HC-112 retention sweep prunes: export, verify
 * the manifest, then let retention delete.
 *
 * Exit codes: 0 = archive written (or archiving explicitly disabled
 * via AUDIT_RETENTION_DAYS=0); 1 = export failed.
 */
import path from 'node:path'

import { getPayload } from 'payload'

import config from '../payload.config'
import {
  exportExpiredAuditEvents,
  type AuditArchivePayload,
} from '../modules/operations/audit-archive'

const args = process.argv.slice(2)
const value = (name: string, fallback?: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : fallback

const outDir = path.resolve(value('--out', process.env.AUDIT_ARCHIVE_DIR ?? 'audit-archives')!)

const payload = await getPayload({ config })
const result = await exportExpiredAuditEvents(payload as unknown as AuditArchivePayload, {
  outDir,
})

if (result.disabled) {
  console.log(
    'audit:archive — disabled: AUDIT_RETENTION_DAYS=0, nothing exported (explicit operator choice).',
  )
} else {
  const { manifest } = result
  console.log(`audit:archive — wrote ${result.archiveDir}`)
  console.log(
    `  cutoff ${manifest.cutoff} (window ${manifest.windowDays}d); ` +
      `identity-audit-events: ${manifest.stores['identity-audit-events'].rows} rows ` +
      `(sha256 ${manifest.stores['identity-audit-events'].sha256.slice(0, 12)}…); ` +
      `admin-auth-audit-events: ${manifest.stores['admin-auth-audit-events'].rows} rows ` +
      `(sha256 ${manifest.stores['admin-auth-audit-events'].sha256.slice(0, 12)}…)`,
  )
}
process.exit(0)
