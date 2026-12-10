/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HARD-07 F7-7 (integration): reserve operations-queue drain capacity
 * per task class. Fifty queued audience-email-delivery jobs, all OLDER
 * than one editorial-publish job, must not delay the publish job past
 * a single worker cycle: the split drain runs the non-email batch
 * first, so after one cycle the publish job has executed and at most
 * one batch (10) of the email jobs has.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { OPERATIONS_QUEUE } from '../../src/modules/operations/tasks'
import { runOperationsQueueOnce } from '../../src/modules/operations/job-runner'

let payload: Payload
const runId = randomUUID().slice(0, 8)
const emailJobIds: string[] = []
let publishJobId = ''

const jobRow = async (id: string) =>
  (await payload.findByID({
    collection: 'payload-jobs',
    id,
    depth: 0,
    overrideAccess: true,
  } as never)) as any

beforeAll(async () => {
  payload = await getPayload({ config })
  // The campaign flood: 50 per-recipient email jobs, queued first so
  // every one of them is older than the publish job below.
  for (let i = 0; i < 50; i++) {
    const queued = await payload.jobs.queue({
      task: 'audience-email-delivery',
      input: { deliveryId: `hard07-missing-delivery-${runId}-${i}` },
      queue: OPERATIONS_QUEUE,
    })
    emailJobIds.push(String(queued.id))
  }
  const publish = await payload.jobs.queue({
    task: 'editorial-publish',
    input: {
      articleId: `hard07-article-${runId}`,
      actorId: 'hard07',
      key: `hard07-publish-${runId}`,
    },
    queue: OPERATIONS_QUEUE,
  })
  publishJobId = String(publish.id)
})

afterAll(async () => {
  if (payload?.db.destroy) await payload.db.destroy()
})

describe('HARD-07 F7-7 operations drain fairness', () => {
  it('one cycle executes the younger publish job and at most one batch of the older email flood', async () => {
    // Scope the drain to this run's jobs (the rc415 pattern): the
    // shared acceptance DB accumulates unrelated claimable operations
    // jobs across suites, and the assertion is about the split drain's
    // per-class batches, not about global queue contents.
    await runOperationsQueueOnce(payload, {
      where: { id: { in: [...emailJobIds, publishJobId] } },
    })

    const publishRow = await jobRow(publishJobId)
    // Executed: the framework recorded an attempt (the fixture contract
    // does not exist, so the job lands in its bounded retry/terminal
    // path — what matters is that the drain reached it this cycle).
    expect(Number(publishRow.totalTried ?? 0)).toBeGreaterThanOrEqual(1)

    let attemptedEmail = 0
    for (const id of emailJobIds) {
      const row = await jobRow(id)
      if (Number(row.totalTried ?? 0) >= 1 || row.completedAt) attemptedEmail++
    }
    expect(attemptedEmail).toBeLessThanOrEqual(10)
    expect(attemptedEmail).toBeGreaterThanOrEqual(1)
  }, 370_000)
})
