/**
 * EXTENSION-PRO A09: connect commerce and durable events.
 *
 * The generic commerce bridge between extensions and the CMS's own
 * commerce core. Extensions contribute *offers* declaratively
 * (code-registered, like A08's workflow bindings — definitions are
 * never accepted over the wire); the CMS owns orders, settlement and
 * the effective entitlement. A checkout is only ever completed by a
 * verified settlement fact applied here: a browser returning from a
 * paid redirect is a read, never a fulfillment.
 *
 * Facts are applied to a canonical ledger with per-aggregate revision
 * fencing: duplicates return the original outcome, stale revisions
 * are ignored, and a refund revokes. Every entitlement change appends
 * a transactional outbox event in the same store commit as the ledger
 * change, so a restart between commit and delivery loses nothing —
 * the delivery pump resumes from the persisted delivery rows and the
 * consumer's cursor replay feed recovers anything missed. Consumers
 * follow the frozen A01 protocol: deduplicate by (site, event),
 * record inbox + intent in one transaction, acknowledge after commit,
 * ignore stale revisions, and re-read canonical state on gaps (the
 * reference inbox below implements exactly those rules).
 *
 * This module is the pure service: stores, transport, alerts and
 * audit are injected interfaces with in-memory implementations, so
 * the whole state machine is testable without Payload. The
 * Payload-backed composition lives in commerce-service.ts.
 */
import { randomUUID } from 'node:crypto'

import { assertMoney } from '../commerce/contracts'
import { redact } from '../core/logging'
import {
  isContributionIdV1,
  isPluginKeyV1,
  validateProtocolMessageV1,
  type EventMessageV1,
} from './contract-v1'
import type { CapabilityKey } from './contracts'
import type { ExtensionRecord } from './lifecycle'

export class CommerceError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 422) {
    super(message)
    this.name = 'CommerceError'
    this.code = code
    this.status = status
  }
}

const storeUnavailable = (reason: string): CommerceError =>
  new CommerceError('commerce.store_unavailable', `Commerce store unavailable: ${reason}`, 503)

/* ------------------------------------------------------------------ */
/* Offers — generic checkout contributions                             */
/* ------------------------------------------------------------------ */

export type CommerceOfferKind = 'one-time' | 'subscription'

export type CommerceOffer = {
  /** Stable plugin-qualified ID: `<plugin>.<name>` (or `renegade.cms.<name>` for host-native offers). */
  id: string
  /** The providing plugin, or null for a CMS-native offer with no plugin dependency. */
  plugin: string | null
  label: string
  kind: CommerceOfferKind
  /** The entitlement key a settled fulfillment activates. */
  entitlement: string
  amountMinor: string
  currency: string
  /** The offer revision buyers checked out against (`class-1` in the workbook sample). */
  revision: string
  published: boolean
  /** The lifecycle capability that must be exposed for checkout of this offer to be ready. */
  checkoutCapability: CapabilityKey
}

const OFFER_REGISTRY = new Map<string, CommerceOffer>()

export function validateCommerceOffer(offer: CommerceOffer): void {
  if (!offer || typeof offer !== 'object')
    throw new CommerceError('commerce.offer_invalid', 'An offer must be an object.')
  const owner = offer.plugin ?? 'renegade.cms'
  if (!isContributionIdV1(owner, offer.id))
    throw new CommerceError(
      'commerce.offer_invalid',
      `Offer ID must be qualified by its owner: ${owner}.<name>.`,
    )
  if (offer.plugin !== null && !isPluginKeyV1(offer.plugin))
    throw new CommerceError('commerce.offer_invalid', 'Offer plugin must be a plugin key or null.')
  if (typeof offer.label !== 'string' || offer.label.length === 0 || offer.label.length > 200)
    throw new CommerceError('commerce.offer_invalid', 'Offer label must be 1–200 characters.')
  if (offer.kind !== 'one-time' && offer.kind !== 'subscription')
    throw new CommerceError(
      'commerce.offer_invalid',
      'Offer kind must be one-time or subscription.',
    )
  if (typeof offer.entitlement !== 'string' || offer.entitlement.length === 0)
    throw new CommerceError('commerce.offer_invalid', 'Offer entitlement must be a non-empty key.')
  if (typeof offer.revision !== 'string' || offer.revision.length === 0)
    throw new CommerceError('commerce.offer_invalid', 'Offer revision must be a non-empty string.')
  try {
    assertMoney(offer.amountMinor, offer.currency)
  } catch (error) {
    throw new CommerceError(
      'commerce.offer_invalid',
      error instanceof Error ? error.message : 'Offer money is invalid.',
    )
  }
}

const canonicalOffer = (offer: CommerceOffer): string =>
  JSON.stringify([
    offer.id,
    offer.plugin,
    offer.label,
    offer.kind,
    offer.entitlement,
    offer.amountMinor,
    offer.currency,
    offer.revision,
    offer.published,
    offer.checkoutCapability,
  ])

/**
 * Registration follows the A01/A08 rule: re-registering an identical
 * offer is a no-op; a different shape under the same ID is a conflict,
 * never a silent pick.
 */
export function registerCommerceOffer(offer: CommerceOffer): void {
  validateCommerceOffer(offer)
  const existing = OFFER_REGISTRY.get(offer.id)
  if (existing) {
    if (canonicalOffer(existing) === canonicalOffer(offer)) return
    throw new CommerceError(
      'commerce.offer_conflicting',
      `Offer ${offer.id} is already registered with a different shape.`,
      409,
    )
  }
  OFFER_REGISTRY.set(offer.id, offer)
}

export function commerceOffer(id: string): CommerceOffer | undefined {
  return OFFER_REGISTRY.get(id)
}

export function commerceOffers(): ReadonlyMap<string, CommerceOffer> {
  return OFFER_REGISTRY
}

/* ------------------------------------------------------------------ */
/* Canonical state: orders, facts, entitlements, outbox, deliveries    */
/* ------------------------------------------------------------------ */

export type CommerceOrderState = 'pending' | 'fulfilled' | 'paid-pending' | 'refunded' | 'cancelled'

export type CommerceOrder = {
  id: string
  siteId: string
  accountId: string
  offerId: string
  plugin: string | null
  offerRevision: string
  entitlement: string
  lineId: string
  amountMinor: string
  currency: string
  kind: CommerceOfferKind
  state: CommerceOrderState
  /** Caller-supplied checkout idempotency key: one key, one order. */
  checkoutKey: string
  /** Highest settlement-fact revision applied to this aggregate. */
  factRevision: number
  /** Durable fulfillment key — distinct from any request ID: `${orderId}/${lineId}`. */
  fulfillmentKey: string
  createdAt: string
  updatedAt: string
}

export type SettlementFactKind = 'settled' | 'pending' | 'refunded'

export type SettlementFact = {
  /** The provider/stable fact ID. Duplicates are detected by this ID, never re-applied. */
  factId: string
  kind: SettlementFactKind
  siteId: string
  orderId: string
  /** Per-aggregate sequence: a fact at or below the applied revision is stale. */
  revision: number
  amountMinor?: string
  currency?: string
  renewal?: boolean
  /** For subscription settlements: the paid period's end, carried onto the entitlement. */
  periodEndsAt?: string
  occurredAt: string
}

export type FactOutcome = 'applied' | 'duplicate' | 'stale' | 'unmatched'

export type AppliedFact = SettlementFact & { outcome: FactOutcome; appliedAt: string }

export type CommerceEntitlementState = 'active' | 'revoked'

export type CommerceEntitlement = {
  /** The durable fulfillment key — one effective fulfillment per order line. */
  id: string
  siteId: string
  accountId: string
  entitlement: string
  plugin: string | null
  offerId: string
  orderId: string
  lineId: string
  state: CommerceEntitlementState
  /** The fact that settled this fulfillment (the first settle; renewals keep it). */
  sourceFactId: string
  startsAt: string
  endsAt: string | null
  revokedAt: string | null
  revokeReason: string | null
  /** Monotonic per-fulfillment revision; outbox events carry it. */
  revision: number
}

export type CommerceOutboxEvent = {
  id: string
  /** Global monotonic sequence in the outbox — the consumer cursor axis. */
  sequence: number
  plugin: string | null
  siteId: string
  kind: string
  aggregate: string
  revision: number
  body: Record<string, unknown>
  createdAt: string
}

export type CommerceDeliveryStatus = 'pending' | 'delivered' | 'dead-letter'

/**
 * EXTENSION-PRO A09-fix-2: one closed chapter of a delivery's life.
 * When a dead-lettered delivery is re-driven by an operator, the
 * chapter that dead-lettered is closed into this record — its
 * attempt count and its diagnosis stay on the delivery row — and a
 * fresh chapter opens with a full retry budget. A re-drive is a
 * new chapter, never an erasure: the row's live fields describe the
 * current chapter, `chapters` preserves every closed one.
 */
export type CommerceDeliveryChapter = {
  /** 1-based number of the chapter this record closes. */
  chapter: number
  /** Attempts spent in the closed chapter. */
  attempts: number
  /** The diagnosis the closed chapter dead-lettered with. */
  lastError: string | null
  /** When the closed chapter dead-lettered (the row's updatedAt at that moment). */
  deadLetteredAt: string
  /** When an operator re-drove the delivery, opening the next chapter. */
  redrivenAt: string
  /** The operator who re-drove it (route-supplied identity; null for service-level calls). */
  redrivenBy: string | null
}

export type CommerceDelivery = {
  id: string
  eventId: string
  plugin: string
  siteId: string
  status: CommerceDeliveryStatus
  attempts: number
  /** The consumer reported it had already committed this event (dedupe on its side). */
  duplicate: boolean
  lastError: string | null
  deliveredAt: string | null
  /** Closed dead-letter chapters, oldest first (A09-fix-2). */
  chapters: CommerceDeliveryChapter[]
  createdAt: string
  updatedAt: string
}

/* ------------------------------------------------------------------ */
/* Stores                                                              */
/* ------------------------------------------------------------------ */

interface StoreHealth {
  unavailableReason(): string | null
}

export interface CommerceFactStore extends StoreHealth {
  loadById(factId: string): Promise<AppliedFact | null>
  loadAll(): Promise<readonly AppliedFact[]>
  save(fact: AppliedFact): Promise<AppliedFact>
}

export interface CommerceOrderStore extends StoreHealth {
  loadById(id: string): Promise<CommerceOrder | null>
  loadByCheckoutKey(checkoutKey: string): Promise<CommerceOrder | null>
  loadAll(): Promise<readonly CommerceOrder[]>
  save(order: CommerceOrder): Promise<CommerceOrder>
}

export interface CommerceEntitlementStore extends StoreHealth {
  loadByFulfillmentKey(key: string): Promise<CommerceEntitlement | null>
  loadAll(): Promise<readonly CommerceEntitlement[]>
  save(entitlement: CommerceEntitlement): Promise<CommerceEntitlement>
  removeByFulfillmentKey(key: string): Promise<void>
}

export interface CommerceOutboxStore extends StoreHealth {
  loadAll(): Promise<readonly CommerceOutboxEvent[]>
  append(event: Omit<CommerceOutboxEvent, 'sequence'>): Promise<CommerceOutboxEvent>
  removeById(id: string): Promise<void>
}

export interface CommerceDeliveryStore extends StoreHealth {
  loadFor(eventId: string, plugin: string): Promise<CommerceDelivery | null>
  loadAll(): Promise<readonly CommerceDelivery[]>
  save(delivery: CommerceDelivery): Promise<CommerceDelivery>
}

abstract class InMemoryStoreBase {
  /** Test/operator seam: set to simulate an unregistered collection (floor). */
  unavailable: string | null = null
  unavailableReason(): string | null {
    return this.unavailable
  }
}

export class InMemoryCommerceFactStore extends InMemoryStoreBase implements CommerceFactStore {
  private readonly rows = new Map<string, AppliedFact>()
  async loadById(factId: string) {
    return this.rows.get(factId) ?? null
  }
  async loadAll() {
    return [...this.rows.values()]
  }
  async save(fact: AppliedFact) {
    this.rows.set(fact.factId, structuredClone(fact))
    return fact
  }
}

export class InMemoryCommerceOrderStore extends InMemoryStoreBase implements CommerceOrderStore {
  private readonly rows = new Map<string, CommerceOrder>()
  async loadById(id: string) {
    const row = this.rows.get(id)
    return row ? structuredClone(row) : null
  }
  async loadByCheckoutKey(checkoutKey: string) {
    const row = [...this.rows.values()].find((entry) => entry.checkoutKey === checkoutKey)
    return row ? structuredClone(row) : null
  }
  async loadAll() {
    return [...this.rows.values()].map((row) => structuredClone(row))
  }
  async save(order: CommerceOrder) {
    this.rows.set(order.id, structuredClone(order))
    return order
  }
}

export class InMemoryCommerceEntitlementStore
  extends InMemoryStoreBase
  implements CommerceEntitlementStore
{
  private readonly rows = new Map<string, CommerceEntitlement>()
  async loadByFulfillmentKey(key: string) {
    const row = this.rows.get(key)
    return row ? structuredClone(row) : null
  }
  async loadAll() {
    return [...this.rows.values()].map((row) => structuredClone(row))
  }
  async save(entitlement: CommerceEntitlement) {
    this.rows.set(entitlement.id, structuredClone(entitlement))
    return entitlement
  }
  async removeByFulfillmentKey(key: string) {
    this.rows.delete(key)
  }
}

export class InMemoryCommerceOutboxStore extends InMemoryStoreBase implements CommerceOutboxStore {
  private readonly rows: CommerceOutboxEvent[] = []
  async loadAll() {
    return this.rows.map((row) => structuredClone(row))
  }
  async append(event: Omit<CommerceOutboxEvent, 'sequence'>) {
    const sequence = this.rows.reduce((max, row) => Math.max(max, row.sequence), 0) + 1
    const stored: CommerceOutboxEvent = { ...structuredClone(event), sequence }
    this.rows.push(stored)
    return structuredClone(stored)
  }
  async removeById(id: string) {
    const index = this.rows.findIndex((row) => row.id === id)
    if (index >= 0) this.rows.splice(index, 1)
  }
}

export class InMemoryCommerceDeliveryStore
  extends InMemoryStoreBase
  implements CommerceDeliveryStore
{
  private readonly rows = new Map<string, CommerceDelivery>()
  private key(eventId: string, plugin: string) {
    return `${plugin}:${eventId}`
  }
  async loadFor(eventId: string, plugin: string) {
    const row = this.rows.get(this.key(eventId, plugin))
    return row ? structuredClone(row) : null
  }
  async loadAll() {
    return [...this.rows.values()].map((row) => structuredClone(row))
  }
  async save(delivery: CommerceDelivery) {
    this.rows.set(this.key(delivery.eventId, delivery.plugin), structuredClone(delivery))
    return delivery
  }
}

/* ------------------------------------------------------------------ */
/* Transport, alerts, audit                                            */
/* ------------------------------------------------------------------ */

/**
 * Delivers one committed outbox event to one plugin. The ack is only
 * honoured after the consumer commits the event on its side — a
 * transport that cannot confirm commit returns delivered: false.
 */
export interface CommerceEventTransport {
  deliver(
    plugin: string,
    event: EventMessageV1,
  ): Promise<{ delivered: boolean; duplicate: boolean; error?: string }>
}

export class InMemoryCommerceTransport implements CommerceEventTransport {
  readonly calls: { plugin: string; event: EventMessageV1 }[] = []
  /** Plugins currently unreachable (worker down / breaker open). */
  readonly outage = new Set<string>()
  async deliver(plugin: string, event: EventMessageV1) {
    this.calls.push({ plugin, event: structuredClone(event) })
    if (this.outage.has(plugin)) return { delivered: false, duplicate: false, error: 'unavailable' }
    return { delivered: true, duplicate: false }
  }
}

export type CommerceAlertKind =
  | 'paid-pending-fulfillment'
  | 'renewal-settled'
  | 'delivery-dead-letter'
  | 'unmatched-fact'

export type CommerceAlert = {
  kind: CommerceAlertKind
  siteId: string
  orderId: string | null
  plugin: string | null
  detail: string
  occurredAt: string
}

export interface CommerceAlertSink {
  alert(alert: CommerceAlert): Promise<void>
}

export class InMemoryCommerceAlertSink implements CommerceAlertSink {
  readonly entries: CommerceAlert[] = []
  async alert(alert: CommerceAlert): Promise<void> {
    this.entries.push(structuredClone(alert))
  }
}

export type CommerceAuditEntry = {
  action: string
  outcome: 'allowed' | 'denied' | 'failed'
  subject: Record<string, unknown>
  occurredAt: string
}

export interface CommerceAuditSink {
  record(entry: CommerceAuditEntry): Promise<void>
}

export class InMemoryCommerceAuditSink implements CommerceAuditSink {
  readonly entries: CommerceAuditEntry[] = []
  async record(entry: CommerceAuditEntry): Promise<void> {
    this.entries.push(structuredClone(entry))
  }
}

/* ------------------------------------------------------------------ */
/* The service                                                         */
/* ------------------------------------------------------------------ */

export type CommerceServiceDeps = {
  lifecycle: {
    records(): readonly ExtensionRecord[]
    capabilities(key: string): readonly { key: string }[]
  }
  offers: () => ReadonlyMap<string, CommerceOffer>
  facts: CommerceFactStore
  orders: CommerceOrderStore
  entitlements: CommerceEntitlementStore
  outbox: CommerceOutboxStore
  deliveries: CommerceDeliveryStore
  transport: CommerceEventTransport
  alerts: CommerceAlertSink
  audit: CommerceAuditSink
  now?: () => Date
  createId?: (prefix: string) => string
  maxDeliveryAttempts?: number
}

export type OfferReadiness = { ready: boolean; reason: string | null }

export type CommerceFeedEvent = EventMessageV1 & { sequence: number }

const safeError = (error: unknown): string => {
  const value = redact(error instanceof Error ? error.message : String(error))
  return (typeof value === 'string' ? value : 'Commerce operation failed.').slice(0, 500)
}

export class ExtensionCommerceService {
  private readonly now: () => Date
  private readonly createId: (prefix: string) => string
  private readonly maxDeliveryAttempts: number

  constructor(private readonly deps: CommerceServiceDeps) {
    this.now = deps.now ?? (() => new Date())
    this.createId = deps.createId ?? ((prefix: string) => `${prefix}-${randomUUID()}`)
    this.maxDeliveryAttempts = deps.maxDeliveryAttempts ?? 3
  }

  private iso(): string {
    return this.now().toISOString()
  }

  private async assertStoresAvailable(): Promise<void> {
    for (const store of [
      this.deps.facts,
      this.deps.orders,
      this.deps.entitlements,
      this.deps.outbox,
      this.deps.deliveries,
    ]) {
      const reason = store.unavailableReason()
      if (reason) throw storeUnavailable(reason)
    }
  }

  private async audit(
    action: string,
    outcome: CommerceAuditEntry['outcome'],
    subject: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.audit.record({ action, outcome, subject, occurredAt: this.iso() })
  }

  /* -- offers and readiness ------------------------------------------ */

  async listOffers(): Promise<{ offer: CommerceOffer; readiness: OfferReadiness }[]> {
    return [...this.deps.offers().values()].map((offer) => ({
      offer,
      readiness: this.readinessFor(offer),
    }))
  }

  async offerReadiness(offerId: string): Promise<OfferReadiness> {
    const offer = this.deps.offers().get(offerId)
    if (!offer)
      throw new CommerceError('commerce.offer_not_found', `Unknown offer: ${offerId}`, 404)
    return this.readinessFor(offer)
  }

  /**
   * Checkout is gated on capability readiness: the providing plugin
   * must be effectively enabled, healthy and actually exposing the
   * offer's checkout capability. An outage disables that plugin's
   * sales only — CMS-native offers and other plugins are unaffected.
   *
   * Exposure ruling (A08-fix, B06-rerun F-03): a capability is
   * exposed by naming it in the manifest's `provides` — that is the
   * list `lifecycle.capabilities()` publishes, and the only list
   * this gate reads. `requires` names what a plugin *consumes*; a
   * capability declared only under `requires` is not exposed and
   * the offer stays not-ready. (A09's prose said "capabilities"
   * without naming the side, and was read the other way; the
   * implementation has always keyed on `provides` — see
   * native-commerce.ts, whose manifest provides the checkout
   * capabilities its offers need.)
   */
  readinessFor(offer: CommerceOffer): OfferReadiness {
    if (!offer.published) return { ready: false, reason: 'the offer is not published' }
    if (offer.plugin === null) return { ready: true, reason: null }
    const record = this.deps.lifecycle
      .records()
      .find((entry) => entry.manifest.key === offer.plugin)
    if (!record)
      return { ready: false, reason: `plugin ${offer.plugin} is not installed in this deployment` }
    if (record.state !== 'enabled')
      return { ready: false, reason: `plugin ${offer.plugin} is ${record.state}` }
    if (record.health?.status === 'failed')
      return { ready: false, reason: `plugin ${offer.plugin} health is failed` }
    const exposed = this.deps.lifecycle
      .capabilities(offer.plugin)
      .some((capability) => capability.key === offer.checkoutCapability)
    if (!exposed)
      return {
        ready: false,
        reason: `plugin ${offer.plugin} does not expose ${offer.checkoutCapability}`,
      }
    return { ready: true, reason: null }
  }

  /* -- checkout -------------------------------------------------------- */

  async beginCheckout(input: {
    siteId: string
    accountId: string
    offerId: string
    checkoutKey: string
    lineId?: string
  }): Promise<CommerceOrder> {
    await this.assertStoresAvailable()
    if (!input.siteId || !input.accountId || !input.checkoutKey)
      throw new CommerceError(
        'commerce.invalid',
        'Checkout requires a site, an account and a checkout idempotency key.',
      )
    const existing = await this.deps.orders.loadByCheckoutKey(input.checkoutKey)
    // The store learns of an unregistered collection from this first
    // read; assert again so floor fails closed instead of proceeding
    // on an empty read (the A08 lesson).
    await this.assertStoresAvailable()
    if (existing) return existing
    const offer = this.deps.offers().get(input.offerId)
    if (!offer)
      throw new CommerceError('commerce.offer_not_found', `Unknown offer: ${input.offerId}`, 404)
    const readiness = this.readinessFor(offer)
    if (!readiness.ready)
      throw new CommerceError(
        'commerce.checkout_unavailable',
        `Checkout for ${offer.id} is unavailable: ${readiness.reason}.`,
        503,
      )
    const lineId = input.lineId ?? 'item-1'
    const timestamp = this.iso()
    const id = this.createId('order')
    const order: CommerceOrder = {
      id,
      siteId: input.siteId,
      accountId: input.accountId,
      offerId: offer.id,
      plugin: offer.plugin,
      offerRevision: offer.revision,
      entitlement: offer.entitlement,
      lineId,
      amountMinor: offer.amountMinor,
      currency: offer.currency,
      kind: offer.kind,
      state: 'pending',
      checkoutKey: input.checkoutKey,
      factRevision: 0,
      fulfillmentKey: `${id}/${lineId}`,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    const saved = await this.deps.orders.save(order)
    await this.audit('commerce.checkout.started', 'allowed', {
      orderId: saved.id,
      offerId: saved.offerId,
      siteId: saved.siteId,
    })
    return saved
  }

  /**
   * The browser's return from a hosted/redirect payment flow. This is
   * a status read and nothing more: it never creates an entitlement,
   * never advances an order. Fulfillment happens only when a verified
   * settlement fact is applied — a paid redirect never fulfills.
   */
  async noteCheckoutReturn(input: { orderId: string }): Promise<{ order: CommerceOrder }> {
    await this.assertStoresAvailable()
    const order = await this.deps.orders.loadById(input.orderId)
    await this.assertStoresAvailable()
    if (!order)
      throw new CommerceError('commerce.order_not_found', `Unknown order: ${input.orderId}`, 404)
    return { order }
  }

  /* -- settlement facts -------------------------------------------------- */

  async applyFact(fact: SettlementFact): Promise<AppliedFact> {
    await this.assertStoresAvailable()
    if (
      !fact ||
      typeof fact.factId !== 'string' ||
      fact.factId.length === 0 ||
      !['settled', 'pending', 'refunded'].includes(fact.kind) ||
      typeof fact.orderId !== 'string' ||
      fact.orderId.length === 0 ||
      !Number.isInteger(fact.revision) ||
      fact.revision < 1
    )
      throw new CommerceError(
        'commerce.fact_invalid',
        'A settlement fact requires a fact ID, a known kind, an order ID and a positive integer revision.',
      )

    const prior = await this.deps.facts.loadById(fact.factId)
    await this.assertStoresAvailable()
    // The stored record keeps its original outcome; the redelivery
    // itself is reported as a duplicate and changes nothing.
    if (prior) return { ...prior, outcome: 'duplicate' }

    const record = async (outcome: FactOutcome): Promise<AppliedFact> => {
      const applied: AppliedFact = { ...fact, outcome, appliedAt: this.iso() }
      return this.deps.facts.save(applied)
    }

    const order = await this.deps.orders.loadById(fact.orderId)
    if (!order || order.siteId !== fact.siteId) {
      await this.deps.alerts.alert({
        kind: 'unmatched-fact',
        siteId: fact.siteId,
        orderId: fact.orderId,
        plugin: null,
        detail: order
          ? 'settlement fact is scoped to a different site than the order'
          : 'settlement fact names an unknown order',
        occurredAt: this.iso(),
      })
      await this.audit('commerce.fact.unmatched', 'failed', {
        factId: fact.factId,
        orderId: fact.orderId,
        siteId: fact.siteId,
      })
      return record('unmatched')
    }

    if (fact.revision <= order.factRevision) return record('stale')

    const advanced: CommerceOrder = {
      ...order,
      factRevision: fact.revision,
      updatedAt: this.iso(),
    }

    if (fact.kind === 'pending') {
      await this.deps.orders.save(advanced)
      await this.audit('commerce.fact.applied', 'allowed', {
        factId: fact.factId,
        orderId: order.id,
        kind: fact.kind,
      })
      return record('applied')
    }

    if (fact.kind === 'refunded') {
      await this.applyRefund(advanced, fact)
      return record('applied')
    }

    // settled
    if (advanced.state === 'cancelled' || advanced.state === 'refunded') {
      const paidPending: CommerceOrder = { ...advanced, state: 'paid-pending' }
      await this.deps.orders.save(paidPending)
      await this.deps.alerts.alert({
        kind: 'paid-pending-fulfillment',
        siteId: order.siteId,
        orderId: order.id,
        plugin: order.plugin,
        detail: `settlement arrived for a ${advanced.state} order; money is held with no fulfillment — operator review required`,
        occurredAt: this.iso(),
      })
      await this.audit('commerce.fact.applied', 'allowed', {
        factId: fact.factId,
        orderId: order.id,
        kind: fact.kind,
        outcome: 'paid-pending',
      })
      return record('applied')
    }

    const existing = await this.deps.entitlements.loadByFulfillmentKey(order.fulfillmentKey)
    if (existing && existing.state === 'active' && !fact.renewal) {
      // A second settle for an already-fulfilled line: the fact is
      // recorded, the one effective fulfillment stands, no new event.
      await this.deps.orders.save(advanced)
      await this.audit('commerce.fact.applied', 'allowed', {
        factId: fact.factId,
        orderId: order.id,
        kind: fact.kind,
        outcome: 'already-fulfilled',
      })
      return record('applied')
    }

    if (existing && existing.state === 'active' && fact.renewal) {
      const renewed: CommerceEntitlement = {
        ...existing,
        endsAt: fact.periodEndsAt ?? existing.endsAt,
        revision: existing.revision + 1,
      }
      await this.deps.entitlements.save(renewed)
      await this.deps.orders.save(advanced)
      await this.appendEntitlementEvent(renewed, { renewal: true })
      await this.deps.alerts.alert({
        kind: 'renewal-settled',
        siteId: order.siteId,
        orderId: order.id,
        plugin: order.plugin,
        detail: 'a subscription renewal settled; the entitlement period was extended',
        occurredAt: this.iso(),
      })
      await this.audit('commerce.fact.applied', 'allowed', {
        factId: fact.factId,
        orderId: order.id,
        kind: fact.kind,
        outcome: 'renewed',
      })
      return record('applied')
    }

    const entitlement: CommerceEntitlement = {
      id: order.fulfillmentKey,
      siteId: order.siteId,
      accountId: order.accountId,
      entitlement: order.entitlement,
      plugin: order.plugin,
      offerId: order.offerId,
      orderId: order.id,
      lineId: order.lineId,
      state: 'active',
      sourceFactId: fact.factId,
      startsAt: fact.occurredAt,
      endsAt: fact.periodEndsAt ?? null,
      revokedAt: null,
      revokeReason: null,
      revision: (existing?.revision ?? 0) + 1,
    }
    await this.deps.entitlements.save(entitlement)
    await this.deps.orders.save({ ...advanced, state: 'fulfilled' })
    await this.appendEntitlementEvent(entitlement, {})
    if (
      order.plugin !== null &&
      !this.readinessFor({
        ...this.deps.offers().get(order.offerId)!,
      }).ready
    ) {
      await this.deps.alerts.alert({
        kind: 'paid-pending-fulfillment',
        siteId: order.siteId,
        orderId: order.id,
        plugin: order.plugin,
        detail:
          'settlement applied while the providing plugin is not ready; the entitlement is effective in the CMS and its delivery is pending',
        occurredAt: this.iso(),
      })
    }
    await this.audit('commerce.fact.applied', 'allowed', {
      factId: fact.factId,
      orderId: order.id,
      kind: fact.kind,
    })
    return record('applied')
  }

  private async applyRefund(order: CommerceOrder, fact: SettlementFact): Promise<void> {
    const existing = await this.deps.entitlements.loadByFulfillmentKey(order.fulfillmentKey)
    if (existing && existing.state === 'active') {
      const revoked: CommerceEntitlement = {
        ...existing,
        state: 'revoked',
        revokedAt: fact.occurredAt,
        revokeReason: 'refunded',
        revision: existing.revision + 1,
      }
      await this.deps.entitlements.save(revoked)
      await this.deps.orders.save({ ...order, state: 'refunded' })
      await this.appendEntitlementEvent(revoked, {})
    } else {
      await this.deps.orders.save({ ...order, state: 'refunded' })
    }
    await this.audit('commerce.fact.applied', 'allowed', {
      factId: fact.factId,
      orderId: order.id,
      kind: fact.kind,
    })
  }

  /**
   * The outbox append is part of the same commit as the ledger change
   * that produced it: a crash after this point loses nothing, because
   * delivery is a separate, resumable pump over persisted rows.
   */
  private async appendEntitlementEvent(
    entitlement: CommerceEntitlement,
    extra: Record<string, unknown>,
  ): Promise<CommerceOutboxEvent> {
    return this.deps.outbox.append({
      id: this.createId('evt'),
      plugin: entitlement.plugin,
      siteId: entitlement.siteId,
      kind: 'entitlement.changed',
      aggregate: entitlement.orderId,
      revision: entitlement.revision,
      body: {
        line: entitlement.lineId,
        state: entitlement.state,
        account: entitlement.accountId,
        offerRevision: this.deps.offers().get(entitlement.offerId)?.revision ?? entitlement.offerId,
        entitlement: entitlement.entitlement,
        ...extra,
      },
      createdAt: this.iso(),
    })
  }

  /* -- delivery pump, cursor replay, reconciliation ---------------------- */

  async pumpDeliveries(): Promise<{ delivered: number; retried: number; deadLettered: number }> {
    await this.assertStoresAvailable()
    const events = [...(await this.deps.outbox.loadAll())].sort((a, b) => a.sequence - b.sequence)
    await this.assertStoresAvailable()
    let delivered = 0
    let retried = 0
    let deadLettered = 0
    for (const event of events) {
      if (event.plugin === null) continue // CMS-native: no external consumer to deliver to.
      const plugin = event.plugin
      let delivery = await this.deps.deliveries.loadFor(event.id, plugin)
      if (delivery && (delivery.status === 'delivered' || delivery.status === 'dead-letter'))
        continue
      if (!delivery) {
        delivery = await this.deps.deliveries.save({
          id: this.createId('delivery'),
          eventId: event.id,
          plugin,
          siteId: event.siteId,
          status: 'pending',
          attempts: 0,
          duplicate: false,
          lastError: null,
          deliveredAt: null,
          chapters: [],
          createdAt: this.iso(),
          updatedAt: this.iso(),
        })
      }
      // A09-fix-3 (B08, F-12): the lifecycle gate. "Disabled" is the
      // operator's incident lever, and it must stop consumption, not
      // just invocation: before this gate the pump delivered pending
      // events into a disabled package's consumer (its mirror and
      // inbox were written) while invokes against the same package
      // refused 503 — the two paths disagreed about what "disabled"
      // means. The derived state `disabled` arises only from an
      // operator's deliberate position — a plain disable, or grants
      // revoked / no longer reviewed (the A01 derivation yields it
      // from nothing else; health derives `degraded`, drift derives
      // `incompatible`/`failed`) — so a delivery whose consumer of
      // record is `disabled` PARKS: the row stays pending, no attempt
      // is burned against the refusal budget, nothing dead-letters
      // for a state the operator chose, and the row's lastError
      // carries the parked reason (with the record's diagnostics)
      // for the operator surface. The transport is never called, so
      // the consumer applies nothing. Re-enabling releases the
      // delivery on the next pump, exactly once — the row is still
      // the durable cursor. Every other state follows the
      // pre-existing doctrine unchanged: a never-enabled or absent
      // consumer and a refusing consumer are the transport's
      // outcomes (retry, then dead-letter with the diagnosis), and
      // an uninstalled consumer has no record to park behind — its
      // rows take the same refusal path, with re-drive (A09-fix-2)
      // as the operator's way back if the package returns.
      const consumerRecord = this.deps.lifecycle
        .records()
        .find((entry) => entry.manifest.key === plugin)
      if (consumerRecord?.state === 'disabled') {
        const diagnostics = consumerRecord.diagnostics.filter(Boolean)
        const parkedReason = (
          `delivery parked: plugin ${plugin} is disabled` +
          (diagnostics.length ? ` (${diagnostics.join('; ')})` : '') +
          `; event ${event.id} is held unconsumed until the package is re-enabled`
        ).slice(0, 500)
        if (delivery.lastError !== parkedReason) {
          await this.deps.deliveries.save({
            ...delivery,
            lastError: parkedReason,
            updatedAt: this.iso(),
          })
        }
        continue
      }
      const message = this.toEventMessage(event)
      const validation = validateProtocolMessageV1(message)
      let result: { delivered: boolean; duplicate: boolean; error?: string }
      if (!validation.ok) {
        result = {
          delivered: false,
          duplicate: false,
          error: `outbox event failed protocol validation: ${validation.issues.map((issue) => issue.code).join(', ')}`,
        }
      } else {
        try {
          result = await this.deps.transport.deliver(plugin, message)
        } catch (error) {
          result = { delivered: false, duplicate: false, error: safeError(error) }
        }
      }
      if (result.delivered) {
        await this.deps.deliveries.save({
          ...delivery,
          status: 'delivered',
          attempts: delivery.attempts + 1,
          duplicate: result.duplicate,
          lastError: null,
          deliveredAt: this.iso(),
          updatedAt: this.iso(),
        })
        delivered += 1
        continue
      }
      const attempts = delivery.attempts + 1
      if (attempts >= this.maxDeliveryAttempts) {
        await this.deps.deliveries.save({
          ...delivery,
          status: 'dead-letter',
          attempts,
          lastError: result.error ?? 'unavailable',
          updatedAt: this.iso(),
        })
        deadLettered += 1
        // A09-fix-2: a dead-letter in a re-driven chapter must be
        // distinguishable from the first — the alert names the
        // chapter it died in, so the operator's trail shows both.
        const chapters = delivery.chapters ?? []
        const chapterNote =
          chapters.length > 0
            ? ` in chapter ${chapters.length + 1} (the delivery was re-driven ${chapters.length} time${chapters.length === 1 ? '' : 's'} after earlier dead-letters)`
            : ''
        await this.deps.alerts.alert({
          kind: 'delivery-dead-letter',
          siteId: event.siteId,
          orderId: event.aggregate,
          plugin,
          detail: `event ${event.id} could not be delivered after ${attempts} attempts${chapterNote}: ${result.error ?? 'unavailable'}`,
          occurredAt: this.iso(),
        })
      } else {
        await this.deps.deliveries.save({
          ...delivery,
          status: 'pending',
          attempts,
          lastError: result.error ?? 'unavailable',
          updatedAt: this.iso(),
        })
        retried += 1
      }
    }
    return { delivered, retried, deadLettered }
  }

  /**
   * EXTENSION-PRO A09-fix-2: operator re-drive of a dead-lettered
   * delivery. The pump never revisits a dead-letter (B06-rerun-4
   * located the boundary: the parked/retrying state recovers when
   * the consumer gains its hook, the dead-letter state did not) —
   * so once the operator has fixed the cause, this is the
   * sanctioned path back. The dead-lettered chapter is closed into
   * the row's `chapters` history (attempts and diagnosis preserved
   * on the record) and the row returns to `pending` with a fresh
   * retry budget; the next pump attempts delivery to the consumer
   * of record under the current composition rules. Only a
   * dead-lettered row can be re-driven: a pending row is already
   * the pump's work and a delivered row is the ack record — both
   * are refused, and every outcome is audited.
   */
  async redriveDelivery(input: {
    eventId: string
    plugin: string
    by?: string | null
  }): Promise<CommerceDelivery> {
    await this.assertStoresAvailable()
    if (!input.eventId || !input.plugin)
      throw new CommerceError(
        'commerce.invalid',
        'Re-driving a delivery requires an event ID and a plugin key.',
      )
    const delivery = await this.deps.deliveries.loadFor(input.eventId, input.plugin)
    await this.assertStoresAvailable()
    if (!delivery) {
      await this.audit('commerce.delivery.redrive', 'denied', {
        eventId: input.eventId,
        plugin: input.plugin,
        reason: 'no such delivery',
        by: input.by ?? null,
      })
      throw new CommerceError(
        'commerce.delivery_not_found',
        `No delivery exists for event ${input.eventId} and plugin ${input.plugin}.`,
        404,
      )
    }
    if (delivery.status !== 'dead-letter') {
      await this.audit('commerce.delivery.redrive', 'denied', {
        deliveryId: delivery.id,
        eventId: delivery.eventId,
        plugin: delivery.plugin,
        siteId: delivery.siteId,
        reason: `delivery is ${delivery.status}, not dead-letter`,
        by: input.by ?? null,
      })
      throw new CommerceError(
        'commerce.delivery_not_dead_letter',
        `Delivery for event ${delivery.eventId} is ${delivery.status}; only a dead-lettered delivery can be re-driven.`,
        409,
      )
    }
    const chapters = delivery.chapters ?? []
    const closed: CommerceDeliveryChapter = {
      chapter: chapters.length + 1,
      attempts: delivery.attempts,
      lastError: delivery.lastError,
      deadLetteredAt: delivery.updatedAt,
      redrivenAt: this.iso(),
      redrivenBy: input.by ?? null,
    }
    const redriven = await this.deps.deliveries.save({
      ...delivery,
      status: 'pending',
      attempts: 0,
      lastError: null,
      chapters: [...chapters, closed],
      updatedAt: this.iso(),
    })
    await this.audit('commerce.delivery.redriven', 'allowed', {
      deliveryId: redriven.id,
      eventId: redriven.eventId,
      plugin: redriven.plugin,
      siteId: redriven.siteId,
      closedChapter: closed.chapter,
      chapter: closed.chapter + 1,
      closedAttempts: closed.attempts,
      by: input.by ?? null,
    })
    return redriven
  }

  /** The consumer's cursor axis: the highest delivered sequence for one plugin + site. */
  async deliveryCursor(input: { plugin: string; siteId: string }): Promise<number> {
    await this.assertStoresAvailable()
    const events = await this.deps.outbox.loadAll()
    const deliveries = await this.deps.deliveries.loadAll()
    await this.assertStoresAvailable()
    const deliveredIds = new Set(
      deliveries
        .filter((entry) => entry.status === 'delivered')
        .map((entry) => `${entry.plugin}:${entry.eventId}`),
    )
    let cursor = 0
    for (const event of events) {
      if (event.plugin !== input.plugin || event.siteId !== input.siteId) continue
      if (deliveredIds.has(`${input.plugin}:${event.id}`)) cursor = Math.max(cursor, event.sequence)
    }
    return cursor
  }

  /**
   * Scoped replay feed: the canonical recovery path for missed
   * events. Reads are scoped by site (and optionally plugin); the
   * cursor is the outbox sequence, and `nextCursor` is the sequence
   * of the last event returned.
   */
  async replayFeed(input: {
    siteId: string
    plugin?: string
    afterSequence?: number
    beforeSequence?: number
    limit?: number
  }): Promise<{ events: CommerceFeedEvent[]; nextCursor: number }> {
    await this.assertStoresAvailable()
    const after = input.afterSequence ?? 0
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
    const loaded = await this.deps.outbox.loadAll()
    await this.assertStoresAvailable()
    const events = [...loaded]
      .filter((event) => event.siteId === input.siteId)
      .filter((event) => (input.plugin ? event.plugin === input.plugin : true))
      .filter((event) => event.sequence > after)
      .filter((event) =>
        input.beforeSequence === undefined ? true : event.sequence < input.beforeSequence,
      )
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit)
    return {
      events: events.map((event) => this.toEventMessage(event)),
      nextCursor: events.length > 0 ? events[events.length - 1].sequence : after,
    }
  }

  /**
   * Full comparison by stable ID between the fact log, the
   * entitlement ledger and the outbox. Discrepancies are named, never
   * silently repaired — reconciliation reports; operators decide.
   */
  async reconcile(input: { siteId: string }): Promise<{
    ok: boolean
    discrepancies: { kind: string; id: string; detail: string }[]
    counts: { orders: number; entitlements: number; events: number; facts: number }
  }> {
    await this.assertStoresAvailable()
    const [orders, entitlements, events, facts, deliveries] = await Promise.all([
      this.deps.orders.loadAll(),
      this.deps.entitlements.loadAll(),
      this.deps.outbox.loadAll(),
      this.deps.facts.loadAll(),
      this.deps.deliveries.loadAll(),
    ])
    await this.assertStoresAvailable()
    const siteOrders = orders.filter((order) => order.siteId === input.siteId)
    const siteEntitlements = entitlements.filter((entry) => entry.siteId === input.siteId)
    const siteEvents = events.filter((event) => event.siteId === input.siteId)
    const discrepancies: { kind: string; id: string; detail: string }[] = []

    for (const order of siteOrders) {
      if (order.state !== 'fulfilled') continue
      const entitlement = siteEntitlements.find((entry) => entry.id === order.fulfillmentKey)
      if (!entitlement)
        discrepancies.push({
          kind: 'missing-fulfillment',
          id: order.fulfillmentKey,
          detail: `order ${order.id} is fulfilled but no entitlement exists for its fulfillment key`,
        })
    }
    for (const entitlement of siteEntitlements) {
      const event = siteEvents.find(
        (entry) =>
          entry.aggregate === entitlement.orderId &&
          entry.revision === entitlement.revision &&
          entry.body.state === entitlement.state,
      )
      if (!event)
        discrepancies.push({
          kind: 'missing-event',
          id: entitlement.id,
          detail: `entitlement ${entitlement.id} is at revision ${entitlement.revision} (${entitlement.state}) with no matching outbox event`,
        })
      const order = siteOrders.find((entry) => entry.id === entitlement.orderId)
      if (order && order.state === 'refunded' && entitlement.state === 'active')
        discrepancies.push({
          kind: 'state-drift',
          id: entitlement.id,
          detail: `order ${order.id} is refunded but entitlement ${entitlement.id} is still active`,
        })
    }
    // A08-fix-2 (B07 F-08): an event whose delivery exhausted the
    // pump's retries is a fact of record, not a silent gap — the
    // consumer never applied it, and reconciliation says so, naming
    // the recorded delivery error. Pending deliveries are transient
    // and are not flagged; dead-letter is the terminal state.
    for (const event of siteEvents) {
      if (event.plugin === null) continue
      const delivery = deliveries.find(
        (entry) => entry.eventId === event.id && entry.plugin === event.plugin,
      )
      if (delivery && delivery.status === 'dead-letter')
        discrepancies.push({
          kind: 'undelivered-event',
          id: event.id,
          detail: `event ${event.id} for ${event.plugin} dead-lettered after ${delivery.attempts} attempts and was never applied by the consumer: ${delivery.lastError ?? 'unavailable'}`,
        })
    }
    return {
      ok: discrepancies.length === 0,
      discrepancies,
      counts: {
        orders: siteOrders.length,
        entitlements: siteEntitlements.length,
        events: siteEvents.length,
        facts: facts.filter((fact) => fact.siteId === input.siteId).length,
      },
    }
  }

  private toEventMessage(event: CommerceOutboxEvent): CommerceFeedEvent {
    return {
      v: 1,
      event: event.id,
      site: event.siteId,
      kind: event.kind,
      aggregate: event.aggregate,
      revision: event.revision,
      // A01-fix-2 (B03 gap-02): the outbox sequence rides on the
      // envelope itself, on the delivery path exactly as on the
      // replay feed — the envelope B validates is the envelope A
      // sends, and a consumer can hold its cursor from a delivery.
      sequence: event.sequence,
      body: event.body,
    }
  }

  /* -- scoped host reads -------------------------------------------------- */

  /**
   * Scoped reads for plugins and support. Existence is hidden across
   * sites: a read scoped to the wrong site is indistinguishable from
   * a read of something that does not exist.
   */
  async readEntitlement(input: {
    siteId: string
    accountId: string
    entitlement: string
  }): Promise<{
    found: boolean
    state?: CommerceEntitlementState
    revision?: number
    startsAt?: string
    endsAt?: string | null
    revokedAt?: string | null
  }> {
    await this.assertStoresAvailable()
    const allEntitlements = await this.deps.entitlements.loadAll()
    await this.assertStoresAvailable()
    const match = allEntitlements.find(
      (entry) =>
        entry.siteId === input.siteId &&
        entry.accountId === input.accountId &&
        entry.entitlement === input.entitlement,
    )
    if (!match) return { found: false }
    return {
      found: true,
      state: match.state,
      revision: match.revision,
      startsAt: match.startsAt,
      endsAt: match.endsAt,
      revokedAt: match.revokedAt,
    }
  }

  async readPublishedOffer(input: { offerId: string }): Promise<{
    found: boolean
    offer?: {
      id: string
      label: string
      kind: CommerceOfferKind
      entitlement: string
      amountMinor: string
      currency: string
      revision: string
    }
    ready?: boolean
    reason?: string | null
  }> {
    const offer = this.deps.offers().get(input.offerId)
    if (!offer || !offer.published) return { found: false }
    const readiness = this.readinessFor(offer)
    return {
      found: true,
      offer: {
        id: offer.id,
        label: offer.label,
        kind: offer.kind,
        entitlement: offer.entitlement,
        amountMinor: offer.amountMinor,
        currency: offer.currency,
        revision: offer.revision,
      },
      ready: readiness.ready,
      reason: readiness.reason,
    }
  }

  async readMembership(input: { siteId: string; accountId: string }): Promise<{
    found: boolean
    member?: boolean
    entitlements?: string[]
  }> {
    await this.assertStoresAvailable()
    const allEntitlements = await this.deps.entitlements.loadAll()
    await this.assertStoresAvailable()
    const active = allEntitlements.filter(
      (entry) =>
        entry.siteId === input.siteId &&
        entry.accountId === input.accountId &&
        entry.state === 'active' &&
        (!entry.endsAt || entry.endsAt > this.iso()),
    )
    if (active.length === 0) return { found: false }
    return {
      found: true,
      member: true,
      entitlements: [...new Set(active.map((entry) => entry.entitlement))],
    }
  }

  async readSupportHandoff(input: { siteId: string; orderId: string }): Promise<{
    found: boolean
    order?: {
      id: string
      state: CommerceOrderState
      offerId: string
      offerRevision: string
      amountMinor: string
      currency: string
      accountId: string
    }
    entitlement?: { state: CommerceEntitlementState; revision: number } | null
    facts?: { kind: SettlementFactKind; revision: number; outcome: FactOutcome }[]
    deliveries?: { eventId: string; status: CommerceDeliveryStatus }[]
  }> {
    await this.assertStoresAvailable()
    const order = await this.deps.orders.loadById(input.orderId)
    await this.assertStoresAvailable()
    if (!order || order.siteId !== input.siteId) return { found: false }
    const entitlement = await this.deps.entitlements.loadByFulfillmentKey(order.fulfillmentKey)
    const facts = (await this.deps.facts.loadAll())
      .filter((fact) => fact.orderId === order.id)
      .map((fact) => ({ kind: fact.kind, revision: fact.revision, outcome: fact.outcome }))
    const events = (await this.deps.outbox.loadAll()).filter(
      (event) => event.aggregate === order.id,
    )
    const deliveries = (await this.deps.deliveries.loadAll())
      .filter((entry) => events.some((event) => event.id === entry.eventId))
      .map((entry) => ({ eventId: entry.eventId, status: entry.status }))
    return {
      found: true,
      order: {
        id: order.id,
        state: order.state,
        offerId: order.offerId,
        offerRevision: order.offerRevision,
        amountMinor: order.amountMinor,
        currency: order.currency,
        accountId: order.accountId,
      },
      entitlement: entitlement
        ? { state: entitlement.state, revision: entitlement.revision }
        : null,
      facts,
      deliveries,
    }
  }

  /* -- private account actions -------------------------------------------- */

  private assertAccountActor(actorId: string, accountId: string): void {
    if (!actorId || actorId !== accountId)
      throw new CommerceError(
        'protocol.forbidden',
        'Account actions are private to the account holder.',
        403,
      )
  }

  async listAccountOrders(input: {
    actorId: string
    siteId: string
    accountId: string
  }): Promise<CommerceOrder[]> {
    await this.assertStoresAvailable()
    this.assertAccountActor(input.actorId, input.accountId)
    const allOrders = await this.deps.orders.loadAll()
    await this.assertStoresAvailable()
    return allOrders.filter(
      (order) => order.siteId === input.siteId && order.accountId === input.accountId,
    )
  }

  async cancelAccountOrder(input: {
    actorId: string
    siteId: string
    accountId: string
    orderId: string
  }): Promise<CommerceOrder> {
    await this.assertStoresAvailable()
    this.assertAccountActor(input.actorId, input.accountId)
    const order = await this.deps.orders.loadById(input.orderId)
    if (!order || order.siteId !== input.siteId || order.accountId !== input.accountId)
      throw new CommerceError('commerce.order_not_found', `Unknown order: ${input.orderId}`, 404)
    if (order.state !== 'pending')
      throw new CommerceError(
        'commerce.order_not_cancellable',
        `Order ${order.id} is ${order.state}; only a pending order can be cancelled by its account.`,
        409,
      )
    const cancelled: CommerceOrder = { ...order, state: 'cancelled', updatedAt: this.iso() }
    const saved = await this.deps.orders.save(cancelled)
    await this.audit('commerce.order.cancelled', 'allowed', {
      orderId: saved.id,
      siteId: saved.siteId,
      by: 'account',
    })
    return saved
  }

  async cancelAccountEntitlement(input: {
    actorId: string
    siteId: string
    accountId: string
    entitlementId: string
  }): Promise<CommerceEntitlement> {
    await this.assertStoresAvailable()
    this.assertAccountActor(input.actorId, input.accountId)
    const entitlement = await this.deps.entitlements.loadByFulfillmentKey(input.entitlementId)
    if (
      !entitlement ||
      entitlement.siteId !== input.siteId ||
      entitlement.accountId !== input.accountId
    )
      throw new CommerceError(
        'commerce.entitlement_not_found',
        `Unknown entitlement: ${input.entitlementId}`,
        404,
      )
    if (entitlement.state !== 'active')
      throw new CommerceError(
        'commerce.entitlement_not_active',
        `Entitlement ${entitlement.id} is ${entitlement.state}.`,
        409,
      )
    const revoked: CommerceEntitlement = {
      ...entitlement,
      state: 'revoked',
      revokedAt: this.iso(),
      revokeReason: 'account-cancelled',
      revision: entitlement.revision + 1,
    }
    await this.deps.entitlements.save(revoked)
    const order = await this.deps.orders.loadById(entitlement.orderId)
    if (order && order.state === 'fulfilled')
      await this.deps.orders.save({ ...order, state: 'cancelled', updatedAt: this.iso() })
    await this.appendEntitlementEvent(revoked, { reason: 'account-cancelled' })
    await this.audit('commerce.entitlement.cancelled', 'allowed', {
      entitlementId: revoked.id,
      orderId: revoked.orderId,
      siteId: revoked.siteId,
      by: 'account',
    })
    return revoked
  }
}

/* ------------------------------------------------------------------ */
/* Reference consumer inbox (the A01 protocol's consumer rules)        */
/* ------------------------------------------------------------------ */

/**
 * The consumer half of the frozen protocol, implemented once here so
 * native consumers and tests share it: deduplicate by (site, event),
 * ignore stale revisions, detect gaps, and acknowledge only what was
 * applied or safely classified. Recording the inbox row and the
 * intent in one transaction is the consumer's store concern; this
 * class is the decision procedure that store wraps.
 */
export class CommerceEventInbox {
  private readonly seen = new Set<string>()
  private readonly aggregateRevision = new Map<string, number>()
  readonly applied: EventMessageV1[] = []
  /** Every event ID ever sighted (applied, duplicate or stale) — the stable-ID comparison set. */
  readonly seenEventIds: string[] = []

  receive(event: EventMessageV1): {
    ack: boolean
    duplicate?: boolean
    stale?: boolean
    gap?: boolean
  } {
    const seenKey = `${event.site}:${event.event}`
    if (this.seen.has(seenKey)) return { ack: true, duplicate: true }
    const revisionKey = `${event.site}:${event.aggregate}`
    const last = this.aggregateRevision.get(revisionKey) ?? 0
    this.seen.add(seenKey)
    this.seenEventIds.push(event.event)
    if (event.revision <= last) return { ack: true, stale: true }
    const gap = event.revision > last + 1
    this.aggregateRevision.set(revisionKey, event.revision)
    this.applied.push(structuredClone(event))
    return gap ? { ack: true, gap: true } : { ack: true }
  }

  lastRevision(site: string, aggregate: string): number {
    return this.aggregateRevision.get(`${site}:${aggregate}`) ?? 0
  }
}
