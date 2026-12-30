import { queueJobGuarded } from './job-admission'
import { jobsQueueScheduleGuard } from './job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload task request types are collection-polymorphic. */
import type { TaskConfig } from 'payload'
import {
  ExecutionError,
  EXECUTION_QUEUE,
  safeExecutionError,
  type ExecutionEvent,
} from '../execution/contracts'
import { executionHandlerFor } from '../execution/service'
import { extensionCommerceDeliverTask } from '../extensions/commerce-tasks'
import {
  extensionWorkflowDispatchTask,
  extensionWorkflowRunTask,
} from '../extensions/workflow-tasks'
import { deliverWebhook, enqueueWebhookDeliveries } from '../integrations/webhooks'
import { processIndexingExecutionEvent } from '../public/indexing'
import { loadConfig } from '../core/config'
import { logOperationalEvent } from '../core/observability'
import { runHostNativeOperationalBackup, runOperationalBackupJob } from './backup-job'
import { loadBackupDestinationConfig } from './guided-operations'
import { pruneExpiredAuditEvents } from './audit-retention'
import { recordQueueDepthSamples } from './queue-history'
import { deliverQueueAlerts } from './queue-alerts'
import { migrationImportRunTask } from '../portability/migration/tasks'

export const OPERATIONS_QUEUE = 'operations'

type HeartbeatTask = {
  input: Record<string, never>
  output: { observedAt: string; version: string }
}

type ForcedFailureTask = {
  input: { marker: string }
  output: Record<string, never>
}

export const operationalHeartbeatTask: TaskConfig<HeartbeatTask> = {
  slug: 'operations-heartbeat',
  label: 'Operations heartbeat',
  inputSchema: [],
  outputSchema: [
    { name: 'observedAt', type: 'date', required: true },
    { name: 'version', type: 'text', required: true },
  ],
  retries: 0,
  concurrency: () => 'operations.heartbeat',
  schedule: [
    {
      cron: '*/5 * * * *',
      queue: OPERATIONS_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }) => {
    const observedAt = new Date().toISOString()
    const version = process.env.APP_VERSION ?? '0.5.6-dev'
    req.payload.logger.info({ event: 'operations.job.heartbeat', observedAt, version })
    return { output: { observedAt, version } }
  },
}

export const forcedFailureTask: TaskConfig<ForcedFailureTask> = {
  slug: 'operations-forced-failure',
  label: 'Operations retry proof',
  inputSchema: [{ name: 'marker', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 100, type: 'exponential' } },
  concurrency: ({ input }) => `operations.forced-failure:${String(input.marker)}`,
  handler: async ({ input, job, req }) => {
    req.payload.logger.warn({
      event: 'operations.job.forced_failure',
      jobId: job.id,
      marker: input.marker,
      attempt: (job.totalTried ?? 0) + 1,
    })
    throw new Error('Intentional operations retry proof failure')
  },
  onFail: async ({ job, req }) => {
    req.payload.logger.error({
      event: 'operations.job.attempt_failed',
      jobId: job.id,
      attempt: (job.totalTried ?? 0) + 1,
    })
    // HARD-14 / HC-137: the drill fixture also proves the HC-110
    // envelope flows through a real failure path.
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.job.forced_failure',
      outcome: 'failed',
      errorCode: 'intentional_failure',
      detail: { attempt: (job.totalTried ?? 0) + 1 },
    })
  },
}

export const executionOutboxDispatchTask = {
  slug: 'execution-outbox-dispatch',
  label: 'Dispatch durable execution outbox',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 250, type: 'exponential' } },
  concurrency: () => 'execution.outbox.dispatch',
  schedule: [
    {
      cron: '*/10 * * * * *',
      queue: EXECUTION_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: any }) => {
    const events = await req.payload.find({
      collection: 'execution-events' as never,
      where: { state: { in: ['ready', 'retrying'] } },
      limit: 100,
      sort: 'createdAt',
      depth: 0,
      overrideAccess: true,
    } as never)
    for (const event of events.docs as unknown as ExecutionEvent[]) {
      const job = await queueJobGuarded(req.payload, {
        task: 'execution-outbox-handle',
        input: { eventId: event.id },
        queue: EXECUTION_QUEUE,
      })
      await req.payload.update({
        collection: 'execution-events' as never,
        id: event.id,
        data: { state: 'dispatched', jobId: job.id } as never,
        overrideAccess: true,
      } as never)
    }
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'execution.outbox.dispatched',
      outcome: 'succeeded',
      detail: { dispatched: events.docs.length },
    })
    return { output: {} }
  },
} as unknown as TaskConfig

export const executionOutboxHandleTask = {
  slug: 'execution-outbox-handle',
  label: 'Handle durable execution event',
  inputSchema: [{ name: 'eventId', type: 'text', required: true }],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 250, type: 'exponential' } },
  concurrency: ({ input }: { input: { eventId: string } }) => `execution.event:${input.eventId}`,
  handler: async ({ input, req }: { input: { eventId: string }; req: any }) => {
    const raw = (await req.payload.findByID({
      collection: 'execution-events' as never,
      id: input.eventId,
      depth: 0,
      overrideAccess: true,
    } as never)) as Record<string, any>
    if (!raw) return { output: {} }
    const siteId =
      typeof raw.siteId === 'string'
        ? raw.siteId
        : typeof raw.site === 'object' && raw.site
          ? raw.site.id
          : String(raw.site ?? '')
    const event = { ...raw, siteId } as unknown as ExecutionEvent & {
      state: string
      attempts: number
    }
    if (event.state === 'processed' || event.state === 'cancelled' || event.state === 'dead-letter')
      return { output: {} }
    try {
      await enqueueWebhookDeliveries(req.payload, event)
      if (event.eventType === 'discovery.indexing.changed')
        await processIndexingExecutionEvent(req.payload, event)
      const handler = executionHandlerFor(event.eventType)
      if (handler) await handler(event)
      await req.payload.update({
        collection: 'execution-events' as never,
        id: event.id,
        data: {
          state: 'processed',
          attempts: Number(event.attempts ?? 0) + 1,
          lastError: null,
        } as never,
        overrideAccess: true,
      } as never)
      logOperationalEvent({
        actorClass: 'worker',
        siteId: siteId || null,
        operation: 'execution.outbox.handled',
        outcome: 'succeeded',
        detail: { eventType: event.eventType },
      })
    } catch (error) {
      const retryable = error instanceof ExecutionError ? error.retryable : true
      await req.payload.update({
        collection: 'execution-events' as never,
        id: event.id,
        data: {
          state: retryable ? 'retrying' : 'dead-letter',
          attempts: Number(event.attempts ?? 0) + 1,
          lastError: safeExecutionError(error),
        } as never,
        overrideAccess: true,
      } as never)
      logOperationalEvent({
        actorClass: 'worker',
        siteId: siteId || null,
        operation: 'execution.outbox.handled',
        outcome: 'failed',
        errorCode: retryable ? 'handler_error' : 'handler_dead_letter',
        detail: { eventType: event.eventType },
      })
      if (retryable) throw error
    }
    return { output: {} }
  },
} as unknown as TaskConfig

export const webhookDeliveryDispatchTask = {
  slug: 'webhook-delivery-dispatch',
  label: 'Deliver outbound webhooks',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 250, type: 'exponential' } },
  concurrency: () => 'integrations.webhooks.dispatch',
  schedule: [
    {
      cron: '*/10 * * * * *',
      queue: EXECUTION_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: any }) => {
    const deliveries = await req.payload.find({
      collection: 'webhook-deliveries' as never,
      where: {
        and: [
          { state: { in: ['queued', 'retrying'] } },
          {
            or: [
              { nextAttemptAt: { exists: false } },
              { nextAttemptAt: { less_than_equal: new Date().toISOString() } },
            ],
          },
        ],
      },
      limit: 100,
      sort: 'createdAt',
      depth: 0,
      overrideAccess: true,
    } as never)
    for (const delivery of deliveries.docs) await deliverWebhook(req.payload, String(delivery.id))
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'integrations.webhooks.dispatched',
      outcome: 'succeeded',
      detail: { attempted: deliveries.docs.length },
    })
    return { output: {} }
  },
} as unknown as TaskConfig

type OperationalBackupTask = {
  input: Record<string, never>
  output: { status: string; backupRoot?: string; message?: string; totalBytes?: number }
}

/**
 * RC4-13: the owner-authorized operational backup job. Enqueued only
 * through the owner-gated backup-run route; runs the host-native
 * backup flow (backup-job.ts) under the advisory execution lock, so a
 * second concurrent run completes as `refused` instead of overlapping.
 * No schedule: backups are owner-initiated, never silent.
 */
export const operationalBackupTask: TaskConfig<OperationalBackupTask> = {
  slug: 'operations-backup',
  label: 'Operational backup',
  inputSchema: [],
  outputSchema: [
    { name: 'status', type: 'text', required: true },
    { name: 'backupRoot', type: 'text' },
    { name: 'message', type: 'text' },
    { name: 'totalBytes', type: 'number' },
  ],
  retries: 0,
  concurrency: () => 'operations.backup',
  handler: async ({ req }) => {
    const appConfig = loadConfig()
    const result = await runOperationalBackupJob(req.payload as never, async () => {
      const destination = await loadBackupDestinationConfig(appConfig.storage.mediaDir)
      if (!destination)
        throw new Error(
          'No backup destination is configured. Set where backups go in guided operations before running a backup.',
        )
      const { backupRoot, manifest } = await runHostNativeOperationalBackup({
        databaseUrl: appConfig.databaseUrl,
        mediaDir: appConfig.storage.mediaDir,
        outputParent: destination.localPath,
        destination:
          destination.kind === 'operator-configured-remote'
            ? { kind: 'operator-configured-remote', remoteType: destination.remoteType }
            : { kind: 'local-disk' },
        version: appConfig.version,
        buildSha: appConfig.buildSha ?? null,
      })
      return { backupRoot, totalBytes: manifest.totals.bytes }
    })
    if (result.status === 'refused') {
      req.payload.logger.warn({ event: 'operations.job.backup_refused' })
      logOperationalEvent({
        actorClass: 'worker',
        operation: 'operations.backup.completed',
        outcome: 'denied',
      })
      return { output: { status: 'refused', message: result.message } }
    }
    req.payload.logger.info({
      event: 'operations.job.backup_completed',
      backupRoot: result.backupRoot,
    })
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.backup.completed',
      outcome: 'succeeded',
      detail: { totalBytes: result.totalBytes ?? null },
    })
    return {
      output: { status: 'completed', backupRoot: result.backupRoot, totalBytes: result.totalBytes },
    }
  },
}

/**
 * RC4-16 (area #83): recover operations-queue jobs whose worker died
 * after claiming them. Payload's runner only claims rows with
 * processing=false and has no stale-claim timeout, so a worker killed
 * mid-run leaves the job claimed forever — and because Payload builds
 * its claim-time concurrency exclusion set from processing=true rows,
 * the stranded row permanently poisons its concurrencyKey: no later
 * job with the same key can ever run (RC4-15 leg (c) proved this for
 * the operations heartbeat). Media variants and commerce already reset
 * stale claims for their own families; this is the operations-queue
 * reconciler, run by the jobs worker before every operations drain
 * (see runQueueOnce's beforeRun hook in the worker).
 *
 * `updatedAt` is a claim-age proxy, not a heartbeat: Payload does not
 * touch the row while a handler runs, so a job whose handler
 * legitimately runs longer than the stale threshold would look exactly
 * like a corpse. Any future operations-queue task with handler runtime
 * above the threshold needs a threshold entry here (as
 * operations-backup has, at 6h) or its own queue.
 *
 * The recovery budget is a uniform 4 attempts across operations tasks:
 * unlike media (whose tasks all declare retries attempts: 4), the
 * heartbeat and backup tasks declare retries: 0, so mirroring each
 * task's own retry config would give exactly the tasks with the
 * longest-lived side effects no recovery budget at all. Each reset
 * consumes one attempt with exponential backoff as waitUntil; a job
 * that exhausts the budget is marked hasError — terminal in Payload's
 * claim query — instead of looping forever.
 */
const STALE_CLAIM_RECOVERY_MAX_ATTEMPTS = 4
const OPERATIONS_BACKUP_STALE_MS = 6 * 60 * 60_000

export async function recoverStaleOperationsJobs(
  payload: {
    find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
    update: (...args: never[]) => Promise<unknown>
    collections?: Record<string, unknown>
  },
  staleMs = 15 * 60_000,
): Promise<number> {
  if (!payload.collections?.['payload-jobs']) return 0
  const now = Date.now()
  const threshold = new Date(now - staleMs).toISOString()
  const backupThreshold = new Date(now - OPERATIONS_BACKUP_STALE_MS).toISOString()

  const findStale = (where: Record<string, unknown>) =>
    payload
      .find({
        collection: 'payload-jobs',
        where,
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)

  const stale = await findStale({
    and: [
      { queue: { equals: OPERATIONS_QUEUE } },
      { processing: { equals: true } },
      { updatedAt: { less_than_equal: threshold } },
      { completedAt: { exists: false } },
      { taskSlug: { not_equals: 'operations-backup' } },
    ],
  })
  if (!stale) return 0
  const staleBackups = await findStale({
    and: [
      { queue: { equals: OPERATIONS_QUEUE } },
      { processing: { equals: true } },
      { updatedAt: { less_than_equal: backupThreshold } },
      { completedAt: { exists: false } },
      { taskSlug: { equals: 'operations-backup' } },
    ],
  })

  let recovered = 0
  for (const job of [...stale.docs, ...(staleBackups?.docs ?? [])]) {
    const totalTried = Number(job.totalTried ?? 0)
    // Payload stores job errors as a JSON object ({ name, message, ... });
    // a plain string fails the field's validation and the update is lost.
    const updated = await payload
      .update({
        collection: 'payload-jobs',
        id: job.id,
        data:
          totalTried >= STALE_CLAIM_RECOVERY_MAX_ATTEMPTS
            ? {
                processing: false,
                hasError: true,
                error: {
                  name: 'StaleClaimRecoveryExhausted',
                  message:
                    'Operations job abandoned: the worker died mid-run and the stale-claim recovery budget is exhausted.',
                },
              }
            : {
                processing: false,
                totalTried: totalTried + 1,
                waitUntil: new Date(now + 1_000 * 2 ** totalTried),
              },
        overrideAccess: true,
      } as never)
      .then(() => true)
      .catch(() => false)
    // Only count recoveries that actually landed — a swallowed update
    // failure would otherwise masquerade as a working reconciler.
    if (updated) recovered++
  }
  if (recovered > 0) {
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.jobs.stale_claims_recovered',
      outcome: 'degraded',
      detail: { recovered },
    })
  }
  return recovered
}

/**
 * HARD-07 F7-10: payload-jobs retention. `deleteJobOnComplete: false`
 * keeps every completed/errored job row and its full `log` array
 * forever and nothing else prunes them, so the table grows without
 * bound. This daily sweep deletes terminal rows past their window —
 * completed rows older than 90 days, errored rows older than 180 days
 * (dead-letter review under F7-6 operates well inside that window) —
 * in batches of 500, and never touches pending or processing rows:
 * the delete filters require a `completedAt` or `hasError`, and
 * processing rows carry neither terminal marker. Windows are
 * env-tunable via JOBS_RETENTION_COMPLETED_DAYS /
 * JOBS_RETENTION_ERRORED_DAYS.
 */
export const JOBS_RETENTION_BATCH = 500

const retentionDays = (envKey: string, fallback: number): number => {
  const parsed = Number(process.env[envKey])
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

type RetentionPayload = {
  find: (...args: never[]) => Promise<{ docs: Record<string, unknown>[] }>
  delete: (...args: never[]) => Promise<unknown>
  collections?: Record<string, unknown>
}

export async function pruneExpiredPayloadJobs(
  payload: RetentionPayload,
  now = new Date(),
): Promise<{ completedDeleted: number; erroredDeleted: number }> {
  if (!payload.collections?.['payload-jobs']) return { completedDeleted: 0, erroredDeleted: 0 }
  const completedCutoff = new Date(
    now.getTime() - retentionDays('JOBS_RETENTION_COMPLETED_DAYS', 90) * 86_400_000,
  ).toISOString()
  const erroredCutoff = new Date(
    now.getTime() - retentionDays('JOBS_RETENTION_ERRORED_DAYS', 180) * 86_400_000,
  ).toISOString()

  const deleteBatch = async (where: Record<string, unknown>): Promise<number> => {
    const stale = await payload
      .find({
        collection: 'payload-jobs',
        where,
        limit: JOBS_RETENTION_BATCH,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!stale) return 0
    let deleted = 0
    for (const job of stale.docs) {
      const removed = await payload
        .delete({ collection: 'payload-jobs', id: job.id, overrideAccess: true } as never)
        .then(() => true)
        .catch(() => false)
      if (removed) deleted++
    }
    return deleted
  }

  // Completed rows: completedAt set and past the completed window.
  const completedDeleted = await deleteBatch({
    and: [
      { completedAt: { exists: true } },
      { completedAt: { less_than_equal: completedCutoff } },
      { processing: { not_equals: true } },
    ],
  })
  // Errored rows: hasError rows carry no completedAt; age by updatedAt
  // (the terminal write is the row's last update).
  const erroredDeleted = await deleteBatch({
    and: [
      { hasError: { equals: true } },
      { completedAt: { exists: false } },
      { updatedAt: { less_than_equal: erroredCutoff } },
      { processing: { not_equals: true } },
    ],
  })
  return { completedDeleted, erroredDeleted }
}

type JobsRetentionTask = {
  input: Record<string, never>
  output: { completedDeleted: number; erroredDeleted: number; observedAt: string }
}

export const jobsRetentionTask: TaskConfig<JobsRetentionTask> = {
  slug: 'operations-jobs-retention',
  label: 'Prune expired payload job rows',
  inputSchema: [],
  outputSchema: [
    { name: 'completedDeleted', type: 'number', required: true },
    { name: 'erroredDeleted', type: 'number', required: true },
    { name: 'observedAt', type: 'date', required: true },
  ],
  retries: 0,
  concurrency: () => 'operations.jobs-retention',
  schedule: [
    {
      cron: '23 4 * * *',
      queue: OPERATIONS_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }) => {
    const result = await pruneExpiredPayloadJobs(req.payload as never)
    req.payload.logger.info({
      event: 'operations.job.retention_pruned',
      completedDeleted: result.completedDeleted,
      erroredDeleted: result.erroredDeleted,
    })
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.jobs.retention_pruned',
      outcome: 'succeeded',
      detail: {
        completedDeleted: result.completedDeleted,
        erroredDeleted: result.erroredDeleted,
      },
    })
    return { output: { ...result, observedAt: new Date().toISOString() } }
  },
}

type QueueDepthSampleTask = {
  input: Record<string, never>
  output: { sampledQueues: number; prunedSamples: number; observedAt: string }
}

export const queueDepthSampleTask: TaskConfig<QueueDepthSampleTask> = {
  slug: 'operations-queue-depth-sample',
  label: 'Sample queue depths for history',
  inputSchema: [],
  outputSchema: [
    { name: 'sampledQueues', type: 'number', required: true },
    { name: 'prunedSamples', type: 'number', required: true },
    { name: 'observedAt', type: 'date', required: true },
  ],
  retries: 0,
  concurrency: () => 'operations.queue-depth-sample',
  schedule: [
    {
      cron: '*/5 * * * *',
      queue: OPERATIONS_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }) => {
    const result = await recordQueueDepthSamples(req.payload as never)
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.queue_depth.sampled',
      outcome: 'succeeded',
      detail: { sampledQueues: result.sampled.length, prunedSamples: result.pruned },
    })
    // HARD-14 / HC-139: proactive alert delivery for the assessments
    // this pass just recorded. Best-effort by design — a delivery
    // failure is recorded in the envelope and never fails sampling.
    try {
      await deliverQueueAlerts(req.payload as never)
    } catch {
      logOperationalEvent({
        actorClass: 'worker',
        operation: 'operations.queue_alert.delivered',
        outcome: 'failed',
        errorCode: 'queue_alert_delivery_error',
      })
    }
    return {
      output: {
        sampledQueues: result.sampled.length,
        prunedSamples: result.pruned,
        observedAt: new Date().toISOString(),
      },
    }
  },
}

type AuditRetentionTask = {
  input: Record<string, never>
  output: { identityDeleted: number; staffDeleted: number; observedAt: string }
}

export const auditRetentionTask: TaskConfig<AuditRetentionTask> = {
  slug: 'operations-audit-retention',
  label: 'Prune expired security audit events',
  inputSchema: [],
  outputSchema: [
    { name: 'identityDeleted', type: 'number', required: true },
    { name: 'staffDeleted', type: 'number', required: true },
    { name: 'observedAt', type: 'date', required: true },
  ],
  retries: 0,
  concurrency: () => 'operations.audit-retention',
  schedule: [
    {
      cron: '41 4 * * *',
      queue: OPERATIONS_QUEUE,
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }) => {
    const result = await pruneExpiredAuditEvents(req.payload as never)
    logOperationalEvent({
      actorClass: 'worker',
      operation: 'operations.audit.retention_pruned',
      outcome: result.disabled ? 'degraded' : 'succeeded',
      detail: {
        identityDeleted: result.identityDeleted,
        staffDeleted: result.staffDeleted,
        disabled: result.disabled,
      },
    })
    return {
      output: {
        identityDeleted: result.identityDeleted,
        staffDeleted: result.staffDeleted,
        observedAt: new Date().toISOString(),
      },
    }
  },
}

export const operationsTasks = [
  operationalHeartbeatTask,
  forcedFailureTask,
  operationalBackupTask,
  executionOutboxDispatchTask,
  executionOutboxHandleTask,
  webhookDeliveryDispatchTask,
  jobsRetentionTask,
  queueDepthSampleTask,
  auditRetentionTask,
  // CSI-05A: migration import runs execute on the existing operations
  // queue/worker — no new durable service (CSI-05 §1).
  migrationImportRunTask,
  // EXTENSION-PRO A08: extension workflow execution + schedule sweep.
  // Both slugs are claimed by the integrations module, so they only
  // register when that module is enabled (webhook-delivery pattern).
  extensionWorkflowRunTask,
  extensionWorkflowDispatchTask,
  // EXTENSION-PRO A09: the commerce outbox delivery pump. Claimed by
  // the integrations module, so it only registers when that module
  // is enabled.
  extensionCommerceDeliverTask,
]
