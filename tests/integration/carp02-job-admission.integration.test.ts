/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CARP-02 (integration): the guarded atomic enqueue wrapper against
 * real Postgres, through the real enqueue path.
 *
 * The gate for CARP-02 is here, not in unit tests of the old hook:
 * parallel competing admissions at a cap, across one and two Payload
 * processes, must admit exactly the cap and refuse the rest with the
 * typed error, leaving no extra live job. Also covered: two tenants,
 * duplicate idempotency keys, the killed-worker claim corpse (the
 * claim-state pattern RC4-15 established with a live child-process
 * kill — here the admission side: a corpse keeps its slot until the
 * fenced reconciler releases it), stale lease vs live claim,
 * retry/force/cancel semantics at the cap, the schedule-path guard,
 * a suspended worker (explicit refusals, never silent growth), the
 * no-leaked-lock invariant after refusal, and critical publishing
 * admitted into its reserve under bulk pressure.
 *
 * Scenario 11 of the spec (exhausted disk) is NOT exercised here:
 * outstanding-cost / reserved-temp-byte caps were deferred by design
 * decision (see docs/carp/evidence/CARP-02/RESULT.md, decision e.2) —
 * there is no temp reservation for this suite to refuse against.
 *
 * Hermetic shape (hard07 pattern): each test gets a fresh random
 * probe queue whose cap is set via JOBS_QUEUE_CAP_<PROBE>. The
 * shared operations queue is used only where the behavior is
 * operations-specific (reconciler, critical reserve), with env caps
 * set per test and every created row deleted in afterEach.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import {
  JobsQueueAdmissionError,
  assessQueueDepths,
  jobsPendingWhere,
  jobsQueueScheduleGuard,
  queueJobGuarded,
} from '../../src/modules/operations/job-admission'
import { cancelPayloadJob, requeuePayloadJob } from '../../src/modules/operations/job-actions'
import { OPERATIONS_QUEUE, recoverStaleOperationsJobs } from '../../src/modules/operations/tasks'

const runProcess = promisify(execFile)

let payload: Payload
const probes: string[] = []
const usedEnvKeys: string[] = []
let createdIds: string[] = []

const capEnvFor = (queue: string) => `JOBS_QUEUE_CAP_${queue.toUpperCase().replace(/-/g, '_')}`
const siteCapEnvFor = (queue: string) =>
  `JOBS_QUEUE_SITE_CAP_${queue.toUpperCase().replace(/-/g, '_')}`

function freshProbe(cap: number): string {
  const queue = `carp02-${randomUUID().slice(0, 8)}`
  probes.push(queue)
  process.env[capEnvFor(queue)] = String(cap)
  usedEnvKeys.push(capEnvFor(queue))
  return queue
}

const guarded = (args: Record<string, unknown>, options?: Record<string, unknown>) =>
  queueJobGuarded(payload, args as never, options as never)

const track = <T extends { id: string | number }>(job: T): T => {
  createdIds.push(String(job.id))
  return job
}

const pending = async (queue: string) =>
  (
    await payload.count({
      collection: 'payload-jobs',
      where: jobsPendingWhere(queue),
      overrideAccess: true,
    } as never)
  ).totalDocs

/**
 * The operations queue is shared with other suites in the same
 * acceptance database; scenarios that assert exact counts on it
 * first clear pre-existing pending rows so the suite is hermetic
 * regardless of run order.
 */
const clearPending = async (queue: string) => {
  await payload.delete({
    collection: 'payload-jobs',
    where: jobsPendingWhere(queue),
    overrideAccess: true,
  } as never)
}

const heartbeat = (queue: string, input: Record<string, unknown> = {}) => ({
  task: 'operations-heartbeat',
  queue,
  input,
})

async function ageJobRow(jobId: string) {
  const pool = (payload.db as any).pool as {
    query: (sqlText: string, values: unknown[]) => Promise<unknown>
  }
  await pool.query(`UPDATE payload_jobs SET updated_at = now() - interval '1 hour' WHERE id = $1`, [
    jobId,
  ])
}

beforeAll(async () => {
  payload = await getPayload({ config })
})

afterEach(async () => {
  delete process.env.JOBS_QUEUE_CAP_OPERATIONS
  delete process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS
  if (payload && createdIds.length) {
    await payload
      .delete({
        collection: 'payload-jobs',
        where: { id: { in: createdIds } },
        overrideAccess: true,
      } as never)
      .catch(() => undefined)
    createdIds = []
  }
})

afterAll(async () => {
  for (const key of usedEnvKeys) delete process.env[key]
  if (payload) {
    for (const queue of probes)
      await payload
        .delete({
          collection: 'payload-jobs',
          where: { queue: { equals: queue } },
          overrideAccess: true,
        } as never)
        .catch(() => undefined)
    if (payload.db.destroy) await payload.db.destroy()
  }
})

describe('CARP-02 guarded admission (real Postgres)', () => {
  it('1. parallel competing admissions at the cap admit exactly the cap (single process)', async () => {
    const probe = freshProbe(5)
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => guarded(heartbeat(probe))),
    )
    const admitted = results.filter((r) => r.status === 'fulfilled')
    const refused = results.filter((r) => r.status === 'rejected')
    expect(admitted.length).toBe(5)
    expect(refused.length).toBe(7)
    for (const r of refused as PromiseRejectedResult[]) {
      expect(r.reason).toBeInstanceOf(JobsQueueAdmissionError)
      expect((r.reason as JobsQueueAdmissionError).code).toBe('queue_at_cap')
    }
    for (const r of admitted as PromiseFulfilledResult<any>[]) track(r.value)
    expect(await pending(probe)).toBe(5)
  }, 120_000)

  it('1b. the bound holds across two Payload processes', async () => {
    const probe = freshProbe(5)
    // The parent holds 3 of 5 slots; the child process races 6 more.
    for (let i = 0; i < 3; i++) track(await guarded(heartbeat(probe)))
    const helper = path.resolve('tests/helpers/carp02-admission-process.ts')
    const child = await runProcess(process.execPath, ['--import', 'tsx', helper, probe, '6'], {
      encoding: 'utf8',
      env: process.env,
      timeout: 300_000,
    })
    const match = /ADMITTED=(\d+) REFUSED=(\d+)/.exec(child.stdout)
    expect(match).toBeTruthy()
    expect(Number(match![1])).toBe(2)
    expect(Number(match![2])).toBe(4)
    expect(await pending(probe)).toBe(5)
  }, 370_000)

  it('2. two tenants: per-site share is counted independently', async () => {
    const probe = freshProbe(40)
    process.env[siteCapEnvFor(probe)] = '3'
    usedEnvKeys.push(siteCapEnvFor(probe))
    for (let i = 0; i < 3; i++) track(await guarded(heartbeat(probe, { siteId: 'tenant-a' })))
    const refused = await guarded(heartbeat(probe, { siteId: 'tenant-a' })).catch((e: unknown) => e)
    expect((refused as JobsQueueAdmissionError).code).toBe('queue_at_cap')
    // Tenant B is unaffected by tenant A's share being exhausted.
    track(await guarded(heartbeat(probe, { siteId: 'tenant-b' })))
    expect(await pending(probe)).toBe(4)
  }, 120_000)

  it('3. duplicate idempotency key: concurrent duplicates collapse to one row, one answer', async () => {
    const probe = freshProbe(5)
    const key = `carp02-dup-${randomUUID()}`
    const args = {
      task: 'media-variant-generate',
      queue: probe,
      input: { mediaAssetId: 'asset-x', idempotencyKey: key },
    }
    const [first, second] = await Promise.all([guarded(args), guarded(args)])
    track(first)
    expect(String(second.id)).toBe(String(first.id))
    const third = await guarded(args)
    expect(String(third.id)).toBe(String(first.id))
    const { totalDocs } = await payload.count({
      collection: 'payload-jobs',
      where: {
        and: [{ queue: { equals: probe } }, { 'input.idempotencyKey': { equals: key } }],
      },
      overrideAccess: true,
    } as never)
    expect(totalDocs).toBe(1)
  }, 120_000)

  it('3b. redelivery after reconciler contact is a new row, not a dedupe answer (rc318 regression)', async () => {
    const probe = freshProbe(10)
    const args = {
      task: 'video-process',
      queue: probe,
      input: { videoAssetId: 'v-recovery', idempotencyKey: 'video:v-recovery:src:recipe:v1' },
    }
    const original = track(await guarded(args))
    // The stale-claim reconciler's reset shape: claim released, one
    // attempt consumed, backoff waitUntil set — the row is still
    // pending, so the pre-repair dedupe returned it as the answer and
    // recovery queued no replacement.
    await payload.update({
      collection: 'payload-jobs',
      id: original.id,
      data: {
        processing: false,
        totalTried: 1,
        waitUntil: new Date(Date.now() + 60_000).toISOString(),
      } as never,
      overrideAccess: true,
    } as never)
    const replacement = track(await guarded(args))
    expect(String(replacement.id)).not.toBe(String(original.id))
    expect(await pending(probe)).toBe(2)
  }, 120_000)

  it('3c. an idempotency key outside the JSON query allowlist enqueues normally (med-03 regression)', async () => {
    const probe = freshProbe(10)
    // The production variants key embeds a comma-joined recipe
    // fingerprint list; the adapter rejects it as a JSON query
    // value, which the pre-repair dedupe let escape as a 500.
    const args = {
      task: 'media-variant-generate',
      queue: probe,
      input: {
        mediaAssetId: 'asset-y',
        idempotencyKey: 'variants:asset-y:sha256:beef:fp1,fp2,fp3',
      },
    }
    const first = track(await guarded(args))
    expect(first.id).toBeTruthy()
    // Dedupe is skipped for such keys, so a repeat call is a new row
    // (the domain's own any-state pre-check owns that dedupe).
    const second = track(await guarded(args))
    expect(String(second.id)).not.toBe(String(first.id))
    expect(await pending(probe)).toBe(2)
  }, 120_000)

  it('4+5. a killed worker\u2019s claim holds its slot until the fenced reconciler releases it; a live claim is untouched', async () => {
    await clearPending(OPERATIONS_QUEUE)
    process.env.JOBS_QUEUE_CAP_OPERATIONS = '2'
    // The production critical reserve (1000) dwarfs this test cap;
    // the reserve itself is exercised coherently in scenario 13.
    process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS = '0'
    const corpse = track(await guarded(heartbeat(OPERATIONS_QUEUE)))
    const live = track(await guarded(heartbeat(OPERATIONS_QUEUE)))
    // The killed worker's persisted claim (RC4-15 corpse pattern):
    // processing=true, claim aged past the stale threshold, recovery
    // budget already spent.
    await payload.update({
      collection: 'payload-jobs',
      id: corpse.id,
      data: { processing: true, totalTried: 4 } as never,
      overrideAccess: true,
    } as never)
    await ageJobRow(String(corpse.id))
    // A live claim: claimed just now, handler running.
    await payload.update({
      collection: 'payload-jobs',
      id: live.id,
      data: { processing: true } as never,
      overrideAccess: true,
    } as never)

    // Both slots are held — the corpse's reservation is real.
    await expect(guarded(heartbeat(OPERATIONS_QUEUE))).rejects.toMatchObject({
      code: 'queue_at_cap',
    })

    const recovered = await recoverStaleOperationsJobs(payload as never, 60_000)
    expect(recovered).toBeGreaterThanOrEqual(1)
    const corpseAfter = await payload.findByID({
      collection: 'payload-jobs',
      id: corpse.id,
      overrideAccess: true,
    } as never)
    expect((corpseAfter as any).hasError).toBe(true)
    const liveAfter = await payload.findByID({
      collection: 'payload-jobs',
      id: live.id,
      overrideAccess: true,
    } as never)
    expect((liveAfter as any).processing).toBe(true)
    expect((liveAfter as any).hasError).toBe(false)

    // Exactly one slot freed: one admission succeeds, the next refuses.
    track(await guarded(heartbeat(OPERATIONS_QUEUE)))
    await expect(guarded(heartbeat(OPERATIONS_QUEUE))).rejects.toMatchObject({
      code: 'queue_at_cap',
    })
  }, 180_000)

  it('6. retry mutates the same row and operator requeue is not an enqueue (works at cap)', async () => {
    await clearPending(OPERATIONS_QUEUE)
    const marker = randomUUID()
    const queued = track(
      await guarded({
        task: 'operations-forced-failure',
        queue: OPERATIONS_QUEUE,
        input: { marker },
      }),
    )
    for (const delay of [0, 150, 250]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      await payload.jobs.runByID({ id: queued.id, silent: true })
    }
    const failed = await payload.findByID({
      collection: 'payload-jobs',
      id: queued.id,
      overrideAccess: true,
    } as never)
    expect((failed as any).hasError).toBe(true)
    expect((failed as any).totalTried).toBe(3)
    expect(await pending(OPERATIONS_QUEUE)).toBe(0)

    process.env.JOBS_QUEUE_CAP_OPERATIONS = '1'
    process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS = '0'
    // Fill the single slot, then requeue the terminal row: requeue
    // creates no row, so admission must not block it.
    track(await guarded(heartbeat(OPERATIONS_QUEUE)))
    const outcome = await requeuePayloadJob(payload, String(queued.id), 'carp02-test')
    expect(outcome.ok).toBe(true)
    const requeued = await payload.findByID({
      collection: 'payload-jobs',
      id: queued.id,
      overrideAccess: true,
    } as never)
    expect((requeued as any).hasError).toBe(false)
  }, 180_000)

  it('7. force does not bypass the cap: a fresh idempotency key is still refused at cap', async () => {
    const probe = freshProbe(1)
    track(
      await guarded({
        task: 'video-process',
        queue: probe,
        input: { videoAssetId: 'v1', idempotencyKey: 'video:v1:src:recipe:v1' },
      }),
    )
    // queueVideoProcessing(force=true) mints a fresh `:regen:` key —
    // the admission it composes is exactly this call shape.
    const refused = await guarded({
      task: 'video-process',
      queue: probe,
      input: {
        videoAssetId: 'v1',
        idempotencyKey: `video:v1:src:recipe:v1:regen:${Date.now()}`,
        force: true,
      },
    }).catch((e: unknown) => e)
    expect((refused as JobsQueueAdmissionError).code).toBe('queue_at_cap')
    expect(await pending(probe)).toBe(1)
  }, 120_000)

  it('8. cancel frees a slot at the cap', async () => {
    const probe = freshProbe(2)
    const first = track(await guarded(heartbeat(probe)))
    track(await guarded(heartbeat(probe)))
    await expect(guarded(heartbeat(probe))).rejects.toMatchObject({ code: 'queue_at_cap' })
    const outcome = await cancelPayloadJob(payload, String(first.id), 'carp02-test')
    expect(outcome.ok).toBe(true)
    track(await guarded(heartbeat(probe)))
    expect(await pending(probe)).toBe(2)
  }, 120_000)

  it('9. schedule guard: at cap the framework path is refused by the guard, below cap it schedules', async () => {
    const probe = freshProbe(2)
    track(await guarded(heartbeat(probe)))
    track(await guarded(heartbeat(probe)))
    const makeGuardArgs = () => ({
      defaultBeforeSchedule: async () => ({ shouldSchedule: true, input: {} }),
      jobStats: null,
      queueable: {
        scheduleConfig: { cron: '* * * * *', queue: probe },
        taskConfig: { slug: 'operations-heartbeat' },
      },
      req: { payload },
    })
    const atCap = await jobsQueueScheduleGuard(makeGuardArgs() as never)
    expect(atCap.shouldSchedule).toBe(false)
    // Free one slot; the guard passes again.
    const rows = await payload.find({
      collection: 'payload-jobs',
      where: jobsPendingWhere(probe),
      limit: 1,
      overrideAccess: true,
    } as never)
    await payload.update({
      collection: 'payload-jobs',
      id: (rows as any).docs[0].id,
      data: { completedAt: new Date().toISOString() } as never,
      overrideAccess: true,
    } as never)
    const belowCap = await jobsQueueScheduleGuard(makeGuardArgs() as never)
    expect(belowCap.shouldSchedule).toBe(true)
  }, 120_000)

  it('10. suspended worker: admissions refuse explicitly at the cap, depth assessment shows at-cap', async () => {
    await clearPending(OPERATIONS_QUEUE)
    const probe = freshProbe(3)
    for (let i = 0; i < 3; i++) track(await guarded(heartbeat(probe)))
    // No worker drains the probe queue. Every further attempt is an
    // explicit typed refusal — the failure mode is visible, not a
    // silently growing backlog.
    for (let i = 0; i < 3; i++)
      await expect(guarded(heartbeat(probe))).rejects.toMatchObject({ code: 'queue_at_cap' })
    expect(await pending(probe)).toBe(3)
    const [depth] = assessQueueDepths([{ queue: probe, pending: 3 }])
    expect(depth.cap).toBe(3)
    expect(depth.nearCap).toBe(true)
  }, 120_000)

  it('12. no leaked lock after refusal: freeing a slot admits immediately', async () => {
    const probe = freshProbe(1)
    const first = track(await guarded(heartbeat(probe)))
    await expect(guarded(heartbeat(probe))).rejects.toMatchObject({ code: 'queue_at_cap' })
    await payload.update({
      collection: 'payload-jobs',
      id: first.id,
      data: { completedAt: new Date().toISOString() } as never,
      overrideAccess: true,
    } as never)
    // If the refused attempt's advisory lock had leaked, this would
    // block or fail; the xact lock died with its rolled-back
    // transaction.
    track(await guarded(heartbeat(probe)))
    expect(await pending(probe)).toBe(1)
  }, 120_000)

  it('13. critical publishing is admitted into its reserve under bulk pressure', async () => {
    await clearPending(OPERATIONS_QUEUE)
    process.env.JOBS_QUEUE_CAP_OPERATIONS = '6'
    process.env.JOBS_QUEUE_CRITICAL_RESERVE_OPERATIONS = '2'
    // Standard class (per-recipient email flood shape) fills to the
    // standard cap (6 − 2 = 4) and then refuses…
    for (let i = 0; i < 4; i++)
      track(
        await guarded({
          task: 'audience-email-delivery',
          queue: OPERATIONS_QUEUE,
          input: { deliveryId: `carp02-bulk-${i}` },
        }),
      )
    await expect(
      guarded({
        task: 'audience-email-delivery',
        queue: OPERATIONS_QUEUE,
        input: { deliveryId: 'carp02-bulk-overflow' },
      }),
    ).rejects.toMatchObject({ code: 'queue_at_cap' })
    // …while critical publishing still admits, up to the full cap.
    track(
      await guarded({
        task: 'editorial-publish',
        queue: OPERATIONS_QUEUE,
        input: { articleId: 'carp02-article' },
      }),
    )
    track(
      await guarded({
        task: 'social-publish',
        queue: OPERATIONS_QUEUE,
        input: { queueItemId: 'carp02-item' },
      }),
    )
    await expect(
      guarded({
        task: 'editorial-publish',
        queue: OPERATIONS_QUEUE,
        input: { articleId: 'carp02-article-2' },
      }),
    ).rejects.toMatchObject({ code: 'queue_at_cap' })
    expect(await pending(OPERATIONS_QUEUE)).toBe(6)
  }, 180_000)

  it('14. raw payload.jobs.queue still bypasses (framework truth) — the boundary is the wrapper, not a framework patch', async () => {
    const probe = freshProbe(1)
    track(await guarded(heartbeat(probe)))
    // Deliberately raw: this is the CARP-00 bypass, still real for
    // any code that skips the wrapper. The static boundary test
    // (tests/unit/carp02-boundary.test.ts) is what keeps production
    // callsites on the wrapper.
    const raw = await payload.jobs.queue({
      task: 'operations-heartbeat',
      queue: probe,
      input: {},
    } as never)
    track(raw as any)
    expect(await pending(probe)).toBe(2)
  }, 120_000)
})
