import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  validateProtocolMessageV1,
  type EventMessageV1,
} from '../../src/modules/extensions/contract-v1'
import { EVENT_SCHEMA_V1 } from '../../src/modules/extensions/contract-v1-schemas'
import {
  CommerceEventInbox,
  ExtensionCommerceService,
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
  InMemoryCommerceDeliveryStore,
  InMemoryCommerceEntitlementStore,
  InMemoryCommerceFactStore,
  InMemoryCommerceOrderStore,
  InMemoryCommerceOutboxStore,
  InMemoryCommerceTransport,
  commerceOffers,
  registerCommerceOffer,
  type CommerceOffer,
} from '../../src/modules/extensions/commerce'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'

/**
 * A01-fix-2 — contract repair against Agent B's B03 gap-02.
 *
 * The `b03-gap-02-event-sequence.json` fixture is a byte-identical copy
 * of the minimal failing payload B exported in
 * handoff/B/B03/fixtures-for-A (the exchange rule: A fixes the generic
 * path, B reruns the affected rows against the fresh digest in
 * handoff/A/A01-fix-2). The gap: the frozen event envelope closed
 * `additionalProperties` with no `sequence` field, yet contract §6
 * requires cursor replay and A09's outbox assigns a global monotonic
 * sequence — the envelope B validates was not the envelope A sends.
 * The amendment is additive: `sequence` becomes a declared optional
 * field on the event envelope (schema, type, validator), and A09's
 * delivery pump puts the outbox sequence on the envelope it delivers,
 * exactly as the replay feed already did.
 */
const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'extension-contract-v1',
)
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtureDir, name), 'utf8'))

const b03Event = fixture('b03-gap-02-event-sequence.json') as Record<string, unknown>
const withSequence = (sequence: unknown): Record<string, unknown> => ({ ...b03Event, sequence })

describe('A01-fix-2 gap-02 — the event envelope carries its outbox sequence', () => {
  it("B03's exact payload now validates clean at the validator layer", () => {
    const res = validateProtocolMessageV1(fixture('b03-gap-02-event-sequence.json'))
    expect(res.issues).toEqual([])
    expect(res.ok).toBe(true)
  })

  it('the released schema declares sequence as optional, positive-integer, envelope still closed', () => {
    expect(EVENT_SCHEMA_V1.additionalProperties).toBe(false)
    expect(EVENT_SCHEMA_V1.required).not.toContain('sequence')
    expect(EVENT_SCHEMA_V1.properties.sequence).toEqual({ type: 'integer', minimum: 1 })
  })

  it('a bare envelope without sequence still validates (additive, backward compatible)', () => {
    const res = validateProtocolMessageV1(fixture('protocol-event.json'))
    expect(res.issues).toEqual([])
    expect(res.ok).toBe(true)
  })

  it.each([0, -3, 2.5, '7', null, true])('sequence %j is malformed at $.sequence', (sequence) => {
    const res = validateProtocolMessageV1(withSequence(sequence))
    expect(res.ok).toBe(false)
    expect(res.issues).toContainEqual(
      expect.objectContaining({ code: 'descriptor.malformed', path: '$.sequence' }),
    )
  })

  it('unknown-field rejection stays intact on an event carrying sequence (B01 mismatch-01)', () => {
    const res = validateProtocolMessageV1({ ...b03Event, futureField: 'x' })
    expect(res.ok).toBe(false)
    expect(res.issues).toContainEqual(
      expect.objectContaining({ code: 'descriptor.malformed', path: '$.futureField' }),
    )
  })
})

/* -- A09 pump: the delivered envelope is the validated envelope -------- */

const PLUGIN = 'example.workshops'
const SITE = 'site-a'
const ACCOUNT = 'user-9'
const NOW = '2026-12-26T15:00:00.000Z'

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

const offer: CommerceOffer = {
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
registerCommerceOffer(offer)

const harness = () => {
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
  const transport = new InMemoryCommerceTransport()
  let idCounter = 0
  const service = new ExtensionCommerceService({
    lifecycle,
    offers: () => commerceOffers(),
    ...stores,
    transport,
    alerts: new InMemoryCommerceAlertSink(),
    audit: new InMemoryCommerceAuditSink(),
    now: () => new Date(NOW),
    createId: (prefix: string) => `${prefix}-${++idCounter}`,
  })
  return { service, stores, transport, lifecycle }
}

describe('A01-fix-2 — A09 delivery pump sends the sequence on the envelope', () => {
  it('delivered message carries the outbox sequence, validates clean, and matches the replay feed', async () => {
    const { service, stores, transport, lifecycle } = harness()
    lifecycle.install(PLUGIN)
    await lifecycle.enable(PLUGIN)

    const order = await service.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: offer.id,
      checkoutKey: 'checkout-1',
    })
    await service.applyFact({
      factId: 'fact-settle-1',
      kind: 'settled',
      siteId: SITE,
      orderId: order.id,
      revision: 1,
      amountMinor: '2500',
      currency: 'USD',
      occurredAt: NOW,
    })

    const outboxRows = await stores.outbox.loadAll()
    expect(outboxRows).toHaveLength(1)
    expect(outboxRows[0].sequence).toBe(1)

    const summary = await service.pumpDeliveries()
    expect(summary.delivered).toBe(1)
    expect(transport.calls).toHaveLength(1)

    const delivered: EventMessageV1 = transport.calls[0].event
    // The envelope A sends is the envelope B validates: sequence rides
    // on the envelope itself, at the outbox position.
    expect(delivered.sequence).toBe(outboxRows[0].sequence)
    expect(validateProtocolMessageV1(delivered).issues).toEqual([])

    // The replay feed returns the identical envelope for the same event.
    const feed = await service.replayFeed({ siteId: SITE, plugin: PLUGIN })
    expect(feed.events).toHaveLength(1)
    expect(feed.events[0]).toEqual(delivered)
    expect(feed.nextCursor).toBe(1)
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(1)

    // The consumer model can maintain its cursor from the delivery alone.
    const inbox = new CommerceEventInbox()
    expect(inbox.receive(delivered).ack).toBe(true)
    expect(inbox.applied[0].sequence).toBe(1)
  })
})
