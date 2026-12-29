/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A09-fix-2: operator re-drive of a dead-lettered
// delivery, proven on the REAL composition (createPayloadCommerceService
// over a mock Payload, the A09-fix harness) with B06-rerun-4's exact
// scenario — the F-10 sequence taken one step past where rerun-4
// stopped:
//
//   hook-less workshops package (WS 0.1.2 shape) settles an order →
//   the pump retries and dead-letters with the onEvent diagnosis →
//   re-drive while the consumer is STILL hook-less: the doctrine
//   runs again (retry → dead-letter, the second alert naming
//   chapter 2) → the operator upgrades to the hooked release
//   (WS 0.1.3 shape, through the lifecycle's staged-candidate
//   upgrade) → re-drive again → the pump delivers EXACTLY ONCE
//   through the package's own onEvent hook: the worker's event log
//   holds the event once, the row is delivered with both closed
//   chapters on it, the cursor advances, the native inbox never
//   saw the event — and re-driving the delivered row is refused.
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
const SITE = 'site-blue'
const ACCOUNT = 'user-9'
const NOW = '2026-12-27T02:00:00.000Z'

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
/* Fixture packages: workshops-shaped, hook-less then hooked           */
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

/** The consumer wired in: onEvent records every applied event (WS 0.1.3). */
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
  // One staged pair per plugin: the successor replaces the pair
  // (the installed release lives on in the runtime's pointers).
  await rm(join(dir, `${manifest.key}-0.1.2.repkg`), { force: true })
  await rm(join(dir, `${manifest.key}-0.1.3.repkg`), { force: true })
  await writeFile(join(dir, `${manifest.key}-${manifest.version}.repkg`), repkg)
  await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(bound, null, 2)}\n`)
  return { descriptor: bound, archiveDigest: archive.integrity.archive }
}

/* ------------------------------------------------------------------ */
/* The scenario                                                        */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A09-fix-2 — re-drive completes a dead-lettered delivery after the fix', () => {
  let root = ''
  let stagingDir = ''
  let commerce: ExtensionCommerceService
  let eventId = ''
  let sequence = 0

  const deliveryRow = () => new PayloadCommerceDeliveryStore(mockPayload).loadFor(eventId, PLUGIN)
  const deadLetterAlerts = () =>
    (pools.get('activity-events') ?? []).filter(
      (doc) =>
        doc.type === 'extension.commerce.alert' && doc.payload?.kind === 'delivery-dead-letter',
    )

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a09fix2-redrive-'))
    stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    await mkdir(stagingDir, { recursive: true })
    const manifest = manifestFor(PLUGIN, '0.1.2')
    await stagePair(stagingDir, descriptorFor(manifest), hooklessEntry(manifest))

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

    commerce = await createPayloadCommerceService(mockPayload)
  }, 120_000)

  afterAll(async () => {
    await sharedPackageRuntime()
      ?.shutdown()
      .catch(() => undefined)
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('settles, and the hook-less package dead-letters with the diagnosis (the rerun-4 boundary)', async () => {
    const order = await commerce.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: 'example.workshops.intro-class',
      checkoutKey: 'redrive-checkout-1',
    })
    const applied = await commerce.applyFact({
      factId: 'redrive-fact-1',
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

    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 0, deadLettered: 1 })

    const row = await deliveryRow()
    expect(row?.status).toBe('dead-letter')
    expect(row?.attempts).toBe(3)
    expect(row?.lastError).toMatch(/onEvent/)
    expect(row?.chapters).toEqual([])
    expect(deadLetterAlerts()).toHaveLength(1)
    expect(String(deadLetterAlerts()[0].payload.detail)).not.toMatch(/chapter/)
    // The pump never revisits a dead-letter: this is where
    // B06-rerun-4's recovery stopped.
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)
  }, 60_000)

  it('re-drive while the consumer still refuses: the doctrine runs again, second alert names chapter 2', async () => {
    const redriven = await commerce.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' })
    expect(redriven.status).toBe('pending')
    expect(redriven.attempts).toBe(0)
    expect(redriven.chapters).toHaveLength(1)
    expect(redriven.chapters[0]).toMatchObject({ chapter: 1, attempts: 3, redrivenBy: 'admin-1' })
    expect(redriven.chapters[0].lastError).toMatch(/onEvent/)

    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 1, deadLettered: 0 })
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 0, deadLettered: 1 })

    const alerts = deadLetterAlerts()
    expect(alerts).toHaveLength(2)
    expect(String(alerts[1].payload.detail)).toContain('in chapter 2')
    expect(String(alerts[1].payload.detail)).toMatch(/onEvent/)

    const row = await deliveryRow()
    expect(row?.status).toBe('dead-letter')
    expect(row?.attempts).toBe(3)
    expect(row?.chapters).toHaveLength(1)
    expect(workshopsInbox.seenEventIds).toEqual([])
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(0)
  }, 60_000)

  it('upgrade to the hooked release, re-drive, and the pump delivers exactly once through the hook', async () => {
    // The operator fix: stage the hooked successor and promote it
    // through the lifecycle's staged-candidate upgrade (the route's
    // extensions.upgrade path).
    const manifest = manifestFor(PLUGIN, '0.1.3')
    await stagePair(stagingDir, descriptorFor(manifest), hookedEntry(manifest))

    const runtime = sharedPackageRuntime()!
    const service = createExtensionLifecycleService(new PayloadExtensionRecordStore(mockPayload))
    runtime.registerInto(service)
    await service.hydrate()
    service.reviewPermissions(PLUGIN, [], 'admin-1')
    const upgraded = await service.upgradeStagedCandidate(PLUGIN, () =>
      runtime.stageAndActivate(PLUGIN),
    )
    expect(upgraded.installedVersion).toBe('0.1.3')
    expect(upgraded.diagnostics).toEqual([])
    await service.flushPersistence()

    // The sanctioned path back for the dead-lettered delivery.
    const redriven = await commerce.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' })
    expect(redriven.status).toBe('pending')
    expect(redriven.chapters).toHaveLength(2)
    expect(redriven.chapters.map((chapter) => chapter.chapter)).toEqual([1, 2])

    const pumped = await commerce.pumpDeliveries()
    expect(pumped).toEqual({ delivered: 1, retried: 0, deadLettered: 0 })

    const row = await deliveryRow()
    expect(row?.status).toBe('delivered')
    expect(row?.chapters).toHaveLength(2)
    expect(await commerce.deliveryCursor({ plugin: PLUGIN, siteId: SITE })).toBe(sequence)

    // The package applied it — its own worker log holds exactly
    // this event, once. The native inbox never saw it.
    const gateway = new ExtensionActionGateway({ service, runtime })
    const response = await gateway.invoke({
      plugin: PLUGIN,
      action: 'meta.events',
      site: SITE,
      actor: { id: ACCOUNT, grants: [] },
      body: {},
    })
    expect(response.status).toBe('accepted')
    const events = (response.result as { events: { id: string }[] }).events
    expect(events.map((entry) => entry.id)).toEqual([eventId])
    expect(workshopsInbox.seenEventIds).toEqual([])

    // Exactly once, and the delivered row is now refused to re-drive.
    expect(await commerce.pumpDeliveries()).toEqual({ delivered: 0, retried: 0, deadLettered: 0 })
    await expect(
      commerce.redriveDelivery({ eventId, plugin: PLUGIN, by: 'admin-1' }),
    ).rejects.toMatchObject({ code: 'commerce.delivery_not_dead_letter', status: 409 })
  }, 120_000)
})
