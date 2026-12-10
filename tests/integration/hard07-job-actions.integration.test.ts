/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HARD-07 F7-6 (integration, route-level — follows the
 * integrations-admin-api pattern of driving the real route handler
 * against a Payload stub that replicates the framework's documented
 * job semantics): operator cancel + dead-letter requeue for
 * payload-jobs.
 *
 * Framework semantics replicated by the stub (Payload 3.90.2,
 * BASELINE §2/§5): `jobs.cancelByID` sets `error.cancelled=true,
 * hasError=true, processing=false`; the jobs collection beforeChange
 * hook forces a cancelled job to stay `hasError` and drops
 * `completedAt` from any later update — so a cancel landing during a
 * run wins over the handler's completion write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type JobRow = Record<string, any>

const jobs = new Map<string, JobRow>()
const auditLog: any[] = []
const handlerRuns: string[] = []

const mockPayload: any = {
  auth: vi.fn(async () => ({ user: { id: 'owner-1', role: 'owner' } })),
  config: {
    jobs: {
      tasks: [{ slug: 'operations-heartbeat' }, { slug: 'media-render' }],
      workflows: [],
    },
  },
  logger: { info: vi.fn((entry: any) => auditLog.push(entry)) },
  findByID: vi.fn(async ({ id }: any) => {
    const row = jobs.get(String(id))
    if (!row) throw new Error('not found')
    return row
  }),
  update: vi.fn(async ({ id, data }: any) => {
    const row = jobs.get(String(id))
    if (!row) throw new Error('not found')
    const next = { ...data }
    // Framework beforeChange hook: a cancelled job stays cancelled.
    if (row.error?.cancelled) {
      next.hasError = true
      next.processing = false
      delete next.completedAt
    }
    Object.assign(row, next)
    return row
  }),
  jobs: {
    cancelByID: vi.fn(async ({ id }: any) => {
      const row = jobs.get(String(id))
      if (!row) throw new Error('not found')
      row.error = { ...(row.error ?? {}), cancelled: true }
      row.hasError = true
      row.processing = false
    }),
  },
}

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({ getPayload: vi.fn(async () => mockPayload) }))

import { POST } from '../../src/app/(frontend)/api/operations/jobs/[jobId]/route'

const post = (jobId: string, action: string) =>
  POST(
    new Request(`http://localhost/api/operations/jobs/${jobId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }),
    { params: Promise.resolve({ jobId }) },
  )

const seedJob = (row: JobRow) => {
  jobs.set(String(row.id), {
    queue: 'operations',
    taskSlug: 'operations-heartbeat',
    processing: false,
    hasError: false,
    totalTried: 0,
    ...row,
  })
  return String(row.id)
}

/** One claim pass with Payload's claim filter, then the handler write. */
const drainOnce = async () => {
  for (const row of jobs.values()) {
    if (row.processing || row.hasError || row.completedAt) continue
    if (row.waitUntil && new Date(row.waitUntil).getTime() > Date.now()) continue
    handlerRuns.push(String(row.id))
    await mockPayload.update({
      collection: 'payload-jobs',
      id: row.id,
      data: {
        processing: false,
        completedAt: new Date().toISOString(),
        totalTried: row.totalTried + 1,
      },
    })
  }
}

beforeEach(() => {
  jobs.clear()
  auditLog.length = 0
  handlerRuns.length = 0
  vi.clearAllMocks()
  mockPayload.auth.mockResolvedValue({ user: { id: 'owner-1', role: 'owner' } })
})

describe('HARD-07 F7-6 operator job actions', () => {
  it('(1) cancel a queued job → it never executes, row shows error.cancelled', async () => {
    const id = seedJob({ id: 'job-queued' })
    const res = await post(id, 'cancel')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.state).toBe('cancelled')
    await drainOnce()
    expect(handlerRuns).not.toContain(id)
    const row = jobs.get(id)!
    expect(row.hasError).toBe(true)
    expect(row.error.cancelled).toBe(true)
    expect(auditLog.some((entry) => entry.event === 'operations.job.cancelled')).toBe(true)
  })

  it('(2) cancel a running job → handler completes its in-flight write but the job lands cancelled, not completed', async () => {
    const id = seedJob({ id: 'job-running', processing: true })
    const res = await post(id, 'cancel')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.state).toBe('cancelling')
    expect(body.semantics).toContain('not interrupted')
    // The in-flight handler finishes and writes its completion…
    await mockPayload.update({
      collection: 'payload-jobs',
      id,
      data: { processing: false, completedAt: new Date().toISOString() },
    })
    // …but the cancelled flag wins at that write (framework hook).
    const row = jobs.get(id)!
    expect(row.hasError).toBe(true)
    expect(row.error.cancelled).toBe(true)
    expect(row.completedAt).toBeFalsy()
  })

  it('(3) requeue a hasError job → it runs once on the next drain', async () => {
    const id = seedJob({
      id: 'job-dead',
      hasError: true,
      error: { name: 'Error', message: 'boom' },
      totalTried: 3,
      waitUntil: new Date(Date.now() + 60_000).toISOString(),
    })
    const res = await post(id, 'requeue')
    expect(res.status).toBe(200)
    const row = jobs.get(id)!
    expect(row.hasError).toBe(false)
    expect(row.error).toBeNull()
    expect(row.totalTried).toBe(0)
    expect(row.waitUntil).toBeNull()
    await drainOnce()
    await drainOnce()
    expect(handlerRuns.filter((run) => run === id)).toHaveLength(1)
    expect(jobs.get(id)!.completedAt).toBeTruthy()
    expect(auditLog.some((entry) => entry.event === 'operations.job.requeued')).toBe(true)
  })

  it('(4) requeue of an unregistered-slug job → refused, row untouched', async () => {
    const id = seedJob({
      id: 'job-unregistered',
      taskSlug: 'ghost-task',
      hasError: true,
      error: { name: 'Error', message: 'not registered' },
      totalTried: 1,
    })
    const res = await post(id, 'requeue')
    expect(res.status).toBe(422)
    const row = jobs.get(id)!
    expect(row.hasError).toBe(true)
    expect(row.totalTried).toBe(1)
    await drainOnce()
    expect(handlerRuns).not.toContain(id)
  })

  it('(5) non-operator caller → 403 for both actions', async () => {
    const id = seedJob({ id: 'job-guarded' })
    mockPayload.auth.mockResolvedValue({ user: { id: 'member-1', role: 'member' } })
    expect((await post(id, 'cancel')).status).toBe(403)
    expect((await post(id, 'requeue')).status).toBe(403)
    const row = jobs.get(id)!
    expect(row.hasError).toBe(false)
    expect(mockPayload.jobs.cancelByID).not.toHaveBeenCalled()
  })
})
