/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09: connect commerce and durable events.
//
// Written failing-first: generic offer + checkout contributions with
// capability-readiness gating, CMS-owned settlement facts (settled /
// pending / refunded / duplicate / reordered / missed), a transactional
// outbox with cursor recovery, scoped replay and reconciliation, scoped
// host reads (entitlement, published offer, membership, support
// handoff), private account actions, and the consumer protocol rules
// (dedupe by (site,event), ack after commit, stale ignored, gap →
// re-read canonical state). A paid redirect never fulfills an order.
import { describe, expect, it } from 'vitest'

import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  CommerceError,
  ExtensionCommerceService,
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
  InMemoryCommerceDeliveryStore,
  InMemoryCommerceEntitlementStore,
  InMemoryCommerceFactStore,
  InMemoryCommerceOrderStore,
  InMemoryCommerceOutboxStore,
  InMemoryCommerceTransport,
  CommerceEventInbox,
  commerceOffer,
  commerceOffers,
  registerCommerceOffer,
  type CommerceOffer,
} from '../../src/modules/extensions/commerce'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'

const PLUGIN = 'example.workshops'
const SITE = 'site-a'
const OTHER_SITE = 'site-b'
const ACCOUNT = 'user-9'
const NOW = '2026-12-26T15:00:00.000Z'

let healthStatus: 'healthy' | 'degraded' | 'failed' = 'healthy'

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
    hooks: { health: async () => ({ status: healthStatus }) },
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

const subscriptionOffer: CommerceOffer = {
  id: 'example.workshops.membership',
  plugin: PLUGIN,
  label: 'Workshop membership',
  kind: 'subscription',
  entitlement: 'workshops.member',
  amountMinor: '900',
  currency: 'USD',
  revision: 'member-1',
  published: true,
  checkoutCapability: 'payments.subscription.recurring',
}

const nativeOffer: CommerceOffer = {
  id: 'renegade.cms.guide',
  plugin: null,
  label: 'Printed field guide',
  kind: 'one-time',
  entitlement: 'guide.access',
  amountMinor: '1200',
  currency: 'USD',
  revision: 'guide-1',
  published: true,
  checkoutCapability: 'payments.checkout.one_time',
}

const draftOffer: CommerceOffer = {
  ...workshopOffer,
  id: 'example.workshops.secret-class',
  revision: 'class-0',
  published: false,
}

const harness = (lifecycle = lifecycleWithWorkshops()) => {
  const stores = {
    facts: new InMemoryCommerceFactStore(),
    orders: new InMemoryCommerceOrderStore(),
    entitlements: new InMemoryCommerceEntitlementStore(),
    outbox: new InMemoryCommerceOutboxStore(),
    deliveries: new InMemoryCommerceDeliveryStore(),
  }
  const transport = new InMemoryCommerceTransport()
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
  return { service, stores, transport, alerts, audit, lifecycle }
}

const enableWorkshops = async (lifecycle: ExtensionLifecycleService) => {
  lifecycle.install(PLUGIN)
  await lifecycle.enable(PLUGIN)
}

const checkout = (
  service: ExtensionCommerceService,
  overrides: Partial<Parameters<ExtensionCommerceService['beginCheckout']>[0]> = {},
) =>
  service.beginCheckout({
    siteId: SITE,
    accountId: ACCOUNT,
    offerId: workshopOffer.id,
    checkoutKey: 'checkout-1',
    ...overrides,
  })

const settledFact = (orderId: string, overrides: Record<string, unknown> = {}) => ({
  factId: 'fact-settle-1',
  kind: 'settled' as const,
  siteId: SITE,
  orderId,
  revision: 1,
  amountMinor: '2500',
  currency: 'USD',
  occurredAt: NOW,
  ...overrides,
})

describe('A09 offer registry', () => {
  it('rejects malformed offers and conflicting duplicates; identical duplicate is a no-op', () => {
    expect(() => registerCommerceOffer({ ...workshopOffer, id: 'not-qualified' })).toThrowError(
      CommerceError,
    )
    expect(() =>
      registerCommerceOffer({ ...workshopOffer, id: 'other.plugin.offer', plugin: PLUGIN }),
    ).toThrowError(CommerceError)
    expect(() => registerCommerceOffer({ ...workshopOffer, amountMinor: '-5' })).toThrowError(
      CommerceError,
    )
    registerCommerceOffer(workshopOffer)
    registerCommerceOffer(workshopOffer) // identical → no-op
    expect(() => registerCommerceOffer({ ...workshopOffer, amountMinor: '2600' })).toThrowError(
      CommerceError,
    )
    expect(commerceOffer(workshopOffer.id)?.amountMinor).toBe('2500')
  })

  it('registers the subscription, native and draft offers used below', () => {
    registerCommerceOffer(subscriptionOffer)
    registerCommerceOffer(nativeOffer)
    registerCommerceOffer(draftOffer)
    expect(commerceOffers().size).toBeGreaterThanOrEqual(4)
  })
})

describe('A09 checkout readiness gating', () => {
  it('blocks checkout while the providing plugin is not enabled; unrelated native checkout is unaffected', async () => {
    const { service } = harness()
    const readiness = await service.offerReadiness(workshopOffer.id)
    expect(readiness.ready).toBe(false)
    await expect(checkout(service)).rejects.toMatchObject({
      code: 'commerce.checkout_unavailable',
      status: 503,
    })
    // The CMS-native offer has no plugin dependency: it sells regardless.
    const native = await service.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: nativeOffer.id,
      checkoutKey: 'checkout-native',
    })
    expect(native.state).toBe('pending')
  })

  it('becomes ready after install + enable, and blocks again when health fails', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    expect((await service.offerReadiness(workshopOffer.id)).ready).toBe(true)
    const order = await checkout(service)
    expect(order.state).toBe('pending')
    expect(order.fulfillmentKey).toBe(`${order.id}/item-1`)

    healthStatus = 'failed'
    await lifecycle.checkHealth(PLUGIN)
    expect((await service.offerReadiness(workshopOffer.id)).ready).toBe(false)
    await expect(checkout(service, { checkoutKey: 'checkout-2' })).rejects.toMatchObject({
      code: 'commerce.checkout_unavailable',
    })
    healthStatus = 'healthy'
  })

  it('beginCheckout is idempotent by checkout key', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const first = await checkout(service)
    const second = await checkout(service)
    expect(second.id).toBe(first.id)
    expect((await stores.orders.loadAll()).length).toBe(1)
  })
})

describe('A09 settlement facts', () => {
  it('a paid redirect return never fulfills; only a settled fact does', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)

    const returned = await service.noteCheckoutReturn({ orderId: order.id })
    expect(returned.order.state).toBe('pending')
    expect((await stores.entitlements.loadAll()).length).toBe(0)

    const applied = await service.applyFact(settledFact(order.id))
    expect(applied.outcome).toBe('applied')
    const entitlements = await stores.entitlements.loadAll()
    expect(entitlements.length).toBe(1)
    expect(entitlements[0].state).toBe('active')
    expect(entitlements[0].accountId).toBe(ACCOUNT)
    expect((await stores.orders.loadById(order.id))?.state).toBe('fulfilled')

    const events = await stores.outbox.loadAll()
    expect(events.length).toBe(1)
    expect(events[0].kind).toBe('entitlement.changed')
    expect(events[0].aggregate).toBe(order.id)
    expect(events[0].body).toMatchObject({
      line: 'item-1',
      state: 'active',
      account: ACCOUNT,
      offerRevision: 'class-1',
    })
  })

  it('duplicate facts and duplicate settlements produce exactly one fulfillment', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)

    await service.applyFact(settledFact(order.id))
    const duplicate = await service.applyFact(settledFact(order.id))
    expect(duplicate.outcome).toBe('duplicate')
    const secondSettle = await service.applyFact(
      settledFact(order.id, { factId: 'fact-settle-2', revision: 2 }),
    )
    expect(secondSettle.outcome).toBe('applied')
    expect((await stores.entitlements.loadAll()).length).toBe(1)
    expect((await stores.outbox.loadAll()).length).toBe(1)
  })

  it('a pending fact fulfills nothing; the later settled fact does', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    const pending = await service.applyFact(
      settledFact(order.id, { factId: 'fact-pending-1', kind: 'pending' }),
    )
    expect(pending.outcome).toBe('applied')
    expect((await stores.entitlements.loadAll()).length).toBe(0)
    expect((await stores.orders.loadById(order.id))?.state).toBe('pending')
    await service.applyFact(settledFact(order.id, { revision: 2 }))
    expect((await stores.orders.loadById(order.id))?.state).toBe('fulfilled')
  })

  it('a refund revokes the entitlement and the order, with a second outbox event', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))
    const refund = await service.applyFact(
      settledFact(order.id, { factId: 'fact-refund-1', kind: 'refunded', revision: 2 }),
    )
    expect(refund.outcome).toBe('applied')
    const [entitlement] = await stores.entitlements.loadAll()
    expect(entitlement.state).toBe('revoked')
    expect(entitlement.revokeReason).toBe('refunded')
    expect(entitlement.revision).toBe(2)
    expect((await stores.orders.loadById(order.id))?.state).toBe('refunded')
    const events = await stores.outbox.loadAll()
    expect(events.length).toBe(2)
    expect(events[1].body).toMatchObject({ state: 'revoked' })
    expect(events[1].revision).toBe(2)
    const read = await service.readEntitlement({
      siteId: SITE,
      accountId: ACCOUNT,
      entitlement: 'workshops.access',
    })
    expect(read).toMatchObject({ found: true, state: 'revoked' })
  })

  it('reordered facts: a refund at revision 2 lands first and the settled revision 1 is stale', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    const refund = await service.applyFact(
      settledFact(order.id, { factId: 'fact-refund-early', kind: 'refunded', revision: 2 }),
    )
    expect(refund.outcome).toBe('applied')
    const stale = await service.applyFact(settledFact(order.id))
    expect(stale.outcome).toBe('stale')
    expect((await stores.entitlements.loadAll()).length).toBe(0)
    expect((await stores.orders.loadById(order.id))?.state).toBe('refunded')
  })

  it('a settled fact for a cancelled order is paid-but-pending: alert, no fulfillment', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores, alerts } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.cancelAccountOrder({
      actorId: ACCOUNT,
      siteId: SITE,
      accountId: ACCOUNT,
      orderId: order.id,
    })
    const applied = await service.applyFact(settledFact(order.id))
    expect(applied.outcome).toBe('applied')
    expect((await stores.orders.loadById(order.id))?.state).toBe('paid-pending')
    expect((await stores.entitlements.loadAll()).length).toBe(0)
    expect(alerts.entries.map((entry) => entry.kind)).toContain('paid-pending-fulfillment')
  })

  it('a fact scoped to another site cannot touch the order: unmatched + alert', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores, alerts } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    const applied = await service.applyFact(settledFact(order.id, { siteId: OTHER_SITE }))
    expect(applied.outcome).toBe('unmatched')
    expect((await stores.orders.loadById(order.id))?.state).toBe('pending')
    expect((await stores.entitlements.loadAll()).length).toBe(0)
    expect(alerts.entries.map((entry) => entry.kind)).toContain('unmatched-fact')
  })

  it('settling while the plugin is down still fulfills CMS-side and alerts paid-but-pending delivery', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, alerts } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await lifecycle.disable(PLUGIN)
    const applied = await service.applyFact(settledFact(order.id))
    expect(applied.outcome).toBe('applied')
    expect(alerts.entries.map((entry) => entry.kind)).toContain('paid-pending-fulfillment')
  })

  it('a subscription renewal extends the entitlement, emits an event and alerts operators', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores, alerts } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await service.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: subscriptionOffer.id,
      checkoutKey: 'checkout-sub',
    })
    await service.applyFact(
      settledFact(order.id, { factId: 'fact-sub-1', periodEndsAt: '2027-01-26T15:00:00.000Z' }),
    )
    const renewal = await service.applyFact(
      settledFact(order.id, {
        factId: 'fact-sub-2',
        revision: 2,
        renewal: true,
        periodEndsAt: '2027-02-26T15:00:00.000Z',
      }),
    )
    expect(renewal.outcome).toBe('applied')
    const [entitlement] = await stores.entitlements.loadAll()
    expect(entitlement.endsAt).toBe('2027-02-26T15:00:00.000Z')
    expect(entitlement.revision).toBe(2)
    const events = await stores.outbox.loadAll()
    expect(events.length).toBe(2)
    expect(events[1].body).toMatchObject({ state: 'active', renewal: true })
    expect(alerts.entries.map((entry) => entry.kind)).toContain('renewal-settled')
  })
})

describe('A09 outbox delivery, cursor recovery and reconciliation', () => {
  it('restart between commit and delivery: a fresh service instance delivers exactly once', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const first = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(first.service)
    await first.service.applyFact(settledFact(order.id))
    expect(first.transport.calls.length).toBe(0)

    // Restart: a new service instance over the same stores.
    const second = new ExtensionCommerceService({
      lifecycle,
      offers: () => commerceOffers(),
      facts: first.stores.facts,
      orders: first.stores.orders,
      entitlements: first.stores.entitlements,
      outbox: first.stores.outbox,
      deliveries: first.stores.deliveries,
      transport: first.transport,
      alerts: first.alerts,
      audit: first.audit,
      now: () => new Date(NOW),
      createId: (prefix: string) => `${prefix}-restarted`,
    })
    const summary = await second.pumpDeliveries()
    expect(summary.delivered).toBe(1)
    expect(first.transport.calls.length).toBe(1)
    const again = await second.pumpDeliveries()
    expect(again.delivered).toBe(0)
    expect(first.transport.calls.length).toBe(1)
  })

  it('delivery retries through an outage and dead-letters with an operator alert', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, transport, alerts } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))

    transport.outage.add(PLUGIN)
    const first = await service.pumpDeliveries()
    expect(first.delivered).toBe(0)
    expect(first.retried).toBe(1)
    transport.outage.delete(PLUGIN)
    const second = await service.pumpDeliveries()
    expect(second.delivered).toBe(1)

    const order2 = await checkout(service, { checkoutKey: 'checkout-dl' })
    await service.applyFact(settledFact(order2.id, { factId: 'fact-dl-1' }))
    transport.outage.add(PLUGIN)
    await service.pumpDeliveries()
    await service.pumpDeliveries()
    const third = await service.pumpDeliveries()
    expect(third.deadLettered).toBe(1)
    expect(alerts.entries.map((entry) => entry.kind)).toContain('delivery-dead-letter')
  })

  it('consumer protocol: dedupe, stale ignored, gap detected, cursor replay recovers the missed event', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))
    await service.applyFact(
      settledFact(order.id, { factId: 'fact-refund-2', kind: 'refunded', revision: 2 }),
    )
    const feed = await service.replayFeed({ siteId: SITE, afterSequence: 0 })
    expect(feed.events.length).toBe(2)
    const [first, second] = feed.events

    const inbox = new CommerceEventInbox()
    // The second event arrives first (the first was missed in transit).
    const gapResult = inbox.receive(second)
    expect(gapResult).toMatchObject({ ack: true, gap: true })
    // Cursor replay from the consumer's position surfaces the missed
    // event — but at revision 1 it is now stale next to the applied
    // revision 2, so the protocol answer is not to apply it: the
    // consumer re-reads canonical state on the gap instead.
    const missed = await service.replayFeed({
      siteId: SITE,
      afterSequence: 0,
      beforeSequence: second.sequence,
    })
    expect(missed.events.map((event) => event.event)).toEqual([first.event])
    expect(inbox.receive(missed.events[0])).toMatchObject({ ack: true, stale: true })
    const canonical = await service.readEntitlement({
      siteId: SITE,
      accountId: ACCOUNT,
      entitlement: 'workshops.access',
    })
    expect(canonical).toMatchObject({ found: true, state: 'revoked', revision: 2 })
    expect(inbox.lastRevision(SITE, order.id)).toBe(canonical.revision)
    // Redelivery of either is a duplicate.
    expect(inbox.receive(first)).toMatchObject({ ack: true, duplicate: true })
    expect(inbox.receive(second)).toMatchObject({ ack: true, duplicate: true })
    // Full comparison by stable ID: the consumer has sighted exactly
    // the feed's event set — nothing missed, nothing invented.
    const feedIds = (await stores.outbox.loadAll()).map((event) => event.id).sort()
    expect([...inbox.seenEventIds].sort()).toEqual(feedIds)

    const report = await service.reconcile({ siteId: SITE })
    expect(report.ok).toBe(true)
    expect(report.discrepancies).toEqual([])
  })

  it('reconciliation reports a missing fulfillment and a missing outbox event by stable ID', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))
    await stores.entitlements.removeByFulfillmentKey(order.fulfillmentKey)
    const report = await service.reconcile({ siteId: SITE })
    expect(report.ok).toBe(false)
    expect(report.discrepancies.map((entry) => entry.kind)).toContain('missing-fulfillment')

    const second = harness(lifecycle)
    const order2 = await checkout(second.service, { checkoutKey: 'checkout-tamper' })
    await second.service.applyFact(settledFact(order2.id, { factId: 'fact-tamper-1' }))
    const [event] = await second.stores.outbox.loadAll()
    await second.stores.outbox.removeById(event.id)
    const report2 = await second.service.reconcile({ siteId: SITE })
    expect(report2.ok).toBe(false)
    expect(report2.discrepancies.map((entry) => entry.kind)).toContain('missing-event')
  })
})

describe('A09 scoped reads and account actions', () => {
  it('hides existence across sites on every scoped read', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))

    expect(
      await service.readEntitlement({
        siteId: OTHER_SITE,
        accountId: ACCOUNT,
        entitlement: 'workshops.access',
      }),
    ).toMatchObject({ found: false })
    expect(await service.readMembership({ siteId: OTHER_SITE, accountId: ACCOUNT })).toMatchObject({
      found: false,
    })
    expect(
      await service.readSupportHandoff({ siteId: OTHER_SITE, orderId: order.id }),
    ).toMatchObject({
      found: false,
    })
    const handoff = await service.readSupportHandoff({ siteId: SITE, orderId: order.id })
    expect(handoff).toMatchObject({ found: true })
    expect(handoff.order?.state).toBe('fulfilled')
    expect(handoff.entitlement?.state).toBe('active')
  })

  it('published-offer read returns only published offers; membership reflects active entitlements', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    expect(await service.readPublishedOffer({ offerId: draftOffer.id })).toMatchObject({
      found: false,
    })
    const published = await service.readPublishedOffer({ offerId: workshopOffer.id })
    expect(published).toMatchObject({ found: true, ready: true })
    expect(published.offer?.amountMinor).toBe('2500')

    expect(await service.readMembership({ siteId: SITE, accountId: ACCOUNT })).toMatchObject({
      found: false,
    })
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))
    const membership = await service.readMembership({ siteId: SITE, accountId: ACCOUNT })
    expect(membership).toMatchObject({ found: true, member: true })
    expect(membership.entitlements).toContain('workshops.access')
  })

  it('account actions are actor-bound: another account is refused, the owner can cancel', async () => {
    const lifecycle = lifecycleWithWorkshops()
    const { service, stores } = harness(lifecycle)
    await enableWorkshops(lifecycle)
    const order = await checkout(service)
    await service.applyFact(settledFact(order.id))

    await expect(
      service.listAccountOrders({ actorId: 'user-7', siteId: SITE, accountId: ACCOUNT }),
    ).rejects.toMatchObject({ code: 'protocol.forbidden', status: 403 })
    const mine = await service.listAccountOrders({
      actorId: ACCOUNT,
      siteId: SITE,
      accountId: ACCOUNT,
    })
    expect(mine.map((entry) => entry.id)).toEqual([order.id])

    const [entitlement] = await stores.entitlements.loadAll()
    await expect(
      service.cancelAccountEntitlement({
        actorId: 'user-7',
        siteId: SITE,
        accountId: ACCOUNT,
        entitlementId: entitlement.id,
      }),
    ).rejects.toMatchObject({ code: 'protocol.forbidden' })
    const cancelled = await service.cancelAccountEntitlement({
      actorId: ACCOUNT,
      siteId: SITE,
      accountId: ACCOUNT,
      entitlementId: entitlement.id,
    })
    expect(cancelled.state).toBe('revoked')
    expect(cancelled.revokeReason).toBe('account-cancelled')
    expect((await stores.orders.loadById(order.id))?.state).toBe('cancelled')
    const events = await stores.outbox.loadAll()
    expect(events[events.length - 1].body).toMatchObject({ state: 'revoked' })
  })

  it('fails closed when the stores are unavailable (floor)', async () => {
    const { service, stores } = harness()
    stores.orders.unavailable = 'extension-commerce-orders collection is not registered'
    await expect(checkout(service)).rejects.toMatchObject({
      code: 'commerce.store_unavailable',
      status: 503,
    })
  })
})
