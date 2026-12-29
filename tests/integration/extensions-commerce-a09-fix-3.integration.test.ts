/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix-3: B08 finding F-12 — the commerce delivery
// path did not gate on lifecycle disabled state. B's repro, run by
// its failures driver against rc5 through the real route: install +
// enable Workshops 0.1.3 → settle an order → `extensions.disable` →
// `commerce.pump` returned {delivered: 1} and the entitlement landed
// in the host mirror and `workshops.event_inbox` while
// `extensions.list` showed `disabled` and invokes returned 503.
//
// This suite stages B's scenario on the REAL composition
// (createPayloadCommerceService over a mock Payload, recomposed per
// phase exactly as the route recomposes per request): a hooked
// workshops-shaped package whose worker records every applied
// event. While the package is disabled the pump must deliver 0,
// burn no attempts, and leave the delivery row pending with the
// parked reason on it; the invoke leg keeps refusing 503; a second
// staged package that was never enabled follows the pre-existing
// transport path unchanged; and re-enabling releases the parked
// delivery exactly once through the package's own worker.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import type { ExtensionCommerceService } from '../../src/modules/extensions/commerce'
import {
  PayloadCommerceDeliveryStore,
  PayloadCommerceOutboxStore,
} from '../../src/modules/extensions/commerce-store'
import { createPayloadCommerceService } from '../../src/modules/extensions/commerce-service'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import type { ExtensionLifecycleService } from '../../src/modules/extensions/lifecycle'
import { workshopsInbox } from '../../src/modules/extensions/native-commerce'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

const PUBLISHER = 'test-publisher'
const PLUGIN = 'example.workshops'
const NEVER_ENABLED = 'example.neverenabled'
const SITE = 'site-red'
const ACCOUNT = 'user-9'
const NOW = '2026-12-27T03:30:00.000Z'

/* ------------------------------------------------------------------ */
/* Mock Payload (the A09 route-suite pattern: in-memory pools)         */
/* ------------------------------------------------------------------ */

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

const mockPayload: any = {
  find: async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  },
  findByID: async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  },
  create: async (args: any) => {
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  },
  update: async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    const index = pool.findIndex((doc) => String(doc.id) === String(args.id))
    if (index >= 0) {
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    }
    return { id: args.id, ...args.data }
  },
  delete: async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    pools.set(
      args.collection,
      pool.filter((doc) => String(doc.id) !== String(args.id)),
    )
    return { docs: [] }
  },
}

/* ------------------------------------------------------------------ */
/* Fixture packages: hooked consumers (B's WS 0.1.3 shape)             */
/* ------------------------------------------------------------------ */

const manifestFor = (key: string, version: string): ExtensionManifest =>
  ({
    key,
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: ['commerce.orders', 'payments.checkout.one_time', 'payments.subscription.recurring'],
    requires: [],
    permissions: [],
    configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
    migrations: { owner: key, versions: [] },
    failureMode: 'degraded',
    dataOwner: key,
    exportOwner: key,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'one supervised worker',
      peak: 'burst',
      separateWorker: true,
      externalProvider: false,
      concurrency: 2,
      degradedMode: 'unavailable',
    },
  }) as ExtensionManifest

const descriptorFor = (manifest: ExtensionManifest): ExtensionDescriptorV1 => ({
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: manifest.key,
  versions: {
    release: manifest.version,
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: manifest.compatibleCore,
    schemaRange: manifest.compatibleSchema,
    dataRevision: manifest.configSchema.version,
  },
  family: manifest.family,
  publisher: { keyId: PUBLISHER, digest: `sha256:${'0'.repeat(64)}` },
  manifest,
  commands: [
    { id: 'meta.ping', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.events', kind: 'read', grants: [], idempotency: 'none' },
  ],
  contributions: [],
  propMigrations: [],
})

const toolHelper = `
const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name, version: 1, input: {}, output: {}, permission,
      dataSensitivity: 'member', rateLimit: '600/min', idempotency: 'supported',
      approval: 'never', timeoutMs: 30000, audit: 'required', rollback: 'none',
    },
    execute,
  })
`

/** The consumer wired in: onEvent records every applied event — the mirror. */
const hookedEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

const events = []
export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  hooks: {
    onEvent: async (event) => {
      events.push({ id: event.event, kind: event.kind })
    },
  },
  tools: [
    tool('meta.ping', 'meta.ping', async () => ({ pong: true })),
    tool('meta.events', 'meta.events', async () => ({ events })),
  ],
})
export const manifest = extension.manifest
`

const stagePair = async (
  stagingDir: string,
  descriptor: ExtensionDescriptorV1,
  entrySource: string,
) => {
  const manifest = descriptor.manifest
  const dir = join(stagingDir, manifest.key)
  await mkdir(dir, { recursive: true })
  const files = [
    {
      path: 'package.json',
      contents: `${JSON.stringify(
        {
          name: manifest.key.replace(/\./g, '-'),
          version: manifest.version,
          private: true,
          type: 'module',
        },
        null,
        2,
      )}\n`,
    },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'src/index.ts', contents: entrySource },
  ]
  const archive = createExtensionArchive(manifest, files)
  const repkg = serializeExtensionArchive(archive)
  const bound: ExtensionDescriptorV1 = {
    ...descriptor,
    publisher: { keyId: PUBLISHER, digest: archive.integrity.archive },
  }
  await writeFile(join(dir, `${manifest.key}-${manifest.version}.repkg`), repkg)
  await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(bound, null, 2)}\n`)
  return { descriptor: bound, archiveDigest: archive.integrity.archive }
}

/* ------------------------------------------------------------------ */
/* The scenario                                                        */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A09-fix-3 — F-12: a disabled package does not consume commerce deliveries', () => {
  let root = ''
  let lifecycle: ExtensionLifecycleService
  let gateway: ExtensionActionGateway
  let eventId = ''
  let eventSequence = 0

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a09fix3-f12-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    await mkdir(stagingDir, { recursive: true })
    const workshops = manifestFor(PLUGIN, '0.1.3')
    await stagePair(stagingDir, descriptorFor(workshops), hookedEntry(workshops))
    const neverEnabled = manifestFor(NEVER_ENABLED, '0.1.0')
    await stagePair(stagingDir, descriptorFor(neverEnabled), hookedEntry(neverEnabled))

    // The shared runtime is built from the deployment environment,
    // exactly as the route composition builds it.
    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = runtimeDir
    process.env.RENEGADE_EXTENSION_PUBLISHERS = PUBLISHER

    // The operator flow, through the same composition the route uses
    // for extensions.* actions. Workshops is installed + enabled; the
    // second package is only ever discovered — never installed,
    // never enabled.
    lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(mockPayload))
    const runtime = sharedPackageRuntime()
    expect(runtime).not.toBeNull()
    expect(runtime!.knownPlugins()).toContain(PLUGIN)
    expect(runtime!.knownPlugins()).toContain(NEVER_ENABLED)
    runtime!.registerInto(lifecycle)
    await lifecycle.hydrate()
    lifecycle.install(PLUGIN)
    lifecycle.reviewPermissions(PLUGIN, [], 'admin-1')
    const enabled = await lifecycle.enable(PLUGIN)
    expect(enabled.state).toBe('enabled')
    await lifecycle.flushPersistence()

    gateway = new ExtensionActionGateway({ service: lifecycle, runtime: runtime! })
  }, 120_000)

  afterAll(async () => {
    await sharedPackageRuntime()
      ?.shutdown()
      .catch(() => undefined)
    if (root) await rm(root, { recursive: true, force: true })
  })

  const workerEvents = async () => {
    const response = await gateway.invoke({
      plugin: PLUGIN,
      action: 'meta.events',
      site: SITE,
      actor: { id: ACCOUNT, grants: [] },
      body: {},
    })
    expect(response.status).toBe('accepted')
    return (response.result as { events: { id: string }[] }).events
  }

  it('settles an order for the enabled package (the entitlement event is in the outbox)', async () => {
    const commerce = await createPayloadCommerceService(mockPayload)
    const readiness = await commerce.offerReadiness('example.workshops.intro-class')
    expect(readiness.ready).toBe(true)

    const order = await commerce.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'f12-checkout-1',
    })
    const applied = await commerce.applyFact({
      factId: 'f12-fact-1',
      kind: 'settled',
      siteId: SITE,
      orderId: order.id,
      revision: 1,
      amountMinor: '2500',
      currency: 'USD',
      occurredAt: NOW,
    })
    expect(applied.outcome).toBe('applied')

    const outbox = await new PayloadCommerceOutboxStore(mockPayload).loadAll()
    const event = outbox.find((entry) => entry.plugin === PLUGIN)
    expect(event).toBeDefined()
    eventId = event!.id
    eventSequence = event!.sequence
  }, 60_000)

  it('disable: invokes refuse, and the pump parks the delivery — 0 delivered, 0 attempts, reason on the row', async () => {
    const disabled = await lifecycle.disable(PLUGIN)
    expect(disabled.state).toBe('disabled')
    await lifecycle.flushPersistence()

    // The invoke leg, unchanged: the gateway refuses the disabled
    // package (the route maps this to 503 protocol.unavailable).
    const invoke = await gateway.invoke({
      plugin: PLUGIN,
      action: 'meta.ping',
      site: SITE,
      actor: { id: ACCOUNT, grants: [] },
      body: {},
    })
    expect(invoke.status).toBe('unavailable')
    expect(invoke.code).toBe('protocol.unavailable')

    // A fresh composition, as the route builds per request.
    const commerce = await createPayloadCommerceService(mockPayload)
    const summary = await commerce.pumpDeliveries()
    expect(summary).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(row?.status).toBe('pending')
    expect(row?.attempts).toBe(0)
    expect(row?.lastError).toMatch(/disabled/)
    expect(row?.lastError).toMatch(/parked/)

    // Nothing was consumed anywhere: the native reference inbox is
    // empty and the delivery cursor did not move.
    expect(workshopsInbox.seenEventIds).toEqual([])
    expect(workshopsInbox.applied).toEqual([])
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)

    // Reconciliation stays honest — a parked delivery is a visible
    // pending row, not a discrepancy.
    const reconciliation = await commerce.reconcile({ siteId: SITE })
    expect(reconciliation.ok).toBe(true)

    // A second pump while still disabled burns nothing either.
    const again = await commerce.pumpDeliveries()
    expect(again).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    const rowAfter = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(rowAfter?.status).toBe('pending')
    expect(rowAfter?.attempts).toBe(0)
  }, 60_000)

  it('a never-enabled consumer follows the existing transport path unchanged, in the same pump', async () => {
    // Seed an outbox event for the second package (a delivery row
    // can exist for a plugin that was never enabled — e.g. a fact
    // applied in an earlier window). The gate fires only on the
    // derived `disabled` state, so this consumer's delivery takes
    // the pre-existing path: the transport is consulted and the
    // worker applies it, exactly as before the fix.
    const seeded = await new PayloadCommerceOutboxStore(mockPayload).append({
      id: 'evt-never-enabled-1',
      plugin: NEVER_ENABLED,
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

    const commerce = await createPayloadCommerceService(mockPayload)
    const summary = await commerce.pumpDeliveries()
    // Workshops' event is still parked (counts nothing); the
    // never-enabled consumer's event delivers through the transport.
    expect(summary).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(
      seeded.id,
      NEVER_ENABLED,
    )
    expect(row?.status).toBe('delivered')

    // And workshops' row is untouched by that pump.
    const workshopsRow = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(
      eventId,
      PLUGIN,
    )
    expect(workshopsRow?.status).toBe('pending')
    expect(workshopsRow?.attempts).toBe(0)
  }, 60_000)

  it('re-enable: the next pump delivers the parked event exactly once, through the package worker', async () => {
    const enabled = await lifecycle.enable(PLUGIN)
    expect(enabled.state).toBe('enabled')
    await lifecycle.flushPersistence()

    const commerce = await createPayloadCommerceService(mockPayload)
    const summary = await commerce.pumpDeliveries()
    expect(summary).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(row?.status).toBe('delivered')
    expect(row?.attempts).toBe(1)
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(eventSequence)

    // The package's own worker applied it — its log holds exactly
    // this event, once. The native inbox never saw it.
    const events = await workerEvents()
    expect(events.map((entry) => entry.id)).toEqual([eventId])
    expect(workshopsInbox.seenEventIds).toEqual([])

    // A further pump applies nothing twice.
    const noop = await commerce.pumpDeliveries()
    expect(noop).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    const eventsAfter = await workerEvents()
    expect(eventsAfter).toHaveLength(1)
  }, 60_000)
})
