/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix-3: B08 finding F-12 — the commerce delivery
// path did not gate on the package's lifecycle state. With Workshops
// enabled → order settled → package disabled, `commerce.pump`
// returned {delivered: 1} and the entitlement landed in the plugin's
// mirror while invokes refused 503: "disabled" stopped invocation
// but not consumption.
//
// The fix parks deliveries whose consumer of record is in the
// derived `disabled` state (the operator's deliberate position —
// a plain disable, or grants revoked/unreviewed, the two ways the
// A01 derivation yields `disabled`): the row stays pending, no
// attempt is burned, nothing dead-letters, and the row's lastError
// carries the parked reason. Re-enabling releases the delivery
// exactly once. Every other state follows the pre-existing doctrine
// unchanged — a refusing consumer still burns attempts to a
// dead-letter, and a never-enabled consumer's delivery follows the
// transport exactly as before (the gate does not widen).
//
// Written failing-first: the disabled-delivery assertions failed
// against the pre-fix pump (delivered: 1, mirror applied, attempts
// burned on later pumps).
import { describe, expect, it } from 'vitest'

import type { EventMessageV1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionCommerceService,
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
  InMemoryCommerceDeliveryStore,
  InMemoryCommerceEntitlementStore,
  InMemoryCommerceFactStore,
  InMemoryCommerceOrderStore,
  InMemoryCommerceOutboxStore,
  CommerceEventInbox,
  commerceOffers,
  registerCommerceOffer,
  type CommerceEventTransport,
  type CommerceOffer,
} from '../../src/modules/extensions/commerce'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'

const PLUGIN = 'example.workshops'
const SITE = 'site-a'
const ACCOUNT = 'user-9'
const NOW = '2026-12-27T03:00:00.000Z'

const workshopsManifest = (): ExtensionManifest =>
  ({
    key: PLUGIN,
    version: '1.0.0',
    family: 'trusted-plugin',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: ['commerce.orders', 'payments.checkout.one_time', 'payments.subscription.recurring'],
    requires: [],
    permissions: [],
    configSchema: { version: 1, jsonSchema: { type: 'object' } },
    migrations: { owner: PLUGIN, versions: [] },
    failureMode: 'fail-closed',
    dataOwner: PLUGIN,
    exportOwner: PLUGIN,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'none',
      peak: 'none',
      separateWorker: false,
      externalProvider: false,
      concurrency: 1,
      degradedMode: 'unavailable',
    },
  }) as ExtensionManifest

const lifecycleWithWorkshops = () => {
  const service = new ExtensionLifecycleService(
    { coreVersion: '0.1.0', schemaVersion: '1.0.0', grantedPermissions: [] },
    new InMemoryExtensionRecordStore(),
  )
  service.discover({
    manifest: workshopsManifest(),
    source: 'local-deployment',
    trusted: true,
    hooks: { health: async () => ({ status: 'healthy' as const }) },
  })
  return service
}

const workshopOffer: CommerceOffer = {
  id: 'example.workshops.intro-class',
  plugin: PLUGIN,
  label: 'Intro workshop seat',
  kind: 'one-time',
  entitlement: 'workshops.access',
  amountMinor: '2500',
  currency: 'USD',
  revision: 'class-1',
  published: true,
  checkoutCapability: 'payments.checkout.one_time',
}
registerCommerceOffer(workshopOffer)

/** A transport whose consumer side is a real CommerceEventInbox mirror. */
class MirrorTransport implements CommerceEventTransport {
  readonly calls: { plugin: string; event: EventMessageV1 }[] = []
  readonly outage = new Set<string>()
  constructor(private readonly inbox: CommerceEventInbox) {}
  async deliver(plugin: string, event: EventMessageV1) {
    this.calls.push({ plugin, event: structuredClone(event) })
    if (this.outage.has(plugin)) return { delivered: false, duplicate: false, error: 'unavailable' }
    const result = this.inbox.receive(event)
    return { delivered: result.ack, duplicate: result.duplicate === true }
  }
}

const harness = (lifecycle = lifecycleWithWorkshops()) => {
  const stores = {
    facts: new InMemoryCommerceFactStore(),
    orders: new InMemoryCommerceOrderStore(),
    entitlements: new InMemoryCommerceEntitlementStore(),
    outbox: new InMemoryCommerceOutboxStore(),
    deliveries: new InMemoryCommerceDeliveryStore(),
  }
  const inbox = new CommerceEventInbox()
  const transport = new MirrorTransport(inbox)
  const alerts = new InMemoryCommerceAlertSink()
  const audit = new InMemoryCommerceAuditSink()
  let idCounter = 0
  const service = new ExtensionCommerceService({
    lifecycle,
    offers: () => commerceOffers(),
    ...stores,
    transport,
    alerts,
    audit,
    now: () => new Date(NOW),
    createId: (prefix: string) => `${prefix}-${++idCounter}`,
  })
  return { service, stores, transport, inbox, alerts, audit, lifecycle }
}

const settleWorkshopsOrder = async (service: ExtensionCommerceService, key: string) => {
  const order = await service.beginCheckout({
    siteId: SITE,
    accountId: ACCOUNT,
    offerId: workshopOffer.id,
    checkoutKey: `checkout-${key}`,
  })
  const applied = await service.applyFact({
    factId: `fact-${key}`,
    kind: 'settled',
    siteId: SITE,
    orderId: order.id,
    revision: 1,
    amountMinor: '2500',
    currency: 'USD',
    occurredAt: NOW,
  })
  expect(applied.outcome).toBe('applied')
  return order
}

describe('EXTENSION-PRO A09-fix-3 — F-12: delivery parks while the consumer is disabled', () => {
  it('disabled consumer: pump delivers 0, burns no attempts, row carries the parked reason; re-enable delivers exactly once', async () => {
    const { service, stores, transport, inbox, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)
    await settleWorkshopsOrder(service, 'f12')

    const [event] = await stores.outbox.loadAll()
    expect(event).toBeDefined()

    // The operator disables the package — B08's exact repro point.
    const disabled = await lifecycle.disable(PLUGIN)
    expect(disabled.state).toBe('disabled')
    expect(lifecycle.records().find((entry) => entry.manifest.key === PLUGIN)?.state).toBe(
      'disabled',
    )

    const parked = await service.pumpDeliveries()
    expect(parked).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    // The transport was never even called: consumption did not happen.
    expect(transport.calls).toEqual([])
    expect(inbox.applied).toEqual([])
    expect(inbox.seenEventIds).toEqual([])

    const row = await stores.deliveries.loadFor(event.id, PLUGIN)
    expect(row?.status).toBe('pending')
    expect(row?.attempts).toBe(0)
    expect(row?.lastError).toMatch(/disabled/)
    expect(row?.lastError).toMatch(/parked/)

    // Repeated pumps while disabled burn nothing and dead-letter nothing.
    const parkedAgain = await service.pumpDeliveries()
    expect(parkedAgain).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    const rowAfter = await stores.deliveries.loadFor(event.id, PLUGIN)
    expect(rowAfter?.status).toBe('pending')
    expect(rowAfter?.attempts).toBe(0)

    // Reconciliation stays honest: the delivery is visibly parked on
    // its row, not a silent gap — no undelivered-event discrepancy.
    const reconciliation = await service.reconcile({ siteId: SITE })
    expect(reconciliation.ok).toBe(true)
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)

    // Re-enable: the next pump delivers the parked event exactly once.
    await lifecycle.enable(PLUGIN)
    const released = await service.pumpDeliveries()
    expect(released).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })
    expect(inbox.applied.map((entry) => entry.event)).toEqual([event.id])
    const deliveredRow = await stores.deliveries.loadFor(event.id, PLUGIN)
    expect(deliveredRow?.status).toBe('delivered')
    expect(deliveredRow?.attempts).toBe(1)
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(event.sequence)

    // And no second application on a further pump.
    const noop = await service.pumpDeliveries()
    expect(noop).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    expect(inbox.applied).toHaveLength(1)
  })

  it('a refusing consumer while ENABLED still burns attempts to a dead-letter (the doctrine the gate must not swallow)', async () => {
    const { service, stores, transport, alerts, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)
    await settleWorkshopsOrder(service, 'refusing')
    const [event] = await stores.outbox.loadAll()

    transport.outage.add(PLUGIN)
    expect(await service.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await service.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await service.pumpDeliveries()).toEqual({ delivered: 0, retried: 0, deadLettered: 1 })

    const row = await stores.deliveries.loadFor(event.id, PLUGIN)
    expect(row?.status).toBe('dead-letter')
    expect(row?.attempts).toBe(3)
    expect(row?.lastError).toBe('unavailable')
    expect(alerts.entries.some((entry) => entry.kind === 'delivery-dead-letter')).toBe(true)
  })

  it('a never-enabled consumer follows the existing path unchanged (the gate fires only on disabled)', async () => {
    const { service, stores, transport, inbox, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    expect(lifecycle.records().find((entry) => entry.manifest.key === PLUGIN)?.state).toBe(
      'installed',
    )

    // A delivery row can exist for a plugin that was never enabled
    // (a fact applied in an earlier window); the pump's treatment of
    // it is the pre-existing doctrine, untouched by the gate: the
    // transport is consulted exactly as before.
    const seeded = await stores.outbox.append({
      id: 'evt-never-enabled',
      plugin: PLUGIN,
      siteId: SITE,
      kind: 'entitlement.changed',
      aggregate: 'order-never-enabled',
      revision: 1,
      body: {
        line: 'line-1',
        state: 'active',
        account: ACCOUNT,
        offerRevision: 'class-1',
        entitlement: 'workshops.access',
      },
      createdAt: NOW,
    })

    const summary = await service.pumpDeliveries()
    expect(summary).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })
    expect(transport.calls.map((call) => call.event.event)).toEqual([seeded.id])
    expect(inbox.applied.map((entry) => entry.event)).toEqual([seeded.id])
    const row = await stores.deliveries.loadFor(seeded.id, PLUGIN)
    expect(row?.status).toBe('delivered')
  })
})
