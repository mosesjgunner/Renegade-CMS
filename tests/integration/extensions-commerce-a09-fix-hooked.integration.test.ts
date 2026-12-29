/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix: the positive half of B06-rerun-3 F-10 on
// the REAL composition (createPayloadCommerceService over a mock
// Payload). The same workshops-shaped package as the hook-less
// suite, now with its consumer wired (B's WS 0.1.3 shape:
// hooks.onEvent applies each delivered event in the worker). The
// pump must deliver through the package worker exactly once — the
// worker's own event log is the application record — the cursor
// advances over the delivered event, a second pump delivers
// nothing, and the native workshops inbox registered for the same
// key by ensureNativeCommerce() never sees the event: while a
// staged package owns the key, it is not a delivery channel.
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
import { workshopsInbox } from '../../src/modules/extensions/native-commerce'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

const PUBLISHER = 'test-publisher'
const PLUGIN = 'example.workshops'
const SITE = 'site-red'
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
/* Fixture package: workshops-shaped, hooked (B's WS 0.1.3)            */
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

/** The consumer wired in: onEvent records every applied event. */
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

describe('EXTENSION-PRO A09-fix — the hooked package receives its delivery through its own worker', () => {
  let root = ''
  let commerce: ExtensionCommerceService
  let gateway: ExtensionActionGateway
  let eventId = ''
  let sequence = 0

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a09fix-f10-hooked-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    await mkdir(stagingDir, { recursive: true })
    const manifest = manifestFor(PLUGIN, '0.1.3')
    await stagePair(stagingDir, descriptorFor(manifest), hookedEntry(manifest))

    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = runtimeDir
    process.env.RENEGADE_EXTENSION_PUBLISHERS = PUBLISHER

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

    gateway = new ExtensionActionGateway({ service: lifecycle, runtime: runtime! })
    commerce = await createPayloadCommerceService(mockPayload)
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

  it('settles an order and pumps: delivered exactly once, through the worker', async () => {
    const order = await commerce.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'f10-checkout-hooked-1',
    })
    const applied = await commerce.applyFact({
      factId: 'f10-fact-hooked-1',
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
    sequence = event!.sequence

    const first = await commerce.pumpDeliveries()
    expect(first).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })

    const row = await new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
    expect(row?.status).toBe('delivered')
    expect(row?.duplicate).toBe(false)

    // The worker applied it — its own log holds exactly this event.
    const events = await workerEvents()
    expect(events.map((entry) => entry.id)).toEqual([eventId])

    // The native inbox for the same key saw nothing: while the
    // package owns the key it is not a delivery channel.
    expect(workshopsInbox.seenEventIds).toEqual([])

    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(sequence)
  }, 60_000)

  it('a second pump delivers nothing and the worker applies nothing twice', async () => {
    const second = await commerce.pumpDeliveries()
    expect(second).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    const events = await workerEvents()
    expect(events.map((entry) => entry.id)).toEqual([eventId])
    expect(workshopsInbox.seenEventIds).toEqual([])
  }, 60_000)
})
