/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A08: Payload-backed stores for workflow subscriptions
 * and runs, mirroring the A07 surface-store pattern. Both collections
 * belong to the optional integrations module: at floor they are
 * unregistered and every Payload call throws "collection can't be
 * found" — that condition is reported via unavailableReason() so the
 * workflow service fails closed (503) instead of throwing or, worse,
 * reporting empty state as truth.
 */
import type {
  WorkflowRun,
  WorkflowRunStore,
  WorkflowSubscription,
  WorkflowSubscriptionStore,
} from './workflows'

const isUnregisteredCollectionError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("can't be found")

abstract class PayloadStoreBase {
  protected unavailable: string | null = null

  constructor(
    protected readonly payload: any,
    protected readonly collection: string,
  ) {}

  unavailableReason(): string | null {
    return this.unavailable
  }

  protected markUnavailable(error: unknown): void {
    this.unavailable = `${this.collection} collection is not registered in this deployment (${error instanceof Error ? error.message : String(error)})`
  }

  protected async findAll(): Promise<any[]> {
    try {
      const result = await this.payload.find({
        collection: this.collection,
        limit: 500,
        depth: 0,
        overrideAccess: true,
      })
      this.unavailable = null
      return result.docs as any[]
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        return []
      }
      throw error
    }
  }

  protected async findById(id: string): Promise<any | null> {
    const docs = await this.findAll()
    return docs.find((doc) => String(doc.id) === id) ?? null
  }

  protected async upsert(data: Record<string, unknown>, existingId: string | null): Promise<any> {
    try {
      if (existingId) {
        return await this.payload.update({
          collection: this.collection,
          id: existingId,
          data,
          depth: 0,
          overrideAccess: true,
        })
      }
      return await this.payload.create({
        collection: this.collection,
        data,
        depth: 0,
        overrideAccess: true,
      })
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        throw new Error(this.unavailable ?? 'Workflow store unavailable.')
      }
      throw error
    }
  }

  protected async removeById(id: string): Promise<void> {
    try {
      await this.payload.delete({
        collection: this.collection,
        id,
        overrideAccess: true,
      })
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        throw new Error(this.unavailable ?? 'Workflow store unavailable.')
      }
      throw error
    }
  }
}

const isoOrNull = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = new Date(value as string)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

const jsonObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const jsonArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const stringArray = (value: unknown): string[] =>
  jsonArray(value).filter((entry): entry is string => typeof entry === 'string')

/* ------------------------------------------------------------------ */
/* Subscriptions                                                       */
/* ------------------------------------------------------------------ */

export function subscriptionToDoc(subscription: WorkflowSubscription): Record<string, unknown> {
  return {
    bindingId: subscription.bindingId,
    plugin: subscription.plugin,
    siteId: subscription.siteId,
    enabled: subscription.enabled,
    approvedGrants: [...subscription.approvedGrants],
    approval: subscription.approval,
    actorId: subscription.actorId,
    config: subscription.config,
    lastScheduledAt: subscription.lastScheduledAt,
    revision: subscription.revision,
  }
}

export function docToSubscription(doc: any): WorkflowSubscription {
  return {
    id: String(doc.id),
    bindingId: String(doc.bindingId),
    plugin: String(doc.plugin ?? ''),
    siteId: doc.siteId ?? null,
    enabled: doc.enabled !== false,
    approvedGrants: stringArray(doc.approvedGrants),
    approval: ['pending', 'approved', 'denied'].includes(doc.approval)
      ? doc.approval
      : 'not-required',
    // A08-fix-2: rows written before the field existed have no
    // recorded actor — null, plainly (the dispatcher falls back to
    // the synthetic actor and records that it did).
    actorId: typeof doc.actorId === 'string' && doc.actorId ? doc.actorId : null,
    config: jsonObject(doc.config),
    lastScheduledAt: isoOrNull(doc.lastScheduledAt),
    revision: typeof doc.revision === 'number' ? doc.revision : 1,
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}

export class PayloadWorkflowSubscriptionStore
  extends PayloadStoreBase
  implements WorkflowSubscriptionStore
{
  constructor(payload: any) {
    super(payload, 'extension-workflow-subscriptions')
  }

  async loadAll(): Promise<readonly WorkflowSubscription[]> {
    return (await this.findAll()).map(docToSubscription)
  }

  async loadById(id: string): Promise<WorkflowSubscription | null> {
    const doc = await this.findById(id)
    return doc ? docToSubscription(doc) : null
  }

  async save(subscription: WorkflowSubscription): Promise<WorkflowSubscription> {
    const existing = await this.findById(subscription.id)
    const saved = await this.upsert(
      subscriptionToDoc(subscription),
      existing ? String(existing.id) : null,
    )
    // The service owns the domain id; Payload assigns its own row id on
    // create. Keep the domain id stable by returning the caller's shape
    // with the persisted timestamps merged in.
    return {
      ...subscription,
      createdAt: saved.createdAt ? String(saved.createdAt) : subscription.createdAt,
      updatedAt: saved.updatedAt ? String(saved.updatedAt) : subscription.updatedAt,
      id: String(saved.id),
    }
  }

  async remove(id: string): Promise<void> {
    await this.removeById(id)
  }
}

/* ------------------------------------------------------------------ */
/* Runs                                                                */
/* ------------------------------------------------------------------ */

export function runToDoc(run: WorkflowRun): Record<string, unknown> {
  return {
    subscriptionId: run.subscriptionId,
    bindingId: run.bindingId,
    plugin: run.plugin,
    siteId: run.siteId,
    triggerKind: run.triggerKind,
    triggerEvent: run.triggerEvent,
    input: run.input,
    idempotencyKey: run.idempotencyKey,
    status: run.status,
    attempts: run.attempts,
    dispatchState: run.dispatchState,
    output: run.output,
    toolCalls: [...run.toolCalls],
    generation: run.generation,
    approvedDigest: run.approvedDigest,
    grantsSnapshot: [...run.grantsSnapshot],
    approvalStatus: run.approvalStatus,
    approvalBy: run.approvalBy,
    error: run.error,
    errorCode: run.errorCode,
    activityEventId: run.activityEventId,
    notificationId: run.notificationId,
    jobId: run.jobId,
    nextAttemptAt: run.nextAttemptAt,
    cancelRequested: run.cancelRequested,
    replayCount: run.replayCount,
  }
}

export function docToRun(doc: any): WorkflowRun {
  return {
    id: String(doc.id),
    subscriptionId: String(doc.subscriptionId),
    bindingId: String(doc.bindingId),
    plugin: String(doc.plugin ?? ''),
    siteId: doc.siteId ?? null,
    triggerKind: ['schedule', 'manual'].includes(doc.triggerKind) ? doc.triggerKind : 'event',
    triggerEvent: doc.triggerEvent ?? null,
    input: jsonObject(doc.input),
    idempotencyKey: String(doc.idempotencyKey),
    status: [
      'awaiting-approval',
      'running',
      'completed',
      'failed',
      'dead-letter',
      'cancelled',
    ].includes(doc.status)
      ? doc.status
      : 'queued',
    attempts: typeof doc.attempts === 'number' ? doc.attempts : 0,
    dispatchState: doc.dispatchState === 'committed' ? 'committed' : 'none',
    output:
      doc.output && typeof doc.output === 'object' && !Array.isArray(doc.output)
        ? (doc.output as Record<string, unknown>)
        : null,
    toolCalls: jsonArray(doc.toolCalls) as WorkflowRun['toolCalls'],
    generation: typeof doc.generation === 'number' ? doc.generation : null,
    approvedDigest: doc.approvedDigest ?? null,
    grantsSnapshot: stringArray(doc.grantsSnapshot),
    approvalStatus: ['pending', 'approved', 'denied'].includes(doc.approvalStatus)
      ? doc.approvalStatus
      : 'not-required',
    approvalBy: doc.approvalBy ?? null,
    error: doc.error ?? null,
    errorCode: doc.errorCode ?? null,
    activityEventId: doc.activityEventId ?? null,
    notificationId: doc.notificationId ?? null,
    jobId: doc.jobId ?? null,
    nextAttemptAt: isoOrNull(doc.nextAttemptAt),
    cancelRequested: doc.cancelRequested === true,
    replayCount: typeof doc.replayCount === 'number' ? doc.replayCount : 0,
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}

export class PayloadWorkflowRunStore extends PayloadStoreBase implements WorkflowRunStore {
  constructor(payload: any) {
    super(payload, 'extension-workflow-runs')
  }

  async loadAll(): Promise<readonly WorkflowRun[]> {
    return (await this.findAll()).map(docToRun)
  }

  async loadById(id: string): Promise<WorkflowRun | null> {
    const doc = await this.findById(id)
    return doc ? docToRun(doc) : null
  }

  async loadByIdempotencyKey(key: string): Promise<WorkflowRun | null> {
    const docs = await this.findAll()
    const doc = docs.find((entry) => String(entry.idempotencyKey) === key)
    return doc ? docToRun(doc) : null
  }

  async save(run: WorkflowRun): Promise<WorkflowRun> {
    const existing = await this.findById(run.id)
    const saved = await this.upsert(runToDoc(run), existing ? String(existing.id) : null)
    return {
      ...run,
      id: String(saved.id),
      createdAt: saved.createdAt ? String(saved.createdAt) : run.createdAt,
      updatedAt: saved.updatedAt ? String(saved.updatedAt) : run.updatedAt,
    }
  }
}
