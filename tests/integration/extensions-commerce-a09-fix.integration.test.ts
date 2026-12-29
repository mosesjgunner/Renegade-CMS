/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix: B06-rerun-3 finding F-10 (HIGH) — the route
// composition's delivery transport converted a package worker's
// refusal into a recorded delivery to the native reference inbox.
//
// This suite stages B's exact scenario on the REAL composition
// (createPayloadCommerceService over a mock Payload, the same
// composition the admin route and the delivery task build): a
// workshops-shaped package for `example.workshops` — the one key
// that also has a native consumer registered, because
// createPayloadCommerceService calls ensureNativeCommerce() — whose
// worker has NO onEvent hook (B's WS 0.1.2 shape). Settling an order
// must produce a delivery the PACKAGE consumer owns: the worker's
// refusal is terminal for that delivery (retry, then dead-letter
// with the missing hook named, cursor held, reconcile flagging the
// event undelivered), and the native workshops inbox must never see
// the event. Before the fix, the composite transport fell through
// to that inbox after the refusal and returned its ack as the
// delivery: the row read delivered, the cursor advanced, reconcile
// stayed silent, and the package applied nothing.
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
import {
  GRANT_CATALOGUE_V1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import { workshopsInbox } from '../../src/modules/extensions/native-commerce'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

const PUBLISHER = 'test-publisher'
const PLUGIN = 'example.workshops'
const SITE = 'site-blue'
const ACCOUNT = 'user-9'
const NOW = '2026-12-27T01:00:00.000Z'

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
/* Fixture package: workshops-shaped, hook-less (B's WS 0.1.2)         */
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

/** No hooks at all — the F-08/F-10 shape (B05-fix-2 workshops 0.1.2). */
const hooklessEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('meta.ping', 'meta.ping', async () => ({ pong: true })),
    tool('meta.events', 'meta.events', async () => ({ events: [] })),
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

describe('EXTENSION-PRO A09-fix — F-10: a package refusal is never answered by the native inbox', () => {
  let root = ''
  let commerce: ExtensionCommerceService
  let eventId = ''

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a09fix-f10-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    await mkdir(stagingDir, { recursive: true })
    const manifest = manifestFor(PLUGIN, '0.1.2')
    await stagePair(stagingDir, descriptorFor(manifest), hooklessEntry(manifest))

    // The shared runtime is built from the deployment environment,
    // exactly as the route composition builds it.
    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = runtimeDir
    process.env.RENEGADE_EXTENSION_PUBLISHERS = PUBLISHER

    // The operator flow, through the same composition the route uses
    // for extensions.* actions: discover (registerInto) → hydrate →
    // install → review → enable, persisted in the record store.
    const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(mockPayload))
    const runtime = sharedPackageRuntime()
    expect(runtime).not.toBeNull()
    expect(runtime!.knownPlugins()).toContain(PLUGIN)
    runtime!.registerInto(lifecycle)
    await lifecycle.hydrate()
    lifecycle.install(PLUGIN)
    lifecycle.reviewPermissions(PLUGIN, [], 'admin-1')
    const enabled = await lifecycle.enable(PLUGIN)
    expect(enabled.state).toBe('enabled')
    await lifecycle.flushPersistence()

    // The composition under test: the route/task commerce service.
    // Its constructor calls ensureNativeCommerce(), registering the
    // native workshops inbox for this very key — the F-10 condition.
    commerce = await createPayloadCommerceService(mockPayload)
    expect(GRANT_CATALOGUE_V1.length).toBeGreaterThan(0)
  }, 120_000)

  afterAll(async () => {
    await sharedPackageRuntime()
      ?.shutdown()
      .catch(() => undefined)
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('settles an order for the staged package (checkout readiness is the package record)', async () => {
    const readiness = await commerce.offerReadiness('example.workshops.intro-class')
    expect(readiness.ready).toBe(true)

    const order = await commerce.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'f10-checkout-1',
    })
    const applied = await commerce.applyFact({
      factId: 'f10-fact-1',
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
  }, 60_000)

  it('pump: the hook-less package refusal is terminal — no delivery, cursor held, native inbox untouched', async () => {
    const first = await commerce.pumpDeliveries()
    expect(first).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(row?.status).toBe('pending')
    expect(row?.attempts).toBe(1)
    expect(row?.lastError).toMatch(/onEvent/)

    // The native reference inbox never saw the event: no other
    // consumer's ack may satisfy this package's delivery.
    expect(workshopsInbox.seenEventIds).toEqual([])
    expect(workshopsInbox.applied).toEqual([])

    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)
  }, 60_000)

  it('exhaustion: dead-letters with the diagnosis, alerts the operator, reconcile flags the event', async () => {
    const second = await commerce.pumpDeliveries()
    expect(second).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    const third = await commerce.pumpDeliveries()
    expect(third).toEqual({ delivered: 0, retried: 0, deadLettered: 1 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(row?.status).toBe('dead-letter')
    expect(row?.attempts).toBe(3)
    expect(row?.lastError).toMatch(/onEvent/)

    const alerts = (pools.get('activity-events') ?? []).filter(
      (doc) => doc.type === 'extension.commerce.alert',
    )
    const deadLetter = alerts.find((doc) => doc.payload?.kind === 'delivery-dead-letter')
    expect(deadLetter).toBeDefined()
    expect(String(deadLetter.payload.detail)).toMatch(/onEvent/)

    const reconciliation = await commerce.reconcile({ siteId: SITE })
    expect(reconciliation.ok).toBe(false)
    expect(
      reconciliation.discrepancies.some(
        (entry) => entry.kind === 'undelivered-event' && entry.id === eventId,
      ),
    ).toBe(true)

    expect(workshopsInbox.seenEventIds).toEqual([])
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)
  }, 60_000)
})
