import { describe, expect, it, vi } from 'vitest'
import { recoverStaleOperationsJobs } from '@/modules/operations/tasks'

type JobDoc = Record<string, unknown>

/**
 * Minimal Payload-where interpreter for the and/equal/not_equals/
 * less_than_equal/exists shapes recoverStaleOperationsJobs issues, so
 * the stub behaves like the real claim query instead of returning
 * whatever it was handed.
 */
function matchesWhere(doc: JobDoc, where: unknown): boolean {
  const conditions = (where as { and?: Record<string, Record<string, unknown>>[] })?.and ?? []
  for (const condition of conditions) {
    for (const [field, ops] of Object.entries(condition)) {
      for (const [op, value] of Object.entries(ops)) {
        if (op === 'equals' && doc[field] !== value) return false
        if (op === 'not_equals' && doc[field] === value) return false
        if (op === 'less_than_equal' && !(String(doc[field]) <= String(value))) return false
        if (op === 'exists' && value === false && doc[field] != null) return false
      }
    }
  }
  return true
}

function stubPayload(docs: JobDoc[]) {
  const find = vi.fn(async (args: Record<string, unknown>) => ({
    docs: docs.filter((doc) => matchesWhere(doc, args.where)),
  }))
  const update = vi.fn(async (_args: Record<string, unknown>) => ({}))
  const payload = {
    find,
    update,
    collections: { 'payload-jobs': {} },
  } as never
  return { payload, find, update }
}

const staleJob = (over: JobDoc = {}): JobDoc => ({
  id: 'job-1',
  taskSlug: 'operations-heartbeat',
  queue: 'operations',
  processing: true,
  totalTried: 0,
  updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  completedAt: undefined,
  ...over,
})

/**
 * RC4-16 (area #83): an operations job claimed by a worker that died
 * must become claimable again — bounded by the uniform recovery budget,
 * with a longer threshold for the long-running backup task — so its
 * concurrency key is not poisoned forever.
 */
describe('recoverStaleOperationsJobs', () => {
  it('only ever looks for stale-claimed operations jobs, excluding backups from the short-threshold query', async () => {
    const { payload, find } = stubPayload([])
    await recoverStaleOperationsJobs(payload, 60_000)
    expect(find).toHaveBeenCalledTimes(2)
    const shortWhere = JSON.stringify(find.mock.calls[0][0])
    expect(shortWhere).toContain('"queue":{"equals":"operations"}')
    expect(shortWhere).toContain('"processing":{"equals":true}')
    expect(shortWhere).toContain('"completedAt":{"exists":false}')
    expect(shortWhere).toContain('"taskSlug":{"not_equals":"operations-backup"}')
    const longWhere = JSON.stringify(find.mock.calls[1][0])
    expect(longWhere).toContain('"taskSlug":{"equals":"operations-backup"}')
  })

  it('resets a stale claim, consuming one attempt with exponential backoff', async () => {
    const { payload, update } = stubPayload([staleJob({ totalTried: 1 })])
    const before = Date.now()
    const recovered = await recoverStaleOperationsJobs(payload, 60_000)
    expect(recovered).toBe(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.totalTried).toBe(2)
    const wait = (
      data.waitUntil instanceof Date ? data.waitUntil : new Date(String(data.waitUntil))
    ).getTime()
    expect(wait).toBeGreaterThanOrEqual(before + 2_000)
    expect(wait).toBeLessThan(before + 5_000)
  })

  it('marks a job terminal once the recovery budget is exhausted', async () => {
    const { payload, update } = stubPayload([staleJob({ totalTried: 4 })])
    const recovered = await recoverStaleOperationsJobs(payload, 60_000)
    expect(recovered).toBe(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.hasError).toBe(true)
    // Payload's jobs error field is JSON ({ name, message }); a plain
    // string fails validation and the terminal mark never lands.
    const error = data.error as { name?: string; message?: string }
    expect(error.name).toBe('StaleClaimRecoveryExhausted')
    expect(error.message).toContain('recovery budget is exhausted')
  })

  it('does not count a recovery whose update failed', async () => {
    const { payload } = stubPayload([staleJob({ totalTried: 4 })])
    const failing = {
      ...(payload as unknown as Record<string, unknown>),
      update: vi.fn(async (_args: Record<string, unknown>) => {
        throw new Error('validation failed')
      }),
    } as never
    await expect(recoverStaleOperationsJobs(failing, 60_000)).resolves.toBe(0)
  })

  it('returns zero when the jobs collection is unavailable (module gated off)', async () => {
    const find = vi.fn(async () => ({ docs: [staleJob()] }))
    const payload = { find, update: vi.fn(), collections: {} } as never
    await expect(recoverStaleOperationsJobs(payload)).resolves.toBe(0)
    expect(find).not.toHaveBeenCalled()
  })

  it('a failed lookup recovers nothing and does not throw', async () => {
    const payload = {
      find: vi.fn(async () => {
        throw new Error('db down')
      }),
      update: vi.fn(),
      collections: { 'payload-jobs': {} },
    } as never
    await expect(recoverStaleOperationsJobs(payload)).resolves.toBe(0)
  })

  it('does not reset a stale backup at the short threshold, but resets it via the long-threshold find', async () => {
    // Aged 2h: far past the 60s short threshold — a heartbeat this old
    // would be reset — but the backup task only goes stale at 6h.
    const backup = staleJob({
      id: 'job-backup',
      taskSlug: 'operations-backup',
      updatedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    })
    const { payload, update } = stubPayload([backup])
    await expect(recoverStaleOperationsJobs(payload, 60_000)).resolves.toBe(0)
    expect(update).not.toHaveBeenCalled()

    // Aged past 6h the long-threshold find picks it up and resets it.
    backup.updatedAt = new Date(Date.now() - 7 * 60 * 60_000).toISOString()
    await expect(recoverStaleOperationsJobs(payload, 60_000)).resolves.toBe(1)
    expect(update).toHaveBeenCalledTimes(1)
    const data = update.mock.calls[0][0].data as JobDoc
    expect(data.processing).toBe(false)
    expect(data.totalTried).toBe(1)
  })
})
