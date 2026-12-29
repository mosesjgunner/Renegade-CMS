/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09: commerce and durable events against REAL
// PostgreSQL and the REAL Payload config — checkout, settlement,
// the transactional outbox, and the workbook's restart case: commit
// first, restart, then deliver, with exactly one effective
// fulfillment and exactly one delivered event.
//
// The service under test is composed directly over the REAL
// Payload-backed commerce stores (the route composition adds the
// package runtime and alert/audit sinks; the lifecycle here is the
// real A02 service over the real Payload record store with the
// native workshops manifest discovered — in production that plugin
// arrives via A04 staging, which is what registers it everywhere).
//
// Requires a disposable, migrations-built database; the suite is
// skipped unless A09_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A09_PG_URL=postgresql://postgres@127.0.0.1:54333/a09_release_acceptance
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  CommerceEventInbox,
  ExtensionCommerceService,
  commerceOffers,
  type CommerceEventTransport,
} from '../../src/modules/extensions/commerce'
import {
  PayloadCommerceDeliveryStore,
  PayloadCommerceEntitlementStore,
  PayloadCommerceFactStore,
  PayloadCommerceOrderStore,
  PayloadCommerceOutboxStore,
} from '../../src/modules/extensions/commerce-store'
import { ExtensionLifecycleService } from '../../src/modules/extensions/lifecycle'
import {
  ensureNativeCommerce,
  workshopsManifest,
} from '../../src/modules/extensions/native-commerce'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import {
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
} from '../../src/modules/extensions/commerce'

const pgUrl = process.env.A09_PG_URL
const nonce = randomUUID().slice(0, 8)

describe.skipIf(!pgUrl)('A09 PostgreSQL commerce chain', () => {
  let payload: Payload
  let siteId = ''
  const accountId = `acct-${nonce}`
  const inbox = new CommerceEventInbox()
  const alerts = new InMemoryCommerceAlertSink()

  const inboxTransport: CommerceEventTransport = {
    async deliver(_plugin, event) {
      const result = inbox.receive(event)
      return { delivered: result.ack, duplicate: result.duplicate === true }
    },
  }

  const buildService = async () => {
    const lifecycle = new ExtensionLifecycleService(
      { coreVersion: '0.1.0', schemaVersion: '1.0.0', grantedPermissions: [] },
      new PayloadExtensionRecordStore(payload),
    )
    lifecycle.discover({
      manifest: workshopsManifest,
      source: 'local-deployment',
      trusted: true,
      hooks: { health: async () => ({ status: 'healthy' as const }) },
    })
    await lifecycle.hydrate()
    return {
      lifecycle,
      service: new ExtensionCommerceService({
        lifecycle,
        offers: () => commerceOffers(),
        facts: new PayloadCommerceFactStore(payload),
        orders: new PayloadCommerceOrderStore(payload),
        entitlements: new PayloadCommerceEntitlementStore(payload),
        outbox: new PayloadCommerceOutboxStore(payload),
        deliveries: new PayloadCommerceDeliveryStore(payload),
        transport: inboxTransport,
        alerts,
        audit: new InMemoryCommerceAuditSink(),
      }),
    }
  }

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A09_PG_URL must name a dedicated *_release_acceptance database.')
    ensureNativeCommerce()
    payload = await getPayload({ config })

    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `A09 Site ${nonce}`,
        slug: `a09-${nonce}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: [],
      } as never,
      overrideAccess: true,
    })
    siteId = String(site.id)

    const { lifecycle } = await buildService()
    lifecycle.install('example.workshops')
    await lifecycle.enable('example.workshops')
    await lifecycle.flushPersistence()
  }, 240_000)

  it('commits checkout + settlement, restarts, and delivers exactly once', async () => {
    const first = await buildService()
    const order = await first.service.beginCheckout({
      siteId,
      accountId,
      offerId: 'example.workshops.intro-class',
      checkoutKey: `pg-checkout-${nonce}`,
    })
    expect(order.state).toBe('pending')

    // A paid redirect never fulfills — even against the real stores.
    const returned = await first.service.noteCheckoutReturn({ orderId: order.id })
    expect(returned.order.state).toBe('pending')
    expect(
      await new PayloadCommerceEntitlementStore(payload).loadByFulfillmentKey(order.fulfillmentKey),
    ).toBeNull()

    const applied = await first.service.applyFact({
      factId: `pg-fact-settle-${nonce}`,
      kind: 'settled',
      siteId,
      orderId: order.id,
      revision: 1,
      amountMinor: '2500',
      currency: 'USD',
      occurredAt: new Date().toISOString(),
    })
    expect(applied.outcome).toBe('applied')

    // The entitlement and its outbox event are committed; delivery
    // has NOT happened. This is the restart point.
    const entitlements = await new PayloadCommerceEntitlementStore(payload).loadAll()
    const mine = entitlements.filter((entry) => entry.id === order.fulfillmentKey)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ state: 'active', revision: 1 })
    const outbox = await new PayloadCommerceOutboxStore(payload).loadAll()
    expect(outbox.filter((event) => event.aggregate === order.id)).toHaveLength(1)
    expect(inbox.applied).toHaveLength(0)

    // RESTART: a brand-new service instance over the same database.
    const restarted = await buildService()
    const summary = await restarted.service.pumpDeliveries()
    expect(summary.delivered).toBe(1)
    expect(inbox.applied).toHaveLength(1)
    expect(inbox.applied[0]).toMatchObject({
      kind: 'entitlement.changed',
      aggregate: order.id,
      revision: 1,
    })

    // A second pump is a no-op: the delivery row is the durable
    // cursor, and the consumer's dedupe would catch a redelivery
    // anyway. One effective fulfillment, one applied event.
    const again = await restarted.service.pumpDeliveries()
    expect(again.delivered).toBe(0)
    expect(inbox.applied).toHaveLength(1)
    const after = await new PayloadCommerceEntitlementStore(payload).loadAll()
    expect(after.filter((entry) => entry.id === order.fulfillmentKey)).toHaveLength(1)

    const cursor = await restarted.service.deliveryCursor({
      plugin: 'example.workshops',
      siteId,
    })
    expect(cursor).toBeGreaterThan(0)
    const report = await restarted.service.reconcile({ siteId })
    expect(report.ok).toBe(true)
    expect(report.counts).toMatchObject({ orders: 1, entitlements: 1, events: 1, facts: 1 })

    // Refund through the restarted instance revokes exactly once,
    // and its event delivers on the next pump.
    const refund = await restarted.service.applyFact({
      factId: `pg-fact-refund-${nonce}`,
      kind: 'refunded',
      siteId,
      orderId: order.id,
      revision: 2,
      occurredAt: new Date().toISOString(),
    })
    expect(refund.outcome).toBe('applied')
    const revoked = await new PayloadCommerceEntitlementStore(payload).loadByFulfillmentKey(
      order.fulfillmentKey,
    )
    expect(revoked).toMatchObject({ state: 'revoked', revision: 2, revokeReason: 'refunded' })
    const pump2 = await restarted.service.pumpDeliveries()
    expect(pump2.delivered).toBe(1)
    expect(inbox.applied).toHaveLength(2)
    const finalReport = await restarted.service.reconcile({ siteId })
    expect(finalReport.ok).toBe(true)
  }, 120_000)
})
