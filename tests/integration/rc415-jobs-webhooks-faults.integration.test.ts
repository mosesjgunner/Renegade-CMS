/* eslint-disable @typescript-eslint/no-explicit-any */
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  createExecutionEvent,
  ExecutionError,
  EXECUTION_QUEUE,
} from '../../src/modules/execution/contracts'
import {
  recordExecutionEvent,
  registerExecutionHandler,
  resetExecutionHandlersForTest,
} from '../../src/modules/execution/service'
import {
  deliverWebhook,
  enqueueWebhookDeliveries,
  verifyWebhookDeliverySignature,
} from '../../src/modules/integrations/webhooks'
import { recoverStaleMediaVariantJobs } from '../../src/modules/media/tasks'
import { runJobByIdOnce, runQueueOnce } from '../../src/modules/operations/job-runner'
import { OPERATIONS_QUEUE, recoverStaleOperationsJobs } from '../../src/modules/operations/tasks'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { POST as adminIntegrationsPOST } from '../../src/app/(frontend)/api/admin/integrations/route'

/**
 * RC4-15 fault-injection legs for #83 (jobs) / #84 (webhooks),
 * extended by RC4-16, which fixes the two defects RC4-15 proved.
 *
 * Positive proofs:
 *  (a) Exactly-once execution under concurrent claimants — two
 *      concurrent in-process runners race the same queued
 *      operations-heartbeat jobs through runQueueOnce
 *      (src/modules/operations/job-runner.ts), which serializes queue
 *      drains behind the per-queue advisory lock; after a sequential
 *      drain (the production worker's polling shape), every job has
 *      completed exactly once: no duplicates, none lost. RC4-15
 *      recorded that the RAW concurrent runners can DEADLOCK in
 *      Postgres (40P01) inside Payload's per-row claim/release
 *      updates; after RC4-16 both runners must FULFILL — any deadlock
 *      rejection fails the leg. The whole leg repeats 3× with fresh
 *      batches.
 *  (a2) The same contention across two concurrent OS processes
 *      (tests/helpers/rc415-claim-process.ts, adapted from the
 *      job-restart-process tsx-spawn pattern; test code only): BOTH
 *      children must print CLAIM_RUN_DONE — a CLAIM_RUN_ERROR from
 *      either fails the leg — and exactly-once holds after the drain.
 *  (b) Media-variant stale-claim recovery: a killed worker's claimed
 *      job is reset with a consumed attempt + backoff, and past the
 *      4-attempt budget it terminates with StaleClaimRecoveryExhausted.
 *  (c) Operations stale-claim recovery (the RC4-16 fix for RC4-15's
 *      'KNOWN GAP'): an operations job stranded by a mid-job kill IS
 *      reclaimed by recoverStaleOperationsJobs, composed into the
 *      drain exactly as the production worker composes it (the
 *      reconciler as runQueueOnce's beforeRun hook), and its
 *      concurrency key is un-poisoned — the live heartbeat behind the
 *      corpse's key completes too. A corpse already at the recovery
 *      budget terminates with StaleClaimRecoveryExhausted instead.
 *  (d) Execution outbox: a non-retryable ExecutionError lands the
 *      event in the literal 'dead-letter' state with lastError kept.
 *  (e) Webhook secret rotation (first test of the feature): the real
 *      admin route (POST /api/admin/integrations, action
 *      rotate-webhook-secret) with a real operator passkey session;
 *      deliveries resolve the CURRENT secretRef at delivery time, so a
 *      delivery enqueued before rotation verifies under the NEW secret
 *      after rotation — there is no grace window for the old secret.
 *  (f) The runByID guard (runJobByIdOnce): raw payload.jobs.runByID
 *      bypasses every claim check and will re-execute claimed,
 *      completed and terminal jobs; the guarded entry point refuses a
 *      claimed job untouched, runs an unclaimed due job exactly once,
 *      and refuses the same job again once completed.
 */

const runProcess = promisify(execFile)
const RUN = randomUUID().slice(0, 8)
const OLD_SECRET = `rc415-old-secret-${RUN}`
const NEW_SECRET = `rc415-new-secret-${RUN}`
const OLD_REF = 'rc415_old'
const NEW_REF = 'rc415_new'
const MISSING_REF = 'rc415_missing'

let payload: Payload
let siteId = ''
const createdJobIds: string[] = []
const createdDeliveryIds: string[] = []
const createdSubscriptionIds: string[] = []
const createdEventIds: string[] = []
let operatorCookie = ''
let operatorUserId = ''

// ---------- loopback webhook receiver that verifies signatures ----------
let server: Server
let target = ''
let rejectVerifyChallenges = false
type ReceiverHit = { raw: string; signature: string | null; event: string | null }
const receiverHits: ReceiverHit[] = []
const verifiedWith = (hit: ReceiverHit): 'old' | 'new' | null => {
  const check = (secret: string) =>
    verifyWebhookDeliverySignature({ raw: hit.raw, signature: hit.signature, secret }).valid
  if (check(OLD_SECRET)) return 'old'
  if (check(NEW_SECRET)) return 'new'
  return null
}

const ageJobRow = async (jobId: string) => {
  const pool = (payload.db as any).pool as {
    query: (sql: string, values: unknown[]) => Promise<unknown>
  }
  await pool.query(`UPDATE payload_jobs SET updated_at = now() - interval '1 hour' WHERE id = $1`, [
    jobId,
  ])
}

const jobRow = async (jobId: string) =>
  (await payload.findByID({
    collection: 'payload-jobs',
    id: jobId,
    depth: 0,
    overrideAccess: true,
  })) as any

const queueHeartbeats = async (count: number) => {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const queued = await payload.jobs.queue({
      task: 'operations-heartbeat',
      input: {},
      queue: OPERATIONS_QUEUE,
    })
    ids.push(String(queued.id))
    createdJobIds.push(String(queued.id))
  }
  return ids
}

const expectExactlyOnce = async (ids: string[]) => {
  for (const id of ids) {
    const job = await jobRow(id)
    expect(job.completedAt, `job ${id} completedAt`).toBeTruthy()
    expect(job.hasError, `job ${id} hasError`).toBe(false)
    expect(job.totalTried, `job ${id} totalTried`).toBe(1)
    const succeeded = (job.log ?? []).filter((entry: any) => entry.state === 'succeeded')
    expect(succeeded, `job ${id} succeeded log entries`).toHaveLength(1)
  }
}

beforeAll(async () => {
  payload = await getPayload({ config })

  const site = await payload.create({
    collection: 'sites',
    data: { name: 'RC415 Faults Site', slug: `rc415-faults-${RUN}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  siteId = String(site.id)

  process.env.WEBHOOK_SECRET_RC415_OLD = OLD_SECRET
  process.env.WEBHOOK_SECRET_RC415_NEW = NEW_SECRET
  delete process.env.WEBHOOK_SECRET_RC415_MISSING

  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const event = (req.headers['x-renegade-event'] as string | undefined) ?? null
      receiverHits.push({
        raw,
        signature: (req.headers['x-renegade-signature'] as string | undefined) ?? null,
        event,
      })
      if (rejectVerifyChallenges && event === 'webhook.endpoint.verify') {
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('verify challenge rejected')
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  target = `http://127.0.0.1:${address.port}/hook`

  // Real operator (owner) + real passkey session for the admin route:
  // the route authenticates via payload.auth, whose passkey strategy
  // requires a live admin_sessions row — created exactly as the
  // installation flow creates it (createPasskeySession + pool insert).
  const user = await payload.create({
    collection: 'users',
    // isGlobalOwner is the installation owner's real shape: the grant
    // resolver (src/modules/operations/operator-grants.ts) only
    // authorizes an 'owner' whose record carries the global-owner
    // flag (or an explicit authorizedSiteIds grant).
    data: { email: `rc415-operator-${RUN}@example.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  } as never)
  operatorUserId = String(user.id)
  const session = await createPasskeySession(
    { id: operatorUserId, email: String((user as any).email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await (payload.db as any).pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [sessionId, operatorUserId, expiresAt],
      )
    },
  )
  operatorCookie = `renegade-passkey=${session.token}`
}, 180_000)

afterAll(async () => {
  resetExecutionHandlersForTest()
  for (const id of createdJobIds)
    await payload
      .delete({ collection: 'payload-jobs', id, overrideAccess: true })
      .catch(() => undefined)
  for (const id of createdDeliveryIds)
    await payload
      .delete({ collection: 'webhook-deliveries', id, overrideAccess: true })
      .catch(() => undefined)
  for (const id of createdSubscriptionIds)
    await payload
      .delete({ collection: 'webhook-subscriptions', id, overrideAccess: true })
      .catch(() => undefined)
  for (const id of createdEventIds)
    await payload
      .delete({ collection: 'execution-events', id, overrideAccess: true } as never)
      .catch(() => undefined)
  if (siteId)
    await payload
      .delete({ collection: 'sites', id: siteId, overrideAccess: true })
      .catch(() => undefined)
  if (operatorUserId)
    await payload
      .delete({ collection: 'users', id: operatorUserId, overrideAccess: true })
      .catch(() => undefined)
  delete process.env.WEBHOOK_SECRET_RC415_OLD
  delete process.env.WEBHOOK_SECRET_RC415_NEW
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('RC4-15 fault injection: jobs (#83)', () => {
  it('(a) exactly-once under contention: two concurrent in-process runners, then a sequential drain', async () => {
    // The whole leg repeats 3× with fresh batches: the RC4-15 deadlock
    // was probabilistic, so one clean round is not the proof.
    for (let round = 0; round < 3; round++) {
      const ids = await queueHeartbeats(6)
      // The run is scoped to THIS test's jobs (where id-in): the shared
      // acceptance database carries other suites' pending operations
      // jobs, and an unscoped queue run drains all of them (the
      // production worker does exactly that, continuously, by design —
      // it is not what this leg measures).
      // The heartbeat task's concurrency key is a constant
      // ('operations.heartbeat'), so at most one heartbeat executes per
      // run — the drain cycles below are the production polling shape.
      // Both runners go through runQueueOnce: the per-queue advisory
      // lock serializes them, so BOTH must fulfill — any rejection
      // (e.g. a 40P01 deadlock, the RC4-15 defect) fails the leg.
      const runScoped = () =>
        runQueueOnce(payload, {
          queue: OPERATIONS_QUEUE,
          limit: 10,
          where: { id: { in: ids } },
        })
      const settled = await Promise.allSettled([runScoped(), runScoped()])
      for (const outcome of settled) {
        expect(
          outcome.status,
          outcome.status === 'rejected'
            ? `round ${round} runner rejected: ${String((outcome.reason as Error)?.message ?? outcome.reason).slice(0, 300)}`
            : `round ${round} runner fulfilled`,
        ).toBe('fulfilled')
      }
      // Sequential drain, mirroring the worker's polling cycles.
      for (let cycle = 0; cycle < 8; cycle++) {
        const rows = await Promise.all(ids.map((id) => jobRow(id)))
        if (rows.every((row) => row.completedAt)) break
        await runQueueOnce(payload, {
          queue: OPERATIONS_QUEUE,
          limit: 10,
          sequential: true,
          where: { id: { in: ids } },
        })
      }
      await expectExactlyOnce(ids)
    }
  }, 300_000)

  it('(a2) exactly-once under contention: two concurrent OS processes, then a sequential drain', async () => {
    const ids = await queueHeartbeats(6)
    const tsxCLI = path.resolve('node_modules/tsx/dist/cli.mjs')
    const helper = path.resolve('tests/helpers/rc415-claim-process.ts')
    const childOptions = { encoding: 'utf8' as const, env: process.env, timeout: 300_000 }
    // The helper drains through runQueueOnce, so the per-queue advisory
    // lock serializes the two processes: BOTH must report
    // CLAIM_RUN_DONE. A CLAIM_RUN_ERROR from either (the RC4-15
    // deadlock outcome) fails the leg.
    const [first, second] = await Promise.all([
      runProcess(process.execPath, [tsxCLI, helper, ids.join(',')], childOptions),
      runProcess(process.execPath, [tsxCLI, helper, ids.join(',')], childOptions),
    ])
    console.log(
      `RC415 cross-process claimant outcomes: [${first.stdout.trim().split('\n').pop()}] [${second.stdout.trim().split('\n').pop()}]`,
    )
    expect(first.stdout).toContain('CLAIM_RUN_DONE')
    expect(first.stdout).not.toContain('CLAIM_RUN_ERROR')
    expect(second.stdout).toContain('CLAIM_RUN_DONE')
    expect(second.stdout).not.toContain('CLAIM_RUN_ERROR')
    for (let cycle = 0; cycle < 8; cycle++) {
      const rows = await Promise.all(ids.map((id) => jobRow(id)))
      if (rows.every((row) => row.completedAt)) break
      await runQueueOnce(payload, {
        queue: OPERATIONS_QUEUE,
        limit: 10,
        sequential: true,
        where: { id: { in: ids } },
      })
    }
    await expectExactlyOnce(ids)
  }, 370_000)

  it('(b) media-variant stale-claim recovery resets a killed worker’s job, then terminates it past the budget', async () => {
    // Corpse of a killed worker: a real queued media-variant-generate
    // job flipped to processing:true with an old updatedAt (the row
    // shape src/modules/media/tasks.ts queues and reconciles).
    const queued = await payload.jobs.queue({
      task: 'media-variant-generate',
      input: { idempotencyKey: `rc415-corpse-${RUN}` },
      queue: 'media',
    })
    const corpseId = String(queued.id)
    createdJobIds.push(corpseId)
    await payload.update({
      collection: 'payload-jobs',
      id: corpseId,
      data: { processing: true } as never,
      overrideAccess: true,
    })
    await ageJobRow(corpseId)

    const recovered = await recoverStaleMediaVariantJobs(payload as never, 60_000)
    expect(recovered).toBeGreaterThanOrEqual(1)
    const reset = await jobRow(corpseId)
    expect(reset.processing).toBe(false)
    expect(reset.totalTried).toBe(1)
    expect(reset.waitUntil).toBeTruthy()
    expect(new Date(String(reset.waitUntil)).getTime()).toBeGreaterThan(Date.now())

    // Second corpse already at the 4-attempt budget: the reconciler
    // terminates it instead of resetting it forever.
    const doomed = await payload.jobs.queue({
      task: 'media-variant-generate',
      input: { idempotencyKey: `rc415-doomed-${RUN}` },
      queue: 'media',
    })
    const doomedId = String(doomed.id)
    createdJobIds.push(doomedId)
    await payload.update({
      collection: 'payload-jobs',
      id: doomedId,
      data: { processing: true, totalTried: 4 } as never,
      overrideAccess: true,
    })
    await ageJobRow(doomedId)

    const recoveredDoomed = await recoverStaleMediaVariantJobs(payload as never, 60_000)
    expect(recoveredDoomed).toBeGreaterThanOrEqual(1)
    const terminal = await jobRow(doomedId)
    expect(terminal.processing).toBe(false)
    expect(terminal.hasError).toBe(true)
    expect((terminal.error as any)?.name).toBe('StaleClaimRecoveryExhausted')
  }, 120_000)

  it('(c) operations job stranded by a mid-job kill is reclaimed, and its concurrency key is un-poisoned', async () => {
    // Corpse: an operations-heartbeat job claimed (processing:true) by
    // a worker that was then killed mid-job; updatedAt is an hour old.
    const queued = await payload.jobs.queue({
      task: 'operations-heartbeat',
      input: {},
      queue: OPERATIONS_QUEUE,
    })
    const corpseId = String(queued.id)
    createdJobIds.push(corpseId)
    const directory = await mkdtemp(path.join(tmpdir(), 'rc415-killed-heartbeat-'))
    const marker = path.join(directory, 'handler')
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'tests/helpers/rc415-pause-claimed-heartbeat.ts', corpseId, marker],
      { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr?.on('data', (bytes) => {
      stderr = (stderr + String(bytes)).slice(-4000)
    })
    const exited = new Promise<{ signal: string | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (_code, signal) => resolve({ signal }))
    })
    try {
      await Promise.race([
        exited.then(() => {
          throw new Error('Worker exited before claiming job: ' + stderr)
        }),
        (async () => {
          for (let elapsed = 0; elapsed < 30_000; elapsed += 100) {
            const message = await readFile(marker, 'utf8').catch(() => null)
            if (message === 'handler-entered\n') return
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          throw new Error('Worker never entered the claimed handler: ' + stderr)
        })(),
      ])
      expect((await jobRow(corpseId)).processing).toBe(true)
      expect(child.kill('SIGKILL')).toBe(true)
      expect((await exited).signal).toBe('SIGKILL')
      expect((await jobRow(corpseId)).processing).toBe(true)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited.catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
    // Fast-forward the persisted age only; the claim was made by the killed child.
    await ageJobRow(corpseId)

    // Witnesses alongside the corpse:
    // - one LIVE heartbeat job (same task, same constant concurrency
    //   key 'operations.heartbeat') — under RC4-15's defective behavior
    //   the corpse poisoned this key and the live job could never run;
    // - one execution-outbox-handle job (per-event concurrency key)
    //   for a real recorded event with a succeeding handler.
    const liveIds = await queueHeartbeats(1)
    const witnessType = `rc415.witness${RUN.replace(/-/g, '')}` as const
    registerExecutionHandler(witnessType, async () => undefined)
    const witnessRecord = await recordExecutionEvent(payload as never, {
      siteId,
      tenantId: siteId,
      actor: { kind: 'system', id: null },
      eventType: witnessType,
      idempotencyKey: `rc415-witness-${RUN}`,
      privacyClass: 'internal',
      payload: { marker: RUN },
    })
    const witnessEventId = String((witnessRecord.event as any).id)
    createdEventIds.push(witnessEventId)
    const witnessJob = await payload.jobs.queue({
      task: 'execution-outbox-handle',
      input: { eventId: witnessEventId },
      queue: EXECUTION_QUEUE,
    })
    const witnessJobId = String(witnessJob.id)
    createdJobIds.push(witnessJobId)

    // The production composition, replicated from
    // src/scripts/run-jobs-worker.ts's default profile: the drain goes
    // through runQueueOnce with recoverStaleOperationsJobs as its
    // beforeRun hook, restricted to registered tasks/workflows. The
    // run's where is additionally id-scoped to this test's jobs: the
    // shared acceptance database carries other suites' pending
    // operations jobs, which the production worker would drain by
    // design; the leg measures the reconciler + claim step's treatment
    // of the corpse, not a full drain. (The reconciler itself is NOT
    // id-scoped — exactly as in production.)
    const registeredTasks = (payload.config.jobs.tasks ?? []).map(({ slug }) => slug)
    const registeredWorkflows = (payload.config.jobs.workflows ?? []).map(({ slug }) => slug)
    const registrations: any[] = []
    if (registeredTasks.length) registrations.push({ taskSlug: { in: registeredTasks } })
    if (registeredWorkflows.length)
      registrations.push({ workflowSlug: { in: registeredWorkflows } })
    const scopedIds = [corpseId, witnessJobId, ...liveIds]
    let firstSweepRecovered: number | undefined
    const drainOnce = () =>
      runQueueOnce(payload, {
        queue: OPERATIONS_QUEUE,
        limit: 10,
        sequential: true,
        where: {
          and: [
            registrations.length ? { or: registrations } : { id: { exists: false } },
            { id: { in: scopedIds } },
          ],
        } as never,
        beforeRun: async () => {
          const recovered = await recoverStaleOperationsJobs(payload as never, 60_000)
          if (firstSweepRecovered === undefined) firstSweepRecovered = recovered
        },
      })
    // The worker polls: cycles repeat. The reset corpse carries a ~1s
    // waitUntil backoff (2^0), so cycles poll with a short sleep until
    // it becomes due and runs — waitUntil is never edited directly.
    for (let cycle = 0; cycle < 8; cycle++) {
      await drainOnce()
      const rows = await Promise.all(scopedIds.map((id) => jobRow(id)))
      if (rows.every((row) => row.completedAt)) break
      await new Promise((resolve) => setTimeout(resolve, 400))
    }

    // The first reconciler sweep reclaimed at least the corpse.
    expect(firstSweepRecovered).toBeGreaterThanOrEqual(1)

    // The corpse was reclaimed and then ran to completion: one
    // recovery attempt consumed (totalTried 1) plus one successful
    // run (totalTried 2), with exactly one succeeded log entry.
    const corpse = await jobRow(corpseId)
    expect(corpse.processing).toBe(false)
    expect(corpse.completedAt).toBeTruthy()
    expect(corpse.hasError).toBe(false)
    expect(Number(corpse.totalTried ?? 0)).toBe(2)
    const corpseSucceeded = (corpse.log ?? []).filter((entry: any) => entry.state === 'succeeded')
    expect(corpseSucceeded).toHaveLength(1)

    // The key is un-poisoned: the LIVE heartbeat behind the corpse's
    // concurrency key completed too, on its first try.
    const live = await jobRow(liveIds[0])
    expect(live.completedAt).toBeTruthy()
    expect(live.hasError).toBe(false)
    expect(Number(live.totalTried ?? 0)).toBe(1)

    // The witness is unchanged: it completed and its event processed.
    const witness = await jobRow(witnessJobId)
    expect(witness.completedAt).toBeTruthy()
    expect(witness.hasError).toBe(false)
    const witnessEvent = (await payload.findByID({
      collection: 'execution-events' as never,
      id: witnessEventId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(witnessEvent.state).toBe('processed')

    // Terminal sub-case: a second corpse already at the 4-attempt
    // recovery budget is terminated by a single reconciler call
    // instead of being reset forever — and a fresh live heartbeat
    // behind the same key still completes in the drain.
    const doomed = await payload.jobs.queue({
      task: 'operations-heartbeat',
      input: {},
      queue: OPERATIONS_QUEUE,
    })
    const doomedId = String(doomed.id)
    createdJobIds.push(doomedId)
    await payload.update({
      collection: 'payload-jobs',
      id: doomedId,
      data: { processing: true, totalTried: 4 } as never,
      overrideAccess: true,
    })
    await ageJobRow(doomedId)

    const terminalSweep = await recoverStaleOperationsJobs(payload as never, 60_000)
    expect(terminalSweep).toBeGreaterThanOrEqual(1)
    const terminal = await jobRow(doomedId)
    expect(terminal.processing).toBe(false)
    expect(terminal.hasError).toBe(true)
    expect((terminal.error as any)?.name).toBe('StaleClaimRecoveryExhausted')

    const afterTerminalIds = await queueHeartbeats(1)
    for (let cycle = 0; cycle < 8; cycle++) {
      await runQueueOnce(payload, {
        queue: OPERATIONS_QUEUE,
        limit: 10,
        sequential: true,
        where: { id: { in: afterTerminalIds } },
      })
      const row = await jobRow(afterTerminalIds[0])
      if (row.completedAt) break
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    const afterTerminal = await jobRow(afterTerminalIds[0])
    expect(afterTerminal.completedAt).toBeTruthy()
    expect(afterTerminal.hasError).toBe(false)
    expect(Number(afterTerminal.totalTried ?? 0)).toBe(1)
  }, 180_000)

  it('(f) runByID guard: a claimed job is refused untouched, an unclaimed job runs once, a completed job is refused', async () => {
    const ids = await queueHeartbeats(1)
    const jobId = ids[0]

    // Claimed (processing:true, fresh claim): the guard must refuse
    // WITHOUT calling runByID — the row stays exactly as claimed.
    await payload.update({
      collection: 'payload-jobs',
      id: jobId,
      data: { processing: true } as never,
      overrideAccess: true,
    })
    const refused = await runJobByIdOnce(payload, jobId)
    expect(refused).toEqual({ ran: false, reason: 'already-claimed' })
    const claimed = await jobRow(jobId)
    expect(claimed.processing).toBe(true)
    expect(Number(claimed.totalTried ?? 0)).toBe(0)
    expect(claimed.completedAt).toBeFalsy()
    expect(claimed.log ?? []).toHaveLength(0)

    // Released: the same job now runs through the guard, once.
    await payload.update({
      collection: 'payload-jobs',
      id: jobId,
      data: { processing: false } as never,
      overrideAccess: true,
    })
    const ran = await runJobByIdOnce(payload, jobId)
    expect(ran.ran).toBe(true)
    const completed = await jobRow(jobId)
    expect(completed.completedAt).toBeTruthy()
    expect(completed.hasError).toBe(false)
    expect(Number(completed.totalTried ?? 0)).toBe(1)

    // Completed: a second guarded call refuses instead of re-executing
    // (raw runByID would have run it again).
    const refusedAgain = await runJobByIdOnce(payload, jobId)
    expect(refusedAgain).toEqual({ ran: false, reason: 'already-completed' })
    const stillCompleted = await jobRow(jobId)
    expect(Number(stillCompleted.totalTried ?? 0)).toBe(1)
  }, 120_000)

  it('(d) execution outbox: a non-retryable handler error lands the event in dead-letter with lastError', async () => {
    const eventType = `rc415.deadletter${RUN.replace(/-/g, '')}` as const
    registerExecutionHandler(eventType, async () => {
      throw new ExecutionError(`rc415 non-retryable failure ${RUN}`, 'rc415_non_retryable', false)
    })
    const recorded = await recordExecutionEvent(payload as never, {
      siteId,
      tenantId: siteId,
      actor: { kind: 'system', id: null },
      eventType,
      idempotencyKey: `rc415-outbox-${RUN}`,
      privacyClass: 'internal',
      payload: { marker: RUN },
    })
    const eventId = String((recorded.event as any).id)
    createdEventIds.push(eventId)

    const outboxJob = await payload.jobs.queue({
      task: 'execution-outbox-handle',
      input: { eventId },
      queue: EXECUTION_QUEUE,
    })
    // Id-scoped run: EXECUTION_QUEUE is the operations queue, which
    // the shared database also fills with other suites' pending jobs.
    await payload.jobs.run({
      queue: EXECUTION_QUEUE,
      limit: 10,
      where: { id: { in: [String(outboxJob.id)] } },
    })

    const stored = (await payload.findByID({
      collection: 'execution-events' as never,
      id: eventId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(stored.state).toBe('dead-letter')
    expect(stored.attempts).toBe(1)
    expect(String(stored.lastError)).toContain(`rc415 non-retryable failure ${RUN}`)
  }, 120_000)
})

describe('RC4-15 fault injection: webhooks (#84)', () => {
  it('(e) webhook secret rotation: pre-rotation deliveries verify under the NEW secret after rotation (no grace window)', async () => {
    const sub = await payload.create({
      collection: 'webhook-subscriptions',
      data: {
        id: randomUUID(),
        site: siteId,
        target,
        events: ['content.created'],
        status: 'active',
        secretRef: OLD_REF,
        failureCount: 3,
      },
      overrideAccess: true,
    } as never)
    const subId = String(sub.id)
    createdSubscriptionIds.push(subId)

    const enqueueForSub = async (marker: string) => {
      const event = createExecutionEvent({
        siteId,
        tenantId: siteId,
        actor: { kind: 'system', id: null },
        eventType: 'content.created',
        idempotencyKey: `rc415-hook-${marker}-${RUN}`,
        privacyClass: 'public',
        payload: { contentId: `rc415-${marker}-${RUN}` },
        id: `evt-${randomUUID()}`,
      })
      await enqueueWebhookDeliveries(payload as never, event)
      const deliveries = await payload.find({
        collection: 'webhook-deliveries',
        where: {
          and: [{ subscription: { equals: subId } }, { eventId: { equals: event.id } }],
        },
        limit: 1,
        overrideAccess: true,
      })
      const delivery = deliveries.docs[0] as any
      expect(delivery).toBeTruthy()
      createdDeliveryIds.push(String(delivery.id))
      return String(delivery.id)
    }
    const getSubscription = () =>
      payload.findByID({
        collection: 'webhook-subscriptions',
        id: subId,
        overrideAccess: true,
      }) as Promise<any>

    // Baseline: a delivery under the OLD secret verifies as OLD.
    const baselineId = await enqueueForSub('baseline')
    const baseline = await deliverWebhook(payload as never, baselineId)
    expect(baseline.state).toBe('delivered')
    expect(verifiedWith(receiverHits[receiverHits.length - 1])).toBe('old')

    // Enqueued BEFORE rotation; delivered only after it.
    const preRotationId = await enqueueForSub('pre-rotation')

    // The successful baseline delivery reset the failure counter, so
    // re-seed it: the rotation assertion below must prove the ROUTE
    // resets failureCount, not the earlier delivery.
    await payload.update({
      collection: 'webhook-subscriptions',
      id: subId,
      data: { failureCount: 3 } as never,
      overrideAccess: true,
    })
    expect((await getSubscription()).failureCount).toBe(3)

    // Rotate through the REAL admin route with the operator session.
    const rotate = (secretRef: string) =>
      adminIntegrationsPOST(
        new Request('http://localhost:3000/api/admin/integrations', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: operatorCookie },
          body: JSON.stringify({
            action: 'rotate-webhook-secret',
            subscriptionId: subId,
            secretRef,
          }),
        }),
      )

    const rotatedAtBefore = (await getSubscription()).rotatedAt ?? null
    const rotateRes = await rotate(NEW_REF)
    expect(rotateRes.status).toBe(200)

    const rotated = await getSubscription()
    expect(rotated.secretRef).toBe(NEW_REF)
    expect(rotated.rotatedAt).toBeTruthy()
    expect(rotated.failureCount).toBe(0)

    const audits = await payload.find({
      collection: 'integration-audit-events',
      where: { action: { equals: 'webhook.secret_rotated' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    expect(
      (audits.docs as any[]).some(
        (doc) => (doc.subject as any)?.subscriptionId === subId && doc.outcome === 'allowed',
      ),
    ).toBe(true)

    // The pre-rotation delivery now verifies under NEW and NOT under
    // OLD: secrets resolve at delivery time, with no grace window.
    const delivered = await deliverWebhook(payload as never, preRotationId)
    expect(delivered.state).toBe('delivered')
    const hit = receiverHits[receiverHits.length - 1]
    expect(verifiedWith(hit)).toBe('new')
    expect(
      verifyWebhookDeliverySignature({ raw: hit.raw, signature: hit.signature, secret: OLD_SECRET })
        .valid,
    ).toBe(false)

    // Failure path 1: rotating to an unresolvable secretRef → 422 and
    // the row is untouched.
    const unresolvable = await rotate(MISSING_REF)
    expect(unresolvable.status).toBe(422)
    const afterUnresolvable = await getSubscription()
    expect(afterUnresolvable.secretRef).toBe(NEW_REF)
    expect(afterUnresolvable.rotatedAt).toBe(rotated.rotatedAt)

    // Failure path 2: the receiver rejects the verify challenge →
    // 422 (verify-before-activate) and the row is untouched.
    rejectVerifyChallenges = true
    try {
      const rejected = await rotate(OLD_REF)
      expect(rejected.status).toBe(422)
    } finally {
      rejectVerifyChallenges = false
    }
    const afterRejected = await getSubscription()
    expect(afterRejected.secretRef).toBe(NEW_REF)
    expect(afterRejected.rotatedAt).toBe(rotated.rotatedAt)
    void rotatedAtBefore
  }, 180_000)
})
