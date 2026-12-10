/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HARD-07 F7-8 (integration): the per-queue admission cap hook,
 * exercised through the collection create operation — the seam that
 * fires on Payload 3.90.2 in this tree.
 *
 * Framework reality (verified, see src/modules/operations/
 * job-admission.ts): `payload.jobs.queue` bypasses collection hooks
 * unless `jobs.runHooks` is enabled, and runHooks currently breaks
 * the runner here, so queue-path enforcement is filed forward. What
 * this test proves against the real DB + real config: the registered
 * hook counts pending rows per queue, rejects the create at the cap
 * with the admission error and creates no row, and a row leaving the
 * pending set (completed) frees capacity again. A probe queue
 * (unknown name → the 100 default cap) keeps the test hermetic.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'

let payload: Payload
const probeQueue = `hard07-admission-${randomUUID().slice(0, 8)}`
let firstJobId = ''

const createJobRow = () =>
  payload.create({
    collection: 'payload-jobs',
    data: {
      taskSlug: 'operations-heartbeat',
      queue: probeQueue,
      input: {},
    } as never,
    overrideAccess: true,
  } as never)

const pendingCount = async () =>
  (
    await payload.count({
      collection: 'payload-jobs',
      where: {
        and: [
          { queue: { equals: probeQueue } },
          { completedAt: { exists: false } },
          { hasError: { not_equals: true } },
        ],
      },
      overrideAccess: true,
    } as never)
  ).totalDocs

beforeAll(async () => {
  payload = await getPayload({ config })
})

afterAll(async () => {
  if (payload?.db.destroy) await payload.db.destroy()
})

describe('HARD-07 F7-8 jobs admission cap (collection-create seam)', () => {
  it('rejects at the cap with no row created, and completed rows free capacity', async () => {
    for (let i = 0; i < 100; i++) {
      const created: any = await createJobRow()
      if (i === 0) firstJobId = String(created.id)
    }
    expect(await pendingCount()).toBe(100)

    await expect(createJobRow()).rejects.toThrow(/admission cap/)
    expect(await pendingCount()).toBe(100)

    // A row leaving the pending set frees a slot…
    await payload.update({
      collection: 'payload-jobs',
      id: firstJobId,
      data: { completedAt: new Date().toISOString() } as never,
      overrideAccess: true,
    } as never)
    expect(await pendingCount()).toBe(99)
    // …so creating succeeds again.
    const created: any = await createJobRow()
    expect(created.id).toBeTruthy()
    expect(await pendingCount()).toBe(100)
  }, 370_000)
})
