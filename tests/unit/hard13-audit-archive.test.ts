import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import {
  auditArchiveCutoff,
  auditArchiveWindowDays,
  exportExpiredAuditEvents,
  type AuditArchivePayload,
} from '../../src/modules/operations/audit-archive'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hard13-audit-archive-'))
  tempDirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

const NOW = new Date('2026-12-10T12:00:00.000Z')

/** Partial env literals, cast to the repo's augmented ProcessEnv. */
const env = (vars: Record<string, string>): NodeJS.ProcessEnv => vars as NodeJS.ProcessEnv

function fakePayload(
  identityDocs: Record<string, unknown>[],
  staffRows: Record<string, unknown>[],
) {
  const findArgs: Record<string, unknown>[] = []
  const poolQueries: { text: string; values?: readonly unknown[] }[] = []
  const payload = {
    collections: { 'identity-audit-events': {} },
    find: async (args: Record<string, unknown>) => {
      findArgs.push(args)
      const page = Number(args.page ?? 1)
      const limit = Number(args.limit ?? 500)
      return { docs: identityDocs.slice((page - 1) * limit, page * limit) }
    },
    db: {
      pool: {
        query: async (text: string, values?: readonly unknown[]) => {
          poolQueries.push({ text, values })
          const limit = Number(values?.[1] ?? 500)
          const offset = Number(values?.[2] ?? 0)
          return { rows: staffRows.slice(offset, offset + limit), rowCount: staffRows.length }
        },
      },
    },
  }
  return { payload: payload as unknown as AuditArchivePayload, findArgs, poolQueries }
}

describe('HARD-13 audit archive window (mirrors HC-112 semantics)', () => {
  it('defaults to 365 days, honours an explicit window, falls back on junk', () => {
    expect(auditArchiveWindowDays(env({}))).toBe(365)
    expect(auditArchiveWindowDays(env({ AUDIT_RETENTION_DAYS: '30' }))).toBe(30)
    expect(auditArchiveWindowDays(env({ AUDIT_RETENTION_DAYS: 'junk' }))).toBe(365)
    expect(auditArchiveWindowDays(env({ AUDIT_RETENTION_DAYS: '-5' }))).toBe(365)
    expect(auditArchiveWindowDays(env({ AUDIT_RETENTION_DAYS: '' }))).toBe(365)
  })

  it('treats 0 as the explicit off switch', () => {
    expect(auditArchiveWindowDays(env({ AUDIT_RETENTION_DAYS: '0' }))).toBe(0)
  })

  it('computes the cutoff by whole days', () => {
    expect(auditArchiveCutoff(NOW, 365).toISOString()).toBe('2025-12-10T12:00:00.000Z')
  })
})

describe('HARD-13 audit archive export', () => {
  it('exports nothing and writes nothing when disabled', async () => {
    const outDir = makeTempDir()
    const { payload } = fakePayload([{ id: 'x' }], [{ id: 'y' }])
    const result = await exportExpiredAuditEvents(payload, {
      outDir,
      now: NOW,
      env: env({ AUDIT_RETENTION_DAYS: '0' }),
    })
    expect(result.disabled).toBe(true)
    expect(readdirSync(outDir)).toEqual([])
  })

  it('writes both stores as JSONL with a digest manifest, counts only in the manifest', async () => {
    const outDir = makeTempDir()
    const identity = [
      { id: 'i1', event: 'profile.updated', createdAt: '2024-01-01T00:00:00.000Z' },
      { id: 'i2', event: 'member.signed-in', createdAt: '2024-06-01T00:00:00.000Z' },
    ]
    const staff = [
      {
        id: 's1',
        event: 'passkey.login',
        created_at: new Date('2024-03-01T00:00:00.000Z'),
        detail: {},
      },
    ]
    const { payload, findArgs, poolQueries } = fakePayload(identity, staff)
    const result = await exportExpiredAuditEvents(payload, {
      outDir,
      now: NOW,
      env: env({ AUDIT_RETENTION_DAYS: '365' }),
    })
    if (result.disabled) throw new Error('expected an archive')
    expect(result.manifest.cutoff).toBe('2025-12-10T12:00:00.000Z')
    expect(result.manifest.stores['identity-audit-events'].rows).toBe(2)
    expect(result.manifest.stores['admin-auth-audit-events'].rows).toBe(1)
    expect(result.manifest.stores['identity-audit-events'].earliest).toBe(
      '2024-01-01T00:00:00.000Z',
    )
    expect(result.manifest.stores['identity-audit-events'].latest).toBe('2024-06-01T00:00:00.000Z')
    expect(result.manifest.stores['admin-auth-audit-events'].earliest).toBe(
      '2024-03-01T00:00:00.000Z',
    )

    // The queries carry the cutoff: the export set is the prune set.
    expect(JSON.stringify(findArgs[0]?.where)).toContain('2025-12-10T12:00:00.000Z')
    expect(poolQueries[0]?.values?.[0]).toBe('2025-12-10T12:00:00.000Z')

    // Files on disk: digests in the manifest match the bytes written.
    const identityBody = readFileSync(
      join(result.archiveDir, 'identity-audit-events.jsonl'),
      'utf8',
    )
    expect(createHash('sha256').update(identityBody).digest('hex')).toBe(
      result.manifest.stores['identity-audit-events'].sha256,
    )
    const lines = identityBody.trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]).id).toBe('i1')

    // Operator-only permissions, HARD-09 pattern.
    expect(statSync(result.archiveDir).mode & 0o777).toBe(0o700)
    expect(statSync(join(result.archiveDir, 'identity-audit-events.jsonl')).mode & 0o777).toBe(
      0o600,
    )
    expect(statSync(join(result.archiveDir, 'manifest.json')).mode & 0o777).toBe(0o600)

    // The manifest itself carries no row contents.
    const manifestRaw = readFileSync(join(result.archiveDir, 'manifest.json'), 'utf8')
    expect(manifestRaw).not.toContain('profile.updated')
    expect(manifestRaw).not.toContain('passkey.login')
  })

  it('pages through both stores in bounded batches', async () => {
    const outDir = makeTempDir()
    const identity = Array.from({ length: 501 }, (_, i) => ({
      id: `i${i}`,
      createdAt: '2024-01-01T00:00:00.000Z',
    }))
    const staff = Array.from({ length: 501 }, (_, i) => ({
      id: `s${i}`,
      created_at: '2024-01-01T00:00:00.000Z',
    }))
    const { payload, findArgs, poolQueries } = fakePayload(identity, staff)
    const result = await exportExpiredAuditEvents(payload, {
      outDir,
      now: NOW,
      env: env({}),
    })
    if (result.disabled) throw new Error('expected an archive')
    expect(result.manifest.stores['identity-audit-events'].rows).toBe(501)
    expect(result.manifest.stores['admin-auth-audit-events'].rows).toBe(501)
    expect(findArgs.length).toBe(2) // 500 + 1
    expect(poolQueries.length).toBe(2)
  })

  it('tolerates a missing staff pool or identity collection (partial installs)', async () => {
    const outDir = makeTempDir()
    const payload = { find: async () => ({ docs: [] }) } as unknown as AuditArchivePayload
    const result = await exportExpiredAuditEvents(payload, { outDir, now: NOW, env: env({}) })
    if (result.disabled) throw new Error('expected an archive')
    expect(result.manifest.stores['identity-audit-events'].rows).toBe(0)
    expect(result.manifest.stores['admin-auth-audit-events'].rows).toBe(0)
    expect(result.manifest.stores['identity-audit-events'].sha256).toBe(
      createHash('sha256').update('').digest('hex'),
    )
  })
})
