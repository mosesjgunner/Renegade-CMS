/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09: commerce and durable events over the real admin
// route.
//
// Harness: the same mock-Payload pattern as the A06/A07/A08 suites —
// the REAL route handler and the REAL commerce service composed by
// createPayloadCommerceService over the REAL Payload-backed stores.
//
// One honest boundary shapes these assertions: the workshops plugin
// is not part of the route's discovery set (in production it arrives
// as an A04 staged package), so at route level its offers report
// not-ready and checkout fails closed with 503 — the full live flow
// is proven by the unit suite (in-test lifecycle) and the real-PG
// suite (Payload stores). What this suite proves is the route
// contract: staff reads, operator-only mutations, site checks, the
// CommerceError → blockedAction mapping, redirect-never-fulfills,
// and unmatched-fact handling.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { ExtensionCommerceService } from '../../src/modules/extensions/commerce'
import {
  PayloadCommerceDeliveryStore,
  PayloadCommerceEntitlementStore,
  PayloadCommerceFactStore,
  PayloadCommerceOrderStore,
  PayloadCommerceOutboxStore,
} from '../../src/modules/extensions/commerce-store'
import {
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
  InMemoryCommerceTransport,
} from '../../src/modules/extensions/commerce'

const pools = new Map<string, any[]>()

const matchesWhere = (doc: any, where: any): boolean => {
  if (!where) return true
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    if (condition && typeof condition === 'object' && 'equals' in condition)
      return String(doc[field]) === String(condition.equals)
    if (condition && typeof condition === 'object' && 'in' in condition)
      return (condition.in as unknown[]).map(String).includes(String(doc[field]))
    return true
  })
}

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner' } })),
  find: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  }),
  findByID: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  }),
  create: vi.fn(async (args: any) => {
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  }),
  update: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    const index = pool.findIndex((doc) => String(doc.id) === String(args.id))
    if (index >= 0) {
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    }
    return { id: args.id, ...args.data }
  }),
  delete: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    pools.set(
      args.collection,
      pool.filter((doc) => String(doc.id) !== String(args.id)),
    )
    return { docs: [] }
  }),
  count: vi.fn(async () => ({ totalDocs: 1 })),
  jobs: {
    queue: vi.fn(async () => ({ id: 'job-1' })),
  },
}

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({
  getPayload: vi.fn(async () => mockPayload),
}))

vi.mock('@/modules/payload-domains', async () => {
  const { OPTIONAL_MODULES } = await import('../../src/modules/module-registry')
  return {
    registeredPayloadDomains: () => ({
      collections: OPTIONAL_MODULES.flatMap((entry) =>
        entry.collections.map((slug) => ({ slug, fields: [] })),
      ),
      globals: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.globals ?? []).map((slug) => ({ slug, fields: [] })),
      ),
      tasks: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.tasks ?? []).map((slug) => ({ slug, fields: [] })),
      ),
    }),
  }
})

vi.mock('@/modules/presentation/packages', () => ({
  discoverThemes: async () => [],
}))

vi.mock('@/modules/presentation/contracts', () => ({
  RENEGADE_PRESENTATION_VERSION: '1.1.0',
}))

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const asOperator = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } } as any)
const asSiteAdmin = () =>
  mockPayload.auth.mockResolvedValue({
    user: { id: 'admin-2', role: 'administrator', authorizedSiteIds: ['site-1'] },
  } as any)
const asSubscriber = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'user-1', role: 'subscriber' } } as any)

describe('A09 commerce — route contract', () => {
  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('lists the native offers with fail-closed readiness (plugin not live at route level)', async () => {
    const res = await post({ action: 'commerce.offers' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.canOperate).toBe(true)
    const ids = body.offers.map((entry: any) => entry.offer.id)
    expect(ids).toEqual(
      expect.arrayContaining(['example.workshops.intro-class', 'example.workshops.membership']),
    )
    for (const entry of body.offers) {
      expect(entry.readiness.ready).toBe(false)
      expect(entry.readiness.reason).toBeTruthy()
    }
  })

  it('checkout fails closed with 503 commerce.checkout_unavailable while the plugin is not live', async () => {
    const res = await post({
      action: 'commerce.checkout',
      siteId: 'site-1',
      accountId: 'user-9',
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'route-checkout-1',
    })
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.reason).toBe('commerce.checkout_unavailable')
    // Nothing was written: no order, no entitlement, no event.
    expect(pools.get('extension-commerce-orders') ?? []).toHaveLength(0)
    expect(pools.get('extension-commerce-entitlements') ?? []).toHaveLength(0)
    expect(pools.get('extension-commerce-outbox') ?? []).toHaveLength(0)
  })

  it('a checkout return is a status read only — unknown order 404s and nothing is fulfilled', async () => {
    const res = await post({ action: 'commerce.checkoutReturn', orderId: 'order-nope' })
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(body.reason).toBe('commerce.order_not_found')
    expect(pools.get('extension-commerce-entitlements') ?? []).toHaveLength(0)
  })

  it('an unmatched settlement fact is recorded and alerted, never applied', async () => {
    const res = await post({
      action: 'commerce.applyFact',
      fact: {
        factId: 'fact-route-1',
        kind: 'settled',
        siteId: 'site-1',
        orderId: 'order-ghost',
        revision: 1,
        occurredAt: '2026-12-26T15:00:00.000Z',
      },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.fact.outcome).toBe('unmatched')
    const facts = pools.get('extension-commerce-facts') ?? []
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({ factId: 'fact-route-1', outcome: 'unmatched' })
    const alerts = (pools.get('activity-events') ?? []).filter(
      (entry: any) => entry.type === 'extension.commerce.alert',
    )
    expect(alerts).toHaveLength(1)
    expect(alerts[0].payload.kind).toBe('unmatched-fact')
    expect(pools.get('extension-commerce-entitlements') ?? []).toHaveLength(0)
  })

  it('staff reads work for a site admin; mutations are operator-only', async () => {
    asSiteAdmin()
    const offers = await post({ action: 'commerce.offers' })
    expect(offers.status).toBe(200)
    const reconcile = await post({ action: 'commerce.reconcile', siteId: 'site-1' })
    expect(reconcile.status).toBe(200)
    expect((await reconcile.json()).report).toMatchObject({ ok: true })

    const checkout = await post({
      action: 'commerce.checkout',
      siteId: 'site-1',
      accountId: 'user-9',
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'route-checkout-2',
    })
    expect(checkout.status).toBe(403)
    const pump = await post({ action: 'commerce.pump' })
    expect(pump.status).toBe(403)
  })

  it('site checks refuse reads scoped to an unauthorized site', async () => {
    asSiteAdmin()
    const res = await post({ action: 'commerce.reconcile', siteId: 'site-2' })
    expect(res.status).toBe(403)
  })

  it('subscribers are refused at the staff gate', async () => {
    asSubscriber()
    expect((await post({ action: 'commerce.offers' })).status).toBe(403)
  })

  it('replay and cursor reads return the empty feed shape for a fresh site', async () => {
    const replay = await post({ action: 'commerce.replay', siteId: 'site-1' })
    expect(replay.status).toBe(200)
    expect((await replay.json()).feed).toMatchObject({ events: [], nextCursor: 0 })
    const cursor = await post({
      action: 'commerce.cursor',
      siteId: 'site-1',
      plugin: 'example.workshops',
    })
    expect(cursor.status).toBe(200)
    expect((await cursor.json()).cursor).toBe(0)
  })

  it('unknown commerce actions are refused', async () => {
    const res = await post({ action: 'commerce.bogus' })
    expect(res.status).toBe(400)
  })
})

describe('A09 commerce stores — unregistered collections fail closed', () => {
  it('reports commerce.store_unavailable (503) instead of empty truth at floor', async () => {
    const throwingPayload = {
      find: async () => {
        throw new Error("The collection with slug extension-commerce-orders can't be found.")
      },
      create: async () => {
        throw new Error("The collection with slug extension-commerce-orders can't be found.")
      },
      update: async () => {
        throw new Error("The collection with slug extension-commerce-orders can't be found.")
      },
      delete: async () => {
        throw new Error("The collection with slug extension-commerce-orders can't be found.")
      },
    }
    const service = new ExtensionCommerceService({
      lifecycle: { records: () => [], capabilities: () => [] },
      offers: () => new Map(),
      facts: new PayloadCommerceFactStore(throwingPayload),
      orders: new PayloadCommerceOrderStore(throwingPayload),
      entitlements: new PayloadCommerceEntitlementStore(throwingPayload),
      outbox: new PayloadCommerceOutboxStore(throwingPayload),
      deliveries: new PayloadCommerceDeliveryStore(throwingPayload),
      transport: new InMemoryCommerceTransport(),
      alerts: new InMemoryCommerceAlertSink(),
      audit: new InMemoryCommerceAuditSink(),
    })
    await expect(service.listOffers()).resolves.toEqual([])
    await expect(service.reconcile({ siteId: 'site-1' })).rejects.toMatchObject({
      code: 'commerce.store_unavailable',
      status: 503,
    })
  })
})
