import { describe, expect, it, vi } from 'vitest'
import { auditRetentionDays, pruneExpiredAuditEvents } from '@/modules/operations/audit-retention'

/**
 * HARD-12 / HC-112: audit retention — window parsing and the sweep's
 * cutoff discipline (only rows older than the window, both stores,
 * and a hard off switch).
 */
describe('auditRetentionDays', () => {
  it('defaults to 365 and honors explicit values', () => {
    expect(auditRetentionDays({} as unknown as NodeJS.ProcessEnv)).toBe(365)
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '30' } as unknown as NodeJS.ProcessEnv)).toBe(
      30,
    )
    expect(
      auditRetentionDays({ AUDIT_RETENTION_DAYS: 'junk' } as unknown as NodeJS.ProcessEnv),
    ).toBe(365)
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '-5' } as unknown as NodeJS.ProcessEnv)).toBe(
      365,
    )
  })

  it('treats 0 as an explicit disable', () => {
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '0' } as unknown as NodeJS.ProcessEnv)).toBe(
      0,
    )
  })
})

describe('pruneExpiredAuditEvents', () => {
  const NOW = new Date('2026-12-10T12:00:00.000Z')

  it('deletes only expired identity rows and staff rows past the cutoff', async () => {
    const find = vi
      .fn()
      .mockResolvedValueOnce({ docs: [{ id: 'old-1' }, { id: 'old-2' }] })
      .mockResolvedValue({ docs: [] })
    const del = vi.fn(async () => ({}))
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 2, rows: [] })
      .mockResolvedValue({ rowCount: 0, rows: [] })
    const payload = {
      collections: { 'identity-audit-events': {} },
      db: { pool: { query } },
      find,
      delete: del,
    }
    const result = await pruneExpiredAuditEvents(
      payload as never,
      NOW,
      {} as unknown as NodeJS.ProcessEnv,
    )
    expect(result).toEqual({ identityDeleted: 2, staffDeleted: 2, disabled: false })
    const findArgs = find.mock.calls[0][0] as { where: { createdAt: { less_than: string } } }
    expect(findArgs.where.createdAt.less_than).toBe('2025-12-10T12:00:00.000Z')
    const sqlArgs = query.mock.calls[0][1] as unknown[]
    expect(sqlArgs[0]).toBe('2025-12-10T12:00:00.000Z')
  })

  it('does nothing at all when disabled', async () => {
    const find = vi.fn()
    const query = vi.fn()
    const payload = {
      collections: { 'identity-audit-events': {} },
      db: { pool: { query } },
      find,
      delete: vi.fn(),
    }
    const result = await pruneExpiredAuditEvents(payload as never, NOW, {
      AUDIT_RETENTION_DAYS: '0',
    } as unknown as NodeJS.ProcessEnv)
    expect(result.disabled).toBe(true)
    expect(find).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })
})
