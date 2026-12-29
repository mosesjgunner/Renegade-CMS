/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix-2: operator re-drive of dead-lettered
// deliveries.
//
// B06-rerun-4 located the delivery doctrine's boundary on rc5: a
// delivery parked in the retry state recovers exactly once when
// the consumer gains its hook, but a DEAD-LETTERED delivery had no
// operator path back — the pump never revisits dead-lettered rows
// and the commerce surface had no re-drive action. The canonical
// event survives in the replay feed, so the loss was delivery
// state, not data; what was missing was the sanctioned way to
// complete the delivery after fixing the cause.
//
// The re-drive closes the dead-lettered chapter into the row's
// history (attempts + diagnosis preserved on the record) and
// returns the row to pending with a fresh retry budget. These
// tests pin: the recovery (fix the cause → re-drive → pump
// delivers exactly once), the refusals (pending / delivered /
// unknown rows cannot be re-driven), and the still-refusing case
// (the doctrine runs again — retry → dead-letter — with the
// second alert naming chapter 2, and a second re-drive closing
// chapter 2 into the history beside chapter 1).
import { describe, expect, it } from 'vitest'

import type { EventMessageV1 } from '../../src/modules/extensions/contract-v1'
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
const NOW = '2026-12-27T02:00:00.000Z'
const HOOK_ERROR =
  'worker for example.workshops has no onEvent hook: event was not consumed (no event consumer in the package)'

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

/** A consumer that refuses with the hook-less diagnosis until flipped. */
class RefusingTransport implements CommerceEventTransport {
  refusing = true
  readonly calls: { plugin: string; event: EventMessageV1 }[] = []
  async deliver(plugin: string, event: EventMessageV1) {
    this.calls.push({ plugin, event: structuredClone(event) })
    if (this.refusing) return { delivered: false, duplicate: false, error: HOOK_ERROR }
    return { delivered: true, duplicate: false }
  }
}

const harness = () => {
  registerCommerceOffer(workshopOffer)
  const lifecycle = new ExtensionLifecycleService(
    { coreVersion: '0.1.0', schemaVersion: '1.0.0', grantedPermissions: [] },
    new InMemoryExtensionRecordStore(),
  )
  lifecycle.discover({
    manifest: workshopsManifest(),
    source: 'local-deployment',
    trusted: true,
    hooks: { health: async () => ({ status: 'healthy' as const }) },
  })
  const stores = {
    facts: new InMemoryCommerceFactStore(),
    orders: new InMemoryCommerceOrderStore(),
    entitlements: new InMemoryCommerceEntitlementStore(),
    outbox: new InMemoryCommerceOutboxStore(),
    deliveries: new InMemoryCommerceDeliveryStore(),
  }
  const transport = new RefusingTransport()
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

const settleOne = async (service: ExtensionCommerceService, suffix: string) => {
  const order = await service.beginCheckout({
    siteId: SITE,
    accountId: ACCOUNT,
    offerId: workshopOffer.id,
    checkoutKey: `checkout-${suffix}`,
  })
  const applied = await service.applyFact({
    factId: `fact-${suffix}`,
    kind: 'settled',
    siteId: SITE,
    orderId: order.id,
    revision: 1,
    amountMinor: '2500',
    currency: 'USD',
    occurredAt: NOW,
  })
  expect(applied.outcome).toBe('applied')
  const events = await service.replayFeed({ siteId: SITE, plugin: PLUGIN })
  const event = events.events.find((entry) => entry.aggregate === order.id)
  expect(event).toBeDefined()
  return { order, eventId: event!.event, sequence: event!.sequence }
}

const exhaust = async (service: ExtensionCommerceService) => {
  await service.pumpDeliveries()
  await service.pumpDeliveries()
  const third = await service.pumpDeliveries()
  expect(third.deadLettered).toBe(1)
}

const deadLetterAlerts = (alerts: InMemoryCommerceAlertSink) =>
  alerts.entries.filter((entry) => entry.kind === 'delivery-dead-letter')

describe('EXTENSION-PRO A09-fix-2 — operator re-drive of dead-lettered deliveries', () => {
  it('recovery: dead-letter → re-drive → the pump delivers exactly once, history on the record', async () => {
    const { service, stores, transport, alerts, audit, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)
    const { eventId, sequence } = await settleOne(service, 'recover')

    await exhaust(service)
    const dead = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(dead?.status).toBe('dead-letter')
    expect(dead?.attempts).toBe(3)
    expect(dead?.lastError).toBe(HOOK_ERROR)
    expect(dead?.chapters).toEqual([])
    expect(deadLetterAlerts(alerts)).toHaveLength(1)
    expect(deadLetterAlerts(alerts)[0].detail).not.toMatch(/chapter/)
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)

    // The operator fixed the cause (the consumer gained its hook)
    // and re-drives the named delivery.
    transport.refusing = false
    const redriven = await service.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' })
    expect(redriven.status).toBe('pending')
    expect(redriven.attempts).toBe(0)
    expect(redriven.lastError).toBeNull()
    expect(redriven.chapters).toHaveLength(1)
    expect(redriven.chapters[0]).toMatchObject({
      chapter: 1,
      attempts: 3,
      lastError: HOOK_ERROR,
      redrivenBy: 'admin-1',
    })

    const redriveAudit = audit.entries.find(
      (entry) => entry.action === 'commerce.delivery.redriven',
    )
    expect(redriveAudit?.outcome).toBe('allowed')
    expect(redriveAudit?.subject).toMatchObject({
      eventId,
      plugin: PLUGIN,
      siteId: SITE,
      closedChapter: 1,
      chapter: 2,
      by: 'admin-1',
    })

    const pumped = await service.pumpDeliveries()
    expect(pumped).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })
    const delivered = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(delivered?.status).toBe('delivered')
    expect(delivered?.chapters).toHaveLength(1)
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(sequence)

    // Exactly once: a further pump changes nothing, and the
    // transport saw the event four times in total (three refusals,
    // one delivery) — never twice delivered.
    const again = await service.pumpDeliveries()
    expect(again).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    expect(transport.calls.filter((call) => call.event.event === eventId)).toHaveLength(4)
  })

  it('refusals: pending, delivered and unknown deliveries cannot be re-driven', async () => {
    const { service, stores, transport, audit, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)
    const { eventId } = await settleOne(service, 'refuse')

    // Unknown delivery → 404, audited as denied.
    await expect(
      service.redriveDelivery({ eventId: 'evt-missing', plugin: PLUGIN, by: 'admin-1' }),
    ).rejects.toMatchObject({ code: 'commerce.delivery_not_found', status: 404 })

    // Pending (the pump's live work) → 409, row untouched.
    await service.pumpDeliveries()
    const pending = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(pending?.status).toBe('pending')
    expect(pending?.attempts).toBe(1)
    await expect(
      service.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' }),
    ).rejects.toMatchObject({ code: 'commerce.delivery_not_dead_letter', status: 409 })
    const stillPending = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(stillPending?.status).toBe('pending')
    expect(stillPending?.attempts).toBe(1)
    expect(stillPending?.chapters).toEqual([])

    // Delivered (the ack record) → 409.
    transport.refusing = false
    await service.pumpDeliveries()
    const delivered = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(delivered?.status).toBe('delivered')
    await expect(
      service.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' }),
    ).rejects.toMatchObject({ code: 'commerce.delivery_not_dead_letter', status: 409 })

    // Missing identifiers → invalid.
    await expect(service.redriveDelivery({ eventId: '', plugin: PLUGIN })).rejects.toMatchObject({
      code: 'commerce.invalid',
    })

    const denials = audit.entries.filter(
      (entry) => entry.action === 'commerce.delivery.redrive' && entry.outcome === 'denied',
    )
    expect(denials.length).toBeGreaterThanOrEqual(3)
    expect(audit.entries.some((entry) => entry.action === 'commerce.delivery.redriven')).toBe(false)
  })

  it('still refusing: the doctrine runs again — second dead-letter names chapter 2, second re-drive closes it', async () => {
    const { service, stores, alerts, audit, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)
    const { eventId } = await settleOne(service, 'chapters')

    await exhaust(service)
    const firstAlert = deadLetterAlerts(alerts)[0]
    expect(firstAlert.detail).toContain('could not be delivered after 3 attempts')
    expect(firstAlert.detail).not.toMatch(/chapter/)

    // Re-drive while the consumer STILL refuses: the row reopens…
    await service.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' })
    // …and the doctrine runs again in full: retry, retry, dead-letter.
    const one = await service.pumpDeliveries()
    expect(one).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    const two = await service.pumpDeliveries()
    expect(two).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    const three = await service.pumpDeliveries()
    expect(three).toEqual({ delivered: 0, retried: 0, deadLettered: 1 })

    const alertsNow = deadLetterAlerts(alerts)
    expect(alertsNow).toHaveLength(2)
    expect(alertsNow[1].detail).toContain('in chapter 2')
    expect(alertsNow[1].detail).not.toBe(alertsNow[0].detail)
    expect(alertsNow[1].detail).toMatch(/onEvent/)

    // The row shows chapter 2 live (attempts + diagnosis) with
    // chapter 1 closed in the history beside it.
    const deadAgain = await stores.deliveries.loadFor(eventId, PLUGIN)
    expect(deadAgain?.status).toBe('dead-letter')
    expect(deadAgain?.attempts).toBe(3)
    expect(deadAgain?.lastError).toBe(HOOK_ERROR)
    expect(deadAgain?.chapters).toHaveLength(1)
    expect(deadAgain?.chapters[0].chapter).toBe(1)

    // A second re-drive closes chapter 2 into the history: both
    // chapters now stand on the record, and the audit shows both
    // re-drives.
    const redriven = await service.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-2' })
    expect(redriven.status).toBe('pending')
    expect(redriven.chapters).toHaveLength(2)
    expect(redriven.chapters[1]).toMatchObject({
      chapter: 2,
      attempts: 3,
      lastError: HOOK_ERROR,
      redrivenBy: 'admin-2',
    })
    const redrives = audit.entries.filter((entry) => entry.action === 'commerce.delivery.redriven')
    expect(redrives.map((entry) => entry.subject.closedChapter)).toEqual([1, 2])
  })
})
