import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import config from '../payload.config'
import { getPayload, type Where } from 'payload'

import { runOperationsQueueOnce, runQueueOnce } from '../modules/operations/job-runner'
import {
  DEFAULT_TMP_SWEEP_MIN_AGE_MS,
  sweepStrandedTempDirs,
} from '../modules/operations/tmp-sweep'

const pollInterval = Number(process.env.WORKER_POLL_INTERVAL_MS ?? 10_000)
const mediaStaleClaimMs = Number(process.env.MEDIA_STALE_CLAIM_MS ?? 15 * 60_000)
const operationsStaleClaimMs = Number(process.env.OPERATIONS_STALE_CLAIM_MS ?? 15 * 60_000)
const heartbeatFile = process.env.WORKER_HEARTBEAT_FILE ?? '/tmp/renegade-worker/heartbeat.json'
const workerProfile = process.env.WORKER_PROFILE ?? 'default'
const videoJobConcurrency = Number(process.env.VIDEO_JOB_CONCURRENCY ?? 1)
const workerId = `worker-${randomUUID()}`

if (!Number.isInteger(pollInterval) || pollInterval < 1_000 || pollInterval > 60_000) {
  throw new Error('WORKER_POLL_INTERVAL_MS must be an integer between 1000 and 60000')
}
if (
  !Number.isInteger(mediaStaleClaimMs) ||
  mediaStaleClaimMs < 1_000 ||
  mediaStaleClaimMs > 24 * 60 * 60_000
) {
  throw new Error('MEDIA_STALE_CLAIM_MS must be an integer between 1000 and 86400000')
}
if (
  !Number.isInteger(operationsStaleClaimMs) ||
  operationsStaleClaimMs < 1_000 ||
  operationsStaleClaimMs > 24 * 60 * 60_000
) {
  throw new Error('OPERATIONS_STALE_CLAIM_MS must be an integer between 1000 and 86400000')
}

if (
  workerProfile === 'media-heavy' &&
  (!Number.isInteger(videoJobConcurrency) || videoJobConcurrency < 1 || videoJobConcurrency > 4)
) {
  throw new Error('VIDEO_JOB_CONCURRENCY must be an integer between 1 and 4')
}

const payload = await getPayload({ config })

// PERF-11 F-B8: reap temp directories stranded by SIGKILLed/crashed
// pipeline processes before the first cycle. Age-gated (default 2 h,
// WORKER_TMP_SWEEP_MIN_AGE_MS overrides) so a live sibling worker's
// in-flight directory is never touched; a sweep failure is logged and
// never blocks the worker.
{
  const parsedAge = Number(process.env.WORKER_TMP_SWEEP_MIN_AGE_MS)
  const minAgeMs =
    Number.isInteger(parsedAge) && parsedAge >= 60_000 && parsedAge <= 7 * 24 * 60 * 60_000
      ? parsedAge
      : DEFAULT_TMP_SWEEP_MIN_AGE_MS
  await sweepStrandedTempDirs({ minAgeMs })
    .then((report) => {
      if (report.removed.length || report.failures.length)
        payload.logger.info({ event: 'operations.worker.tmp_sweep', workerProfile, ...report })
    })
    .catch((error) =>
      payload.logger.error({ err: error, event: 'operations.worker.tmp_sweep_failed' }),
    )
}
// Module switches may leave durable jobs from a previously enabled profile.
// Payload permanently fails unregistered task slugs if they reach its runner;
// leave those rows queued so re-enabling the module can resume them normally.
const registeredTasks = (payload.config.jobs.tasks ?? []).map(({ slug }) => slug)
const registeredWorkflows = (payload.config.jobs.workflows ?? []).map(({ slug }) => slug)
const registrations: Where[] = []
if (registeredTasks.length) registrations.push({ taskSlug: { in: registeredTasks } })
if (registeredWorkflows.length) registrations.push({ workflowSlug: { in: registeredWorkflows } })
const registeredJobs: Where = registrations.length
  ? { or: registrations }
  : { id: { exists: false } }
let nextExternalVideoSweep = 0
let stopping = false
let timer: NodeJS.Timeout | undefined
let inFlight: Promise<void> | undefined

function logMediaFailure(error: unknown) {
  payload.logger.error({ err: error, event: 'media.worker.batch_failed', workerProfile })
}

function logOperationsFailure(error: unknown) {
  payload.logger.error({ err: error, event: 'operations.worker.batch_failed', workerProfile })
}

async function reportHeartbeat() {
  await mkdir(path.dirname(heartbeatFile), { recursive: true })
  await writeFile(
    heartbeatFile,
    JSON.stringify({ observedAt: new Date().toISOString(), pid: process.pid, workerProfile }),
  )
}

async function runMediaQueue() {
  // RC4-16: every queue drain goes through runQueueOnce, which serializes
  // drains of the same queue across worker processes/profiles behind the
  // per-queue advisory lock — the media profile and the default profile
  // both drain 'media', and that overlap is exactly what the lock is for.
  // The sweeps below keep their order relative to the drain itself: they
  // run as the beforeRun hook, inside the lock, before the run.
  await runQueueOnce(payload, {
    queue: 'media',
    limit: 2,
    sequential: true,
    where: registeredJobs,
    beforeRun: async () => {
      if (
        workerProfile !== 'audience' &&
        payload.collections['external-video-sources'] &&
        Date.now() >= nextExternalVideoSweep
      ) {
        nextExternalVideoSweep = Date.now() + 15 * 60 * 1000
        const { purgeExpiredVideoSnapshots, recheckYouTubeAuthorizations } = await import(
          '../modules/creator-studio/external-video'
        )
        await purgeExpiredVideoSnapshots(payload).catch(logMediaFailure)
        await recheckYouTubeAuthorizations(payload).catch(logMediaFailure)
      }
      if (payload.collections['media-assets']) {
        const { recoverStaleMediaQueueJobs, recoverStaleMediaVariantJobs } = await import(
          '../modules/media/tasks'
        )
        await recoverStaleMediaVariantJobs(payload as never, mediaStaleClaimMs).catch(
          logMediaFailure,
        )
        // HARD-07 F7-2: every other media-queue family gets the same
        // stale-claim sweep, plus the podcast-render reconciler that
        // existed unwired in render-service.
        await recoverStaleMediaQueueJobs(payload as never, mediaStaleClaimMs).catch(logMediaFailure)
        const { recoverStalePodcastRenderJobs } = await import(
          '../modules/podcast-studio/render-recovery'
        )
        await recoverStalePodcastRenderJobs(payload as never).catch(logMediaFailure)
      }
    },
  }).catch(logMediaFailure)
}

async function cycle(): Promise<void> {
  try {
    // RC3-EMAIL-01: dedicated account-mail profile. An account worker runs
    // ONLY the account/operational outbox sweep — it never loads audience
    // credentials, queues, or recovery, so an audience incident (flood,
    // revoked credentials, quota exhaustion) cannot consume its capacity.
    if (workerProfile === 'account') {
      if (payload.collections['email-intents']) {
        const { recoverAccountEmailOutbox } = await import('../modules/email/outbox')
        await recoverAccountEmailOutbox(payload as never)
      }
      await reportHeartbeat()
      return
    }
    if (workerProfile === 'media') {
      await runMediaQueue()
      await reportHeartbeat()
      return
    }
    if (workerProfile === 'app-build') {
      if (registeredTasks.includes('app-builder-run')) {
        const { recoverAppBuildDispatches, APP_BUILD_QUEUE } = await import(
          '../modules/app-builder/build-worker'
        )
        await recoverAppBuildDispatches(payload)
        await runQueueOnce(payload, {
          queue: APP_BUILD_QUEUE,
          limit: 1,
          where: registeredJobs,
          schedules: false,
        })
      }
      await reportHeartbeat()
      return
    }
    if (workerProfile === 'media-heavy') {
      const { recoverCreatorCaptionJobs } = await import(
        '../modules/creator-studio/caption-worker-recovery'
      )
      await recoverCreatorCaptionJobs(payload).catch((error) => {
        payload.logger.error({ err: error, event: 'creator.caption_recovery_failed' })
      })
      const { recoverCreatorMediaExports } = await import(
        '../modules/creator-studio/media-edit-exports'
      )
      await recoverCreatorMediaExports(payload).catch((error) => {
        payload.logger.error({ err: error, event: 'creator.media_export_recovery_failed' })
      })
      const { recoverInterruptedEditProxies } = await import(
        '../modules/creator-studio/edit-proxy-jobs'
      )
      const { recoverStaleVideoJobs } = await import('../modules/media/video-workflow')
      await recoverStaleVideoJobs(payload).catch(logMediaFailure)
      // This profile never handled schedules for media-heavy; schedules:
      // false preserves that behavior under runQueueOnce.
      await runQueueOnce(payload, {
        queue: 'media-heavy',
        beforeRun: () => recoverInterruptedEditProxies(payload).catch(logMediaFailure),
        limit: videoJobConcurrency,
        where: registeredJobs,
        schedules: false,
      }).catch(logMediaFailure)
      await reportHeartbeat()
      return
    }
    if (workerProfile !== 'commerce-only') {
      const { recoverStaleOperationsJobs } = await import('../modules/operations/tasks')
      // Execute a bounded batch serially: side-effect tasks retain spare database
      // connections, and all-enabled housekeeping does not starve ordinary intake.
      // The stale-claim reconciler runs as the drain's beforeRun hook so the
      // recovery and the drain it unblocks are one locked composition; the
      // reconciler never throws by design, and the defensive catch keeps a
      // recovery failure from ever becoming a drain failure.
      // HARD-07 F7-7: the operations drain is split per task class
      // inside runOperationsQueueOnce (non-email batch first, then the
      // audience-email batch) so a campaign flood cannot starve
      // editorial/webhook/outbox work.
      await runOperationsQueueOnce(payload, {
        where: registeredJobs,
        beforeRun: async () => {
          await recoverStaleOperationsJobs(payload as never, operationsStaleClaimMs).catch(
            logOperationsFailure,
          )
        },
      })
      if (payload.collections['scheduled-publish-jobs']) {
        const { reconcileScheduleWorkerJobs } = await import('../modules/editorial/scheduler')
        await reconcileScheduleWorkerJobs(payload, { workerId })
      }
      if (payload.collections['email-deliveries']) {
        const { recoverEmailOutbox } = await import('../modules/audience/tasks')
        await recoverEmailOutbox(payload)
      }
      // The audience-profile worker never touches the account outbox; the
      // default profile runs both sweeps for small single-worker installs.
      if (workerProfile !== 'audience' && payload.collections['email-intents']) {
        const { recoverAccountEmailOutbox } = await import('../modules/email/outbox')
        await recoverAccountEmailOutbox(payload as never)
      }
      if (payload.collections['social-queue-items']) {
        const { recoverSocialOutbox } = await import('../modules/social/tasks')
        await recoverSocialOutbox(payload)
      }
      if (process.env.WORKER_DELEGATE_MEDIA !== 'true') await runMediaQueue()
    }
    if (payload.collections['payment-webhook-events']) {
      const { recoverStaleCommerceJobs } = await import('../modules/commerce/tasks')
      await recoverStaleCommerceJobs(payload).catch(() => undefined)
    }
    await runQueueOnce(payload, { queue: 'commerce', limit: 1, where: registeredJobs })
    // HARD-07 F7-4: reclaim stranded analytics claims inside the drain
    // lock before the run, like the operations/media reconcilers.
    const { recoverStaleAnalyticsJobs } = await import('../modules/analytics/tasks')
    await runQueueOnce(payload, {
      queue: 'analytics',
      limit: 1,
      where: registeredJobs,
      beforeRun: async () => {
        await recoverStaleAnalyticsJobs(payload as never).catch(() => undefined)
      },
    })
    // Presence is intentionally short-lived operational state, never an analytics log.
    const stalePresence = await payload
      .find({
        collection: 'realtime-presence',
        where: { expiresAt: { less_than_equal: new Date().toISOString() } },
        limit: 100,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (stalePresence)
      for (const entry of stalePresence.docs)
        await payload.delete({
          collection: 'realtime-presence',
          id: entry.id,
          overrideAccess: true,
        } as never)
    await reportHeartbeat()
  } catch (error) {
    payload.logger.error({ err: error, event: 'operations.worker.cycle_failed' })
  } finally {
    if (!stopping) timer = setTimeout(startCycle, pollInterval)
  }
}

function startCycle() {
  inFlight = cycle()
  return inFlight
}

async function shutdown(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  if (timer) clearTimeout(timer)
  payload.logger.info({ event: 'operations.worker.stopping', signal })
  const deadline = setTimeout(() => {
    payload.logger.error({ event: 'operations.worker.shutdown_deadline', signal, workerProfile })
    process.exit(1)
  }, 25_000)
  try {
    await inFlight
    await payload.destroy()
  } finally {
    clearTimeout(deadline)
  }
  process.exit(0)
}

process.once('SIGTERM', () => void shutdown('SIGTERM'))
process.once('SIGINT', () => void shutdown('SIGINT'))
await startCycle()
