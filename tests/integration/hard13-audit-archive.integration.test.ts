import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import {
  exportExpiredAuditEvents,
  type AuditArchivePayload,
} from '../../src/modules/operations/audit-archive'

/**
 * HARD-13 / HC-127: the audit-archive export against the real
 * acceptance database. Fixtures are marker-scoped and backdated past
 * the default 365-day window; the export must contain exactly the
 * expired rows from BOTH stores, must not contain the fresh rows, and
 * must be read-only — the retention sweep, not the archive, deletes.
 */
let payload: Payload
let outDir: string

beforeAll(async () => {
  payload = await getPayload({ config })
  outDir = mkdtempSync(join(tmpdir(), 'hard13-audit-archive-it-'))
})

afterAll(async () => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
  if (payload?.db.destroy) await payload.db.destroy()
})

describe('HARD-13 audit archive (integration)', () => {
  it('exports exactly the expired rows from both stores and deletes nothing', async () => {
    const marker = `hard13-archive-${randomUUID()}`
    const pool = (
      payload.db as unknown as {
        pool: { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }
      }
    ).pool
    const expiredAt = new Date(Date.now() - 400 * 86_400_000).toISOString()

    const oldEvent = await payload.create({
      collection: 'identity-audit-events',
      data: { event: `${marker}-old`, details: { note: 'expired fixture' } },
      overrideAccess: true,
    })
    await pool.query('UPDATE identity_audit_events SET created_at = $1 WHERE id = $2', [
      expiredAt,
      oldEvent.id,
    ])
    const freshEvent = await payload.create({
      collection: 'identity-audit-events',
      data: { event: `${marker}-fresh`, details: { note: 'current fixture' } },
      overrideAccess: true,
    })
    await pool.query(
      `INSERT INTO admin_auth_audit_events (event, detail) VALUES ($1, '{}'::jsonb), ($2, '{}'::jsonb)`,
      [`${marker}-old`, `${marker}-fresh`],
    )
    await pool.query('UPDATE admin_auth_audit_events SET created_at = $1 WHERE event = $2', [
      expiredAt,
      `${marker}-old`,
    ])

    const result = await exportExpiredAuditEvents(payload as unknown as AuditArchivePayload, {
      outDir,
      env: process.env,
    })
    if (result.disabled) throw new Error('expected an archive')
    expect(result.manifest.stores['identity-audit-events'].rows).toBeGreaterThanOrEqual(1)
    expect(result.manifest.stores['admin-auth-audit-events'].rows).toBeGreaterThanOrEqual(1)

    const identityLines = readFileSync(
      join(result.archiveDir, 'identity-audit-events.jsonl'),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { event?: string })
    const staffLines = readFileSync(
      join(result.archiveDir, 'admin-auth-audit-events.jsonl'),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { event?: string })

    expect(identityLines.map((row) => row.event)).toContain(`${marker}-old`)
    expect(identityLines.map((row) => row.event)).not.toContain(`${marker}-fresh`)
    expect(staffLines.map((row) => row.event)).toContain(`${marker}-old`)
    expect(staffLines.map((row) => row.event)).not.toContain(`${marker}-fresh`)

    // Read-only: both fixture rows are still in the stores afterwards.
    const stillThere = await payload.findByID({
      collection: 'identity-audit-events',
      id: oldEvent.id,
      overrideAccess: true,
    })
    expect(stillThere.id).toBe(oldEvent.id)
    const staffCount = await pool
      .query('SELECT event FROM admin_auth_audit_events WHERE event LIKE $1', [`${marker}%`])
      .then((r) => (r.rows as Array<{ event: string }>).length)
    expect(staffCount).toBe(2)

    await payload.delete({
      collection: 'identity-audit-events',
      id: oldEvent.id,
      overrideAccess: true,
    })
    await payload.delete({
      collection: 'identity-audit-events',
      id: freshEvent.id,
      overrideAccess: true,
    })
    await pool.query('DELETE FROM admin_auth_audit_events WHERE event LIKE $1', [`${marker}%`])
  })
})
