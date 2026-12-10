import { describe, expect, it, vi } from 'vitest'
import { pruneExpiredPayloadJobs } from '@/modules/operations/tasks'

type JobDoc = Record<string, unknown>

/**
 * HARD-07 F7-10: the retention sweep deletes ONLY terminal rows past
 * their window (completed > 90d, errored > 180d). Pending, processing
 * and recent terminal rows survive. The stub emulates the Postgres
 * filtering the sweep's where clauses express, over a mixed row set,
 * so survival is asserted on the actual delete calls.
 */
const DAY = 86_400_000
const now = new Date('2026-12-09T00:00:00.000Z')

const rows: JobDoc[] = [
  {
    id: 'completed-old',
    completedAt: new Date(now.getTime() - 91 * DAY).toISOString(),
    processing: false,
  },
  {
    id: 'completed-recent',
    completedAt: new Date(now.getTime() - 10 * DAY).toISOString(),
    processing: false,
  },
  {
    id: 'errored-old',
    hasError: true,
    updatedAt: new Date(now.getTime() - 181 * DAY).toISOString(),
    processing: false,
  },
  {
    id: 'errored-recent',
    hasError: true,
    updatedAt: new Date(now.getTime() - 30 * DAY).toISOString(),
    processing: false,
  },
  { id: 'pending', processing: false },
  { id: 'processing', processing: true },
  // An errored row still being processed is never terminal evidence.
  {
    id: 'errored-but-processing',
    hasError: true,
    updatedAt: new Date(now.getTime() - 365 * DAY).toISOString(),
    processing: true,
  },
]

function matches(row: JobDoc, conditions: Array<Record<string, any>>): boolean {
  return conditions.every((condition) => {
    const [field, ops] = Object.entries(condition)[0] as [string, Record<string, unknown>]
    const value = row[field]
    if ('exists' in ops)
      return ops.exists
        ? value !== undefined && value !== null
        : value === undefined || value === null
    if ('less_than_equal' in ops)
      return typeof value === 'string' && value <= String(ops.less_than_equal)
    if ('equals' in ops) return value === ops.equals
    if ('not_equals' in ops) return value !== ops.not_equals
    return false
  })
}

function stubPayload() {
  const find = vi.fn(async (args: Record<string, any>) => {
    const conditions = (args.where as { and: Array<Record<string, any>> }).and
    return { docs: rows.filter((row) => matches(row, conditions)).slice(0, args.limit) }
  })
  const deleted: string[] = []
  const deleteFn = vi.fn(async (args: Record<string, unknown>) => {
    deleted.push(String(args.id))
    return {}
  })
  const payload = { find, delete: deleteFn, collections: { 'payload-jobs': {} } } as never
  return { payload, find, deleted }
}

describe('pruneExpiredPayloadJobs (F7-10)', () => {
  it('deletes only rows past their window; pending, processing and recent terminal rows survive', async () => {
    const { payload, deleted } = stubPayload()
    const result = await pruneExpiredPayloadJobs(payload, now)
    expect(result).toEqual({ completedDeleted: 1, erroredDeleted: 1 })
    expect(deleted.sort()).toEqual(['completed-old', 'errored-old'])
    for (const survivor of [
      'completed-recent',
      'errored-recent',
      'pending',
      'processing',
      'errored-but-processing',
    ]) {
      expect(deleted).not.toContain(survivor)
    }
  })

  it('queries are batch-bounded at 500 and never match processing rows', async () => {
    const { payload, find } = stubPayload()
    await pruneExpiredPayloadJobs(payload, now)
    expect(find.mock.calls).toHaveLength(2)
    for (const call of find.mock.calls) {
      expect(call[0].limit).toBe(500)
      expect(JSON.stringify(call[0].where)).toContain('"processing":{"not_equals":true}')
    }
    const [completedWhere, erroredWhere] = find.mock.calls.map((call) =>
      JSON.stringify(call[0].where),
    )
    expect(completedWhere).toContain('"completedAt":{"exists":true}')
    expect(erroredWhere).toContain('"hasError":{"equals":true}')
    expect(erroredWhere).toContain('"completedAt":{"exists":false}')
  })

  it('returns zero when the jobs collection is unavailable', async () => {
    const payload = { find: vi.fn(), delete: vi.fn(), collections: {} } as never
    await expect(pruneExpiredPayloadJobs(payload, now)).resolves.toEqual({
      completedDeleted: 0,
      erroredDeleted: 0,
    })
  })
})
