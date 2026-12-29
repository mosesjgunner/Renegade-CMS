/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A09: Payload-backed stores for the commerce bridge —
 * settlement facts, orders, the entitlement ledger, the transactional
 * outbox and per-consumer delivery rows. All five collections belong
 * to the optional integrations module, mirroring the A07/A08 store
 * pattern: at floor they are unregistered, every Payload call throws
 * "collection can't be found", and that condition is reported via
 * unavailableReason() so the commerce service fails closed (503)
 * instead of throwing or reporting empty state as truth.
 *
 * The outbox append is the transactional heart: the service appends
 * the event in the same commit sequence as the ledger change that
 * produced it, and the delivery pump is a separate resumable pass
 * over the persisted delivery rows — a restart between commit and
 * delivery loses nothing and duplicates nothing.
 */
import type {
  AppliedFact,
  CommerceDelivery,
  CommerceDeliveryChapter,
  CommerceEntitlement,
  CommerceOrder,
  CommerceOutboxEvent,
} from './commerce'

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
        throw new Error(this.unavailable ?? 'Commerce store unavailable.')
      }
      throw error
    }
  }

  protected async removeWhere(predicate: (doc: any) => boolean): Promise<void> {
    const docs = await this.findAll()
    for (const doc of docs.filter(predicate)) {
      try {
        await this.payload.delete({
          collection: this.collection,
          id: doc.id,
          overrideAccess: true,
        })
      } catch (error) {
        if (isUnregisteredCollectionError(error)) {
          this.markUnavailable(error)
          throw new Error(this.unavailable ?? 'Commerce store unavailable.')
        }
        throw error
      }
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

/* ------------------------------------------------------------------ */
/* Settlement facts                                                    */
/* ------------------------------------------------------------------ */

export class PayloadCommerceFactStore extends PayloadStoreBase {
  constructor(payload: any) {
    super(payload, 'extension-commerce-facts')
  }

  async loadById(factId: string): Promise<AppliedFact | null> {
    const doc = (await this.findAll()).find((entry) => String(entry.factId) === factId)
    return doc ? docToFact(doc) : null
  }

  async loadAll(): Promise<readonly AppliedFact[]> {
    return (await this.findAll()).map(docToFact)
  }

  async save(fact: AppliedFact): Promise<AppliedFact> {
    const existing = (await this.findAll()).find((entry) => String(entry.factId) === fact.factId)
    await this.upsert(
      {
        factId: fact.factId,
        kind: fact.kind,
        siteId: fact.siteId,
        orderId: fact.orderId,
        revision: fact.revision,
        amountMinor: fact.amountMinor ?? null,
        currency: fact.currency ?? null,
        renewal: fact.renewal === true,
        periodEndsAt: fact.periodEndsAt ?? null,
        outcome: fact.outcome,
        occurredAt: fact.occurredAt,
        appliedAt: fact.appliedAt,
      },
      existing ? String(existing.id) : null,
    )
    return fact
  }
}

function docToFact(doc: any): AppliedFact {
  return {
    factId: String(doc.factId),
    kind: ['pending', 'refunded'].includes(doc.kind) ? doc.kind : 'settled',
    siteId: String(doc.siteId),
    orderId: String(doc.orderId),
    revision: typeof doc.revision === 'number' ? doc.revision : 0,
    ...(doc.amountMinor ? { amountMinor: String(doc.amountMinor) } : {}),
    ...(doc.currency ? { currency: String(doc.currency) } : {}),
    renewal: doc.renewal === true,
    ...(isoOrNull(doc.periodEndsAt) ? { periodEndsAt: isoOrNull(doc.periodEndsAt)! } : {}),
    occurredAt: doc.occurredAt ? String(doc.occurredAt) : new Date(0).toISOString(),
    outcome: ['duplicate', 'stale', 'unmatched'].includes(doc.outcome) ? doc.outcome : 'applied',
    appliedAt: doc.appliedAt ? String(doc.appliedAt) : new Date(0).toISOString(),
  }
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

export class PayloadCommerceOrderStore extends PayloadStoreBase {
  constructor(payload: any) {
    super(payload, 'extension-commerce-orders')
  }

  async loadById(id: string): Promise<CommerceOrder | null> {
    const doc = (await this.findAll()).find((entry) => String(entry.orderKey) === id)
    return doc ? docToOrder(doc) : null
  }

  async loadByCheckoutKey(checkoutKey: string): Promise<CommerceOrder | null> {
    const doc = (await this.findAll()).find((entry) => String(entry.checkoutKey) === checkoutKey)
    return doc ? docToOrder(doc) : null
  }

  async loadAll(): Promise<readonly CommerceOrder[]> {
    return (await this.findAll()).map(docToOrder)
  }

  async save(order: CommerceOrder): Promise<CommerceOrder> {
    const existing = (await this.findAll()).find((entry) => String(entry.orderKey) === order.id)
    await this.upsert(orderToDoc(order), existing ? String(existing.id) : null)
    return order
  }
}

function orderToDoc(order: CommerceOrder): Record<string, unknown> {
  return {
    orderKey: order.id,
    siteId: order.siteId,
    accountId: order.accountId,
    offerId: order.offerId,
    plugin: order.plugin,
    offerRevision: order.offerRevision,
    entitlement: order.entitlement,
    lineId: order.lineId,
    amountMinor: order.amountMinor,
    currency: order.currency,
    kind: order.kind,
    state: order.state,
    checkoutKey: order.checkoutKey,
    factRevision: order.factRevision,
    fulfillmentKey: order.fulfillmentKey,
  }
}

function docToOrder(doc: any): CommerceOrder {
  return {
    id: String(doc.orderKey),
    siteId: String(doc.siteId),
    accountId: String(doc.accountId),
    offerId: String(doc.offerId),
    plugin: doc.plugin ?? null,
    offerRevision: String(doc.offerRevision),
    entitlement: String(doc.entitlement),
    lineId: String(doc.lineId),
    amountMinor: String(doc.amountMinor),
    currency: String(doc.currency),
    kind: doc.kind === 'subscription' ? 'subscription' : 'one-time',
    state: ['fulfilled', 'paid-pending', 'refunded', 'cancelled'].includes(doc.state)
      ? doc.state
      : 'pending',
    checkoutKey: String(doc.checkoutKey),
    factRevision: typeof doc.factRevision === 'number' ? doc.factRevision : 0,
    fulfillmentKey: String(doc.fulfillmentKey),
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}

/* ------------------------------------------------------------------ */
/* Entitlement ledger                                                  */
/* ------------------------------------------------------------------ */

export class PayloadCommerceEntitlementStore extends PayloadStoreBase {
  constructor(payload: any) {
    super(payload, 'extension-commerce-entitlements')
  }

  async loadByFulfillmentKey(key: string): Promise<CommerceEntitlement | null> {
    const doc = (await this.findAll()).find((entry) => String(entry.fulfillmentKey) === key)
    return doc ? docToEntitlement(doc) : null
  }

  async loadAll(): Promise<readonly CommerceEntitlement[]> {
    return (await this.findAll()).map(docToEntitlement)
  }

  async save(entitlement: CommerceEntitlement): Promise<CommerceEntitlement> {
    const existing = (await this.findAll()).find(
      (entry) => String(entry.fulfillmentKey) === entitlement.id,
    )
    await this.upsert(
      {
        fulfillmentKey: entitlement.id,
        siteId: entitlement.siteId,
        accountId: entitlement.accountId,
        entitlement: entitlement.entitlement,
        plugin: entitlement.plugin,
        offerId: entitlement.offerId,
        orderId: entitlement.orderId,
        lineId: entitlement.lineId,
        state: entitlement.state,
        sourceFactId: entitlement.sourceFactId,
        startsAt: entitlement.startsAt,
        endsAt: entitlement.endsAt,
        revokedAt: entitlement.revokedAt,
        revokeReason: entitlement.revokeReason,
        revision: entitlement.revision,
      },
      existing ? String(existing.id) : null,
    )
    return entitlement
  }

  async removeByFulfillmentKey(key: string): Promise<void> {
    await this.removeWhere((doc) => String(doc.fulfillmentKey) === key)
  }
}

function docToEntitlement(doc: any): CommerceEntitlement {
  return {
    id: String(doc.fulfillmentKey),
    siteId: String(doc.siteId),
    accountId: String(doc.accountId),
    entitlement: String(doc.entitlement),
    plugin: doc.plugin ?? null,
    offerId: String(doc.offerId),
    orderId: String(doc.orderId),
    lineId: String(doc.lineId),
    state: doc.state === 'revoked' ? 'revoked' : 'active',
    sourceFactId: String(doc.sourceFactId),
    startsAt: doc.startsAt ? String(doc.startsAt) : new Date(0).toISOString(),
    endsAt: isoOrNull(doc.endsAt),
    revokedAt: isoOrNull(doc.revokedAt),
    revokeReason: doc.revokeReason ?? null,
    revision: typeof doc.revision === 'number' ? doc.revision : 1,
  }
}

/* ------------------------------------------------------------------ */
/* Outbox                                                              */
/* ------------------------------------------------------------------ */

export class PayloadCommerceOutboxStore extends PayloadStoreBase {
  constructor(payload: any) {
    super(payload, 'extension-commerce-outbox')
  }

  async loadAll(): Promise<readonly CommerceOutboxEvent[]> {
    return (await this.findAll()).map(docToEvent)
  }

  async append(event: Omit<CommerceOutboxEvent, 'sequence'>): Promise<CommerceOutboxEvent> {
    const existing = await this.loadAll()
    const sequence = existing.reduce((max, entry) => Math.max(max, entry.sequence), 0) + 1
    const stored: CommerceOutboxEvent = { ...event, sequence }
    await this.upsert(
      {
        eventKey: stored.id,
        sequence: stored.sequence,
        plugin: stored.plugin,
        siteId: stored.siteId,
        kind: stored.kind,
        aggregate: stored.aggregate,
        revision: stored.revision,
        body: stored.body,
      },
      null,
    )
    return stored
  }

  async removeById(id: string): Promise<void> {
    await this.removeWhere((doc) => String(doc.eventKey) === id)
  }
}

function docToEvent(doc: any): CommerceOutboxEvent {
  return {
    id: String(doc.eventKey),
    sequence: typeof doc.sequence === 'number' ? doc.sequence : 0,
    plugin: doc.plugin ?? null,
    siteId: String(doc.siteId),
    kind: String(doc.kind),
    aggregate: String(doc.aggregate),
    revision: typeof doc.revision === 'number' ? doc.revision : 1,
    body: jsonObject(doc.body),
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
  }
}

/* ------------------------------------------------------------------ */
/* Deliveries                                                          */
/* ------------------------------------------------------------------ */

export class PayloadCommerceDeliveryStore extends PayloadStoreBase {
  constructor(payload: any) {
    super(payload, 'extension-commerce-deliveries')
  }

  async loadFor(eventId: string, plugin: string): Promise<CommerceDelivery | null> {
    const doc = (await this.findAll()).find(
      (entry) => String(entry.eventId) === eventId && String(entry.plugin) === plugin,
    )
    return doc ? docToDelivery(doc) : null
  }

  async loadAll(): Promise<readonly CommerceDelivery[]> {
    return (await this.findAll()).map(docToDelivery)
  }

  async save(delivery: CommerceDelivery): Promise<CommerceDelivery> {
    const existing = (await this.findAll()).find(
      (entry) =>
        String(entry.eventId) === delivery.eventId && String(entry.plugin) === delivery.plugin,
    )
    await this.upsert(
      {
        deliveryKey: delivery.id,
        eventId: delivery.eventId,
        plugin: delivery.plugin,
        siteId: delivery.siteId,
        status: delivery.status,
        attempts: delivery.attempts,
        duplicate: delivery.duplicate,
        lastError: delivery.lastError,
        deliveredAt: delivery.deliveredAt,
        chapters: delivery.chapters ?? [],
      },
      existing ? String(existing.id) : null,
    )
    return delivery
  }
}

function docToChapter(value: unknown): CommerceDeliveryChapter | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entry = value as Record<string, unknown>
  return {
    chapter: typeof entry.chapter === 'number' ? entry.chapter : 0,
    attempts: typeof entry.attempts === 'number' ? entry.attempts : 0,
    lastError: typeof entry.lastError === 'string' ? entry.lastError : null,
    deadLetteredAt:
      typeof entry.deadLetteredAt === 'string' ? entry.deadLetteredAt : new Date(0).toISOString(),
    redrivenAt: typeof entry.redrivenAt === 'string' ? entry.redrivenAt : new Date(0).toISOString(),
    redrivenBy: typeof entry.redrivenBy === 'string' ? entry.redrivenBy : null,
  }
}

function docToDelivery(doc: any): CommerceDelivery {
  return {
    id: String(doc.deliveryKey ?? doc.id),
    eventId: String(doc.eventId),
    plugin: String(doc.plugin),
    siteId: String(doc.siteId),
    status: ['delivered', 'dead-letter'].includes(doc.status) ? doc.status : 'pending',
    attempts: typeof doc.attempts === 'number' ? doc.attempts : 0,
    duplicate: doc.duplicate === true,
    lastError: doc.lastError ?? null,
    deliveredAt: isoOrNull(doc.deliveredAt),
    chapters: Array.isArray(doc.chapters)
      ? doc.chapters
          .map(docToChapter)
          .filter(
            (chapter: CommerceDeliveryChapter | null): chapter is CommerceDeliveryChapter =>
              chapter !== null,
          )
      : [],
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}
