// EXTENSION-PRO A09-fix: the native-only leg of the delivery
// transport must not regress (B06-rerun-3 F-10 repair). The A09
// reference path — the workshops plugin running in-tree, its
// manifest discovered into the lifecycle by the composition that
// wants it live, its consumer the registered native inbox — is
// composed here with the REAL production transport
// (CompositeCommerceTransport). The deployment staging area is
// EMPTY: the package runtime exists but knows no package for the
// key, so the native inbox is the consumer of record and receives
// the delivery exactly as before the fix. (The staged-package
// cases — refusal terminal, hooked worker delivers — live in the
// two companion suites, which stage packages for this same key.)
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  ExtensionCommerceService,
  InMemoryCommerceAlertSink,
  InMemoryCommerceAuditSink,
  InMemoryCommerceDeliveryStore,
  InMemoryCommerceEntitlementStore,
  InMemoryCommerceFactStore,
  InMemoryCommerceOrderStore,
  InMemoryCommerceOutboxStore,
  commerceOffers,
} from '../../src/modules/extensions/commerce'
import { CompositeCommerceTransport } from '../../src/modules/extensions/commerce-service'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import {
  ensureNativeCommerce,
  workshopsInbox,
  workshopsManifest,
} from '../../src/modules/extensions/native-commerce'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'

const PLUGIN = 'example.workshops'
const SITE = 'site-green'
const ACCOUNT = 'user-9'
const NOW = '2026-12-27T01:00:00.000Z'

describe('EXTENSION-PRO A09-fix — native-only consumer still receives its deliveries', () => {
  let root = ''
  let service: ExtensionCommerceService
  let eventId = ''

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a09fix-f10-native-'))
    const stagingDir = join(root, 'staging')
    await mkdir(stagingDir, { recursive: true })
    // An empty staging area: the shared runtime exists (the
    // transport consults it first) but owns no key.
    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = join(root, 'runtime')
    process.env.RENEGADE_EXTENSION_PUBLISHERS = 'test-publisher'
    const runtime = sharedPackageRuntime()
    expect(runtime).not.toBeNull()
    expect(runtime!.knownPlugins()).toEqual([])

    ensureNativeCommerce()

    // The A09 reference composition: the native manifest discovered
    // into the lifecycle by the composition that wants it live.
    const lifecycle = new ExtensionLifecycleService(
      {
        coreVersion: '0.1.0',
        schemaVersion: '1.0.0',
        grantedPermissions: [],
        grantCatalogue: [],
      },
      new InMemoryExtensionRecordStore(),
    )
    lifecycle.discover({
      manifest: workshopsManifest,
      source: 'local-deployment',
      trusted: true,
      hooks: { health: async () => ({ status: 'healthy' as const }) },
    })
    lifecycle.install(PLUGIN)
    const enabled = await lifecycle.enable(PLUGIN)
    expect(enabled.state).toBe('enabled')

    service = new ExtensionCommerceService({
      lifecycle,
      offers: () => commerceOffers(),
      facts: new InMemoryCommerceFactStore(),
      orders: new InMemoryCommerceOrderStore(),
      entitlements: new InMemoryCommerceEntitlementStore(),
      outbox: new InMemoryCommerceOutboxStore(),
      deliveries: new InMemoryCommerceDeliveryStore(),
      transport: new CompositeCommerceTransport(),
      alerts: new InMemoryCommerceAlertSink(),
      audit: new InMemoryCommerceAuditSink(),
      now: () => new Date(NOW),
      createId: (prefix: string) => `${prefix}-f10-native`,
    })
  }, 120_000)

  afterAll(async () => {
    await sharedPackageRuntime()
      ?.shutdown()
      .catch(() => undefined)
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('settles and pumps: the native inbox receives the delivery, exactly once', async () => {
    const order = await service.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'f10-checkout-native-1',
    })
    const applied = await service.applyFact({
      factId: 'f10-fact-native-1',
      kind: 'settled',
      siteId: SITE,
      orderId: order.id,
      revision: 1,
      amountMinor: '2500',
      currency: 'USD',
      occurredAt: NOW,
    })
    expect(applied.outcome).toBe('applied')

    const first = await service.pumpDeliveries()
    expect(first).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })

    expect(workshopsInbox.applied).toHaveLength(1)
    eventId = workshopsInbox.applied[0].event
    expect(workshopsInbox.seenEventIds).toEqual([eventId])
    expect(await service.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBeGreaterThan(0)

    const second = await service.pumpDeliveries()
    expect(second).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    expect(workshopsInbox.applied).toHaveLength(1)
  }, 60_000)
})
