import { queueJobGuarded } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A08: compose the workflow service for one request (or
 * one job execution) from the deployment's real parts — the persisted
 * lifecycle service (A02), the staged package runtime + action gateway
 * (A04), an AgentToolRuntime the lifecycle publishes enabled
 * extensions' tools into, and the Payload-backed subscription/run
 * stores. Kept apart from workflows.ts so the pure service stays
 * importable without the Payload runtime graph.
 *
 * The sinks are the production seams:
 * - notifications write the local notification the audience system
 *   already owns (an `activity-events` record, plus a `notifications`
 *   row when the run names a recipient member) and emit the community
 *   notification stream hint;
 * - audit writes the shared `integration-audit-events` store (entries
 *   without a site are skipped: that collection is site-scoped, and a
 *   deployment-scoped run has no honest site to attribute);
 * - events write `realtime-events` records in the exact shape the
 *   authorized SSE stream route serves, so run status rides the
 *   existing authorized stream with the same records as the polling
 *   fallback;
 * - the queue is Payload Jobs itself (`extension-workflow-run` on the
 *   operations queue, with `waitUntil` carrying retry backoff).
 */
import { notificationStreamManager } from '../community/notification-stream'
import { AgentToolRuntime } from './agent-runtime'
import { DISCOVERED_EXTENSIONS, createExtensionLifecycleService } from './discovery'
import { ensureNativeSurfaces } from './native-surfaces'
import { ensureNativeWorkflows } from './native-workflows'
import { nativeDescriptors } from './surfaces'
import { ExtensionActionGateway, InMemoryOperationJournal } from './package-gateway'
import { packageAgentTools, registerPackageWorkflowBindings } from './package-workflows'
import { PayloadExtensionRecordStore } from './payload-store'
import { sharedPackageRuntime } from './package-runtime'
import { composePayloadRecordsChannel } from './surface-service'
import { PayloadWorkflowRunStore, PayloadWorkflowSubscriptionStore } from './workflow-store'
import {
  ExtensionWorkflowService,
  workflowBindings,
  type WorkflowAuditEntry,
  type WorkflowAuditSink,
  type WorkflowEventSink,
  type WorkflowJobQueue,
  type WorkflowNotificationSink,
} from './workflows'

/**
 * Process-shared operation journal for workflow command dispatch (the
 * A04 pattern): a committed idempotency key replays across requests;
 * a host restart forgets it, which fails safe — a retried command
 * re-dispatches under the gateway's generation fence.
 */
const workflowOperationJournal = new InMemoryOperationJournal()

class PayloadWorkflowNotificationSink implements WorkflowNotificationSink {
  constructor(private readonly payload: any) {}

  async notify(request: {
    siteId: string
    runId: string
    bindingId: string
    plugin: string
    type: string
    recipientMemberId: string | null
    payload: Record<string, unknown>
  }): Promise<{ activityEventId: string; notificationId: string | null }> {
    const event = await this.payload.create({
      collection: 'activity-events',
      data: {
        site: request.siteId,
        type: request.type,
        actor: { kind: 'extension-workflow', plugin: request.plugin },
        object: { runId: request.runId, bindingId: request.bindingId },
        payload: request.payload,
        occurredAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
    let notificationId: string | null = null
    if (request.recipientMemberId) {
      const notification = await this.payload
        .create({
          collection: 'notifications',
          data: {
            activityEvent: event.id,
            recipientMember: request.recipientMemberId,
            status: 'unread',
            channels: ['in-app'],
          },
          overrideAccess: true,
        })
        .catch(() => null)
      notificationId = notification ? String(notification.id) : null
      if (notificationId) {
        const unread = await this.payload
          .count({
            collection: 'notifications',
            where: {
              and: [
                { recipientMember: { equals: request.recipientMemberId } },
                { status: { equals: 'unread' } },
              ],
            },
            overrideAccess: true,
          })
          .catch(() => null)
        notificationStreamManager.emitHint(
          request.siteId,
          request.recipientMemberId,
          typeof unread?.totalDocs === 'number' ? unread.totalDocs : 1,
        )
      }
    }
    return { activityEventId: String(event.id), notificationId }
  }
}

class PayloadWorkflowAuditSink implements WorkflowAuditSink {
  constructor(private readonly payload: any) {}

  async record(entry: WorkflowAuditEntry): Promise<void> {
    const siteId = entry.subject.siteId
    if (typeof siteId !== 'string' || !siteId) return
    await this.payload
      .create({
        collection: 'integration-audit-events',
        data: {
          site: siteId,
          action: entry.action,
          subject: entry.subject,
          outcome: entry.outcome,
          occurredAt: entry.occurredAt,
        },
        overrideAccess: true,
      })
      .catch(() => null)
  }
}

class PayloadWorkflowEventSink implements WorkflowEventSink {
  constructor(private readonly payload: any) {}

  async publish(view: {
    runId: string
    subscriptionId: string
    bindingId: string
    plugin: string
    siteId: string | null
    status: string
    updatedAt: string
  }): Promise<void> {
    if (!view.siteId) return
    if (this.payload.collections && !this.payload.collections['realtime-events']) return
    await this.payload
      .create({
        collection: 'realtime-events',
        data: {
          scopeKind: 'site',
          site: view.siteId,
          scopeKey: `site:${view.siteId}`,
          kind: 'extension.workflow.run',
          recipientMember: null,
          payload: {
            runId: view.runId,
            subscriptionId: view.subscriptionId,
            bindingId: view.bindingId,
            plugin: view.plugin,
            status: view.status,
          },
          occurredAt: view.updatedAt,
        },
        overrideAccess: true,
      })
      .catch(() => null)
  }
}

class PayloadWorkflowQueue implements WorkflowJobQueue {
  constructor(private readonly payload: any) {}

  async enqueue(runId: string, options?: { delayMs?: number }): Promise<{ jobId: string | null }> {
    const job = await queueJobGuarded(this.payload, {
      task: 'extension-workflow-run',
      input: { runId },
      queue: 'operations',
      ...(options?.delayMs
        ? { waitUntil: new Date(Date.now() + options.delayMs).toISOString() }
        : {}),
    })
    return { jobId: job?.id ? String(job.id) : null }
  }
}

export async function createPayloadWorkflowService(
  payload: any,
): Promise<ExtensionWorkflowService> {
  ensureNativeWorkflows()
  ensureNativeSurfaces()
  const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
  const packageRuntime = sharedPackageRuntime()
  if (packageRuntime) packageRuntime.registerInto(lifecycle)

  const runtime = new AgentToolRuntime({})
  lifecycle.attachToolRuntime(runtime)
  await lifecycle.hydrate()
  // A07-fix-2: gateway dispatch from workflow runs reaches the same
  // worker sessions the invoke path uses, and a dispatched tool may
  // be records-backed — compose the records channel through the one
  // shared point so a workflow-first process serves records exactly
  // like an invoke-first one (B06-rerun-3, F-11).
  if (packageRuntime) composePayloadRecordsChannel(payload, lifecycle)
  // Hydration restores records but does not replay enable(), so tools
  // of extensions that are already effectively enabled are registered
  // explicitly — the runtime must reflect effective state, not the
  // history of this process.
  const enabledKeys = new Set<string>(
    lifecycle
      .records()
      .filter((record) => record.state === 'enabled')
      .map((record) => record.manifest.key),
  )
  for (const candidate of DISCOVERED_EXTENSIONS)
    if (enabledKeys.has(candidate.manifest.key))
      for (const tool of candidate.tools ?? []) runtime.registerTool(tool)

  const descriptors = new Map(nativeDescriptors())
  // One gateway for both command dispatch and package tool proxies.
  const gateway = packageRuntime
    ? new ExtensionActionGateway({
        service: lifecycle,
        runtime: packageRuntime,
        journal: workflowOperationJournal,
      })
    : null
  if (packageRuntime) {
    for (const plugin of packageRuntime.knownPlugins()) {
      const descriptor = packageRuntime.descriptorFor(plugin)
      if (!descriptor) continue
      descriptors.set(plugin, descriptor)
      // A08-fix: the package's declared workflow bindings join the
      // same registry the native bindings use (declaration is
      // reviewed data; subscribe/execute still gate on the record's
      // effective state). A declaration that cannot register is a
      // diagnostic, never a composition failure.
      const registration = registerPackageWorkflowBindings(descriptor)
      for (const skipped of registration.skipped)
        console.warn(
          `[extensions] package workflow binding skipped: ${plugin}/${skipped.id} — ${skipped.message}`,
        )
      // A08-fix: an effectively-enabled package's declared agent
      // tools mount into the shared runtime as gateway proxies, the
      // same mounting native tools get on enable.
      if (gateway && enabledKeys.has(plugin))
        for (const tool of packageAgentTools(descriptor, gateway)) runtime.registerTool(tool)
    }
  }

  return new ExtensionWorkflowService({
    lifecycle,
    bindings: () => new Map(workflowBindings()),
    subscriptions: new PayloadWorkflowSubscriptionStore(payload),
    runs: new PayloadWorkflowRunStore(payload),
    tools: runtime,
    ...(gateway ? { commands: gateway } : {}),
    commandDescriptors: () => descriptors,
    notifications: new PayloadWorkflowNotificationSink(payload),
    audit: new PayloadWorkflowAuditSink(payload),
    queue: new PayloadWorkflowQueue(payload),
    events: new PayloadWorkflowEventSink(payload),
  })
}
