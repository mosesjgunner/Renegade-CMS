import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import { AgentToolRuntime } from '../../src/modules/extensions/agent-runtime'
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
  registerCommerceOffer,
  type CommerceEventTransport,
  type CommerceOffer,
} from '../../src/modules/extensions/commerce'
import {
  GRANT_CATALOGUE_V1,
  protocolDenialFromResultV1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import {
  PackageRuntime,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'
import {
  packageAgentTools,
  registerPackageWorkflowBindings,
} from '../../src/modules/extensions/package-workflows'
import { docToSubscription, subscriptionToDoc } from '../../src/modules/extensions/workflow-store'
import {
  ExtensionWorkflowService,
  InMemoryWorkflowAuditSink,
  InMemoryWorkflowEventSink,
  InMemoryWorkflowNotificationSink,
  InMemoryWorkflowQueue,
  InMemoryWorkflowRunStore,
  InMemoryWorkflowSubscriptionStore,
  workflowBindings,
  type WorkflowSubscription,
} from '../../src/modules/extensions/workflows'

/**
 * EXTENSION-PRO A08-fix-2 — platform repairs answering B07-completion:
 *
 * - F-08 (host side): a package worker with no `onEvent` hook must
 *   never be acked as delivered. The bootstrap refuses the event with
 *   a diagnostic naming the missing hook; the refusal threads through
 *   host → runtime → gateway → commerce transport, so the delivery
 *   pump retries per doctrine, dead-letters with an operator alert,
 *   the cursor does not advance, and reconcile flags the event as
 *   undelivered. A hooked consumer on the same feed delivers and
 *   acks normally, and a parked event delivers exactly once after
 *   the consumer gains a hook (redeployed fixed package).
 * - F-09: workflow-dispatched tools execute with the subscription's
 *   recorded actor (the member/operator who subscribed), not the
 *   synthetic `workflow:<subscription-id>`; and a plugin denial
 *   returned as a tool/command result ({status:'forbidden', ...})
 *   is recorded as the run's outcome — failed, plugin status and
 *   code preserved, nothing committed — never as a completed run.
 *
 * Everything below runs real worker processes over the real
 * bootstrap (the A04 harness pattern); nothing is simulator
 * evidence.
 */

const PUBLISHER = 'test-publisher'
const CATALOGUE = GRANT_CATALOGUE_V1.map((entry) => entry.key)
const SITE = 'site-a'
const ACCOUNT = 'user-9'
const NOW = '2026-12-26T18:00:00.000Z'

const manifestFor = (
  key: string,
  version: string,
  overrides: Partial<ExtensionManifest> = {},
): ExtensionManifest =>
  ({
    key,
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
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
    ...overrides,
  }) as ExtensionManifest

const descriptorFor = (
  manifest: ExtensionManifest,
  commands: ExtensionDescriptorV1['commands'],
  extras: Partial<ExtensionDescriptorV1> = {},
): ExtensionDescriptorV1 => ({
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
  commands,
  contributions: [],
  propMigrations: [],
  ...extras,
})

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
  return { descriptor: bound, archiveDigest: archive.integrity.archive, dir }
}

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

/* ------------------------------------------------------------------ */
/* Fixture entries                                                    */
/* ------------------------------------------------------------------ */

const HOOKLESS = 'example.hookless'
const HOOKED = 'example.hooked'
const BOOKINGS = 'example.bookings'

/** No hooks at all — the F-08 shape (B05-fix-2 workshops, host side). */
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

/** The same shape with a working onEvent consumer wired in. */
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

const metaDescriptor = (key: string) =>
  descriptorFor(manifestFor(key, '0.1.0', { provides: ['payments.checkout.one_time'] }), [
    { id: 'meta.ping', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.events', kind: 'read', grants: [], idempotency: 'none' },
  ])

/**
 * The F-09 fixture: a workshops-shaped bookings package. res-1 is
 * owned by member-1; the reschedule tool enforces ownership against
 * the host-resolved actor in the execution context and answers a
 * protocol denial ({status:'forbidden'}) for anyone else — exactly
 * the B03/B04 package behaviour B07 exercised.
 */
const bookingsEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

const reservation = { id: 'res-1', owner: 'member-1', classId: 'class-1', revision: 1 }
const state = { attempts: 0, effects: 0, actors: [] }
export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.bookings.reschedule', 'booking.reschedule', async (input, context) => {
      state.attempts += 1
      state.actors.push(context.actor.id)
      if (context.actor.id !== reservation.owner)
        return { status: 'forbidden', code: 'protocol.forbidden' }
      reservation.classId = String(input.classId ?? reservation.classId)
      reservation.revision += 1
      state.effects += 1
      return {
        operation: 'op-resched-' + state.effects,
        reservation: reservation.id,
        revision: reservation.revision,
      }
    }),
    tool('example.bookings.whoami', 'meta.whoami', async (input, context) => ({
      actorId: context.actor.id,
    })),
    tool('example.bookings.calls', 'meta.calls', async () => ({
      attempts: state.attempts,
      effects: state.effects,
      actors: state.actors,
      reservation: { ...reservation },
    })),
  ],
})
export const manifest = extension.manifest
`

const bookingsDescriptor = (): ExtensionDescriptorV1 =>
  descriptorFor(
    manifestFor(BOOKINGS, '0.1.0'),
    [
      {
        id: 'booking.reschedule',
        kind: 'command',
        grants: ['booking.reschedule'],
        idempotency: 'supported',
      },
      { id: 'booking.whoami', kind: 'read', grants: [], idempotency: 'none' },
      { id: 'booking.calls', kind: 'read', grants: [], idempotency: 'none' },
    ],
    {
      tools: [
        {
          name: 'bookings.reschedule',
          version: 1,
          input: { reservationId: 'string', classId: 'string' },
          output: { reservation: 'string', revision: 'number' },
          permission: 'booking.reschedule',
          dataSensitivity: 'member',
          rateLimit: '600/min',
          idempotency: 'supported',
          approval: 'always',
          timeoutMs: 30_000,
          audit: 'required',
          rollback: 'none',
          command: 'booking.reschedule',
        },
      ],
      workflows: [
        {
          id: 'example.bookings.reschedule-request',
          label: 'Reschedule request (tool)',
          trigger: { kind: 'manual' },
          action: { kind: 'tool', tool: 'bookings.reschedule' },
          grants: ['booking.reschedule'],
          inputFields: [
            { name: 'reservationId', type: 'text', required: true, maxLength: 100 },
            { name: 'classId', type: 'text', required: true, maxLength: 100 },
          ],
          quotaPerMinute: 60,
          timeoutMs: 5_000,
          retry: { maxAttempts: 3, backoffMs: 1_000 },
          notifyOnComplete: false,
        },
        {
          id: 'example.bookings.reschedule-command',
          label: 'Reschedule request (command)',
          trigger: { kind: 'manual' },
          action: { kind: 'command', command: 'booking.reschedule' },
          grants: ['booking.reschedule'],
          inputFields: [
            { name: 'reservationId', type: 'text', required: true, maxLength: 100 },
            { name: 'classId', type: 'text', required: true, maxLength: 100 },
          ],
          quotaPerMinute: 60,
          timeoutMs: 5_000,
          retry: { maxAttempts: 3, backoffMs: 1_000 },
          notifyOnComplete: false,
        },
        {
          id: 'example.bookings.whoami-command',
          label: 'Whoami (command)',
          trigger: { kind: 'manual' },
          action: { kind: 'command', command: 'booking.whoami' },
          grants: [],
          inputFields: [],
          quotaPerMinute: 60,
          timeoutMs: 5_000,
          retry: { maxAttempts: 3, backoffMs: 1_000 },
          notifyOnComplete: false,
        },
      ],
    },
  )

/* ------------------------------------------------------------------ */
/* Harness                                                            */
/* ------------------------------------------------------------------ */

type Harness = {
  root: string
  runtime: PackageRuntime
  service: ExtensionLifecycleService
  gateway: ExtensionActionGateway
}

const makeHarness = async (
  label: string,
  packages: { descriptor: ExtensionDescriptorV1; entry: string }[],
): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), label))
  const stagingDir = join(root, 'staging')
  const runtimeDir = join(root, 'runtime')
  await mkdir(stagingDir, { recursive: true })
  for (const pkg of packages) await stagePair(stagingDir, pkg.descriptor, pkg.entry)
  const policy: ExtensionDeploymentPolicy = {
    stagingDir,
    runtimeDir,
    pinnedPublishers: [PUBLISHER],
    worker: { readTimeoutMs: 3000, commandTimeoutMs: 3000, handshakeTimeoutMs: 8000 },
  }
  const runtime = new PackageRuntime(policy)
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: CATALOGUE,
      grantCatalogue: CATALOGUE,
    },
    new InMemoryExtensionRecordStore(),
  )
  runtime.registerInto(service)
  const gateway = new ExtensionActionGateway({ service, runtime })
  return { root, runtime, service, gateway }
}

const enable = async (harness: Harness, key: string) => {
  harness.service.install(key)
  const record = await harness.service.enable(key)
  expect(record.state).toBe('enabled')
}

const eventFor = (id: string) => ({
  v: 1 as const,
  event: id,
  site: SITE,
  kind: 'entitlement.changed',
  aggregate: 'order-1',
  revision: 1,
  body: { line: 'item-1', state: 'active' },
})

const workerEvents = async (harness: Harness, plugin: string) => {
  const response = await harness.gateway.invoke({
    plugin,
    action: 'meta.events',
    site: SITE,
    actor: { id: 'user-9', grants: [] },
    body: {},
  })
  expect(response.status).toBe('accepted')
  return (response.result as { events: { id: string }[] }).events
}

/* ------------------------------------------------------------------ */
/* Pure seams                                                         */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A08-fix-2 — denial shape (pure)', () => {
  it('recognizes protocol denials in a result payload and preserves the plugin code', () => {
    expect(protocolDenialFromResultV1({ status: 'forbidden', code: 'protocol.forbidden' })).toEqual(
      { status: 'forbidden', code: 'protocol.forbidden' },
    )
    expect(protocolDenialFromResultV1({ status: 'conflict' })).toEqual({
      status: 'conflict',
      code: 'protocol.conflict',
    })
    expect(protocolDenialFromResultV1({ status: 'invalid', code: 'booking.closed' })).toEqual({
      status: 'invalid',
      code: 'booking.closed',
    })
  })

  it('does not mistake success shapes or transient statuses for denials', () => {
    expect(protocolDenialFromResultV1({ operation: 'op-1', revision: 2 })).toBeNull()
    expect(protocolDenialFromResultV1({ status: 'accepted' })).toBeNull()
    expect(protocolDenialFromResultV1({ status: 'unavailable' })).toBeNull()
    expect(protocolDenialFromResultV1({ status: 'retry_later' })).toBeNull()
    expect(protocolDenialFromResultV1({ result: 'denied' })).toBeNull()
    expect(protocolDenialFromResultV1(null)).toBeNull()
    expect(protocolDenialFromResultV1('forbidden')).toBeNull()
  })

  it('round-trips the recorded subscription actor through the Payload store mapping', () => {
    const subscription: WorkflowSubscription = {
      id: 'sub-1',
      bindingId: 'example.bookings.reschedule-request',
      plugin: BOOKINGS,
      siteId: SITE,
      enabled: true,
      approvedGrants: ['booking.reschedule'],
      approval: 'approved',
      actorId: 'member-1',
      config: {},
      lastScheduledAt: null,
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const doc = subscriptionToDoc(subscription)
    expect(doc.actorId).toBe('member-1')
    const back = docToSubscription({ ...doc, id: 'sub-1', createdAt: NOW, updatedAt: NOW })
    expect(back.actorId).toBe('member-1')
    // A pre-fix row has no actor recorded: it maps to null, plainly.
    const legacy = docToSubscription({ ...doc, id: 'sub-2', actorId: undefined })
    expect(legacy.actorId).toBeNull()
  })
})

/* ------------------------------------------------------------------ */
/* F-08: the delivery path                                            */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A08-fix-2 — F-08 hook-less consumers are never acked', () => {
  let harness: Harness
  let fixedHarness: Harness | null = null

  beforeAll(async () => {
    harness = await makeHarness('a08fix2-f08-', [
      {
        descriptor: metaDescriptor(HOOKLESS),
        entry: hooklessEntry(
          manifestFor(HOOKLESS, '0.1.0', { provides: ['payments.checkout.one_time'] }),
        ),
      },
      {
        descriptor: metaDescriptor(HOOKED),
        entry: hookedEntry(
          manifestFor(HOOKED, '0.1.0', { provides: ['payments.checkout.one_time'] }),
        ),
      },
    ])
    await enable(harness, HOOKLESS)
    await enable(harness, HOOKED)
  }, 90_000)

  afterAll(async () => {
    await harness.runtime.shutdown()
    await rm(harness.root, { recursive: true, force: true })
    if (fixedHarness) {
      await fixedHarness.runtime.shutdown()
      await rm(fixedHarness.root, { recursive: true, force: true })
    }
  })

  it('refuses delivery to a hook-less worker, naming the missing hook; a hooked worker acks normally', async () => {
    const refused = await harness.gateway.deliverEvent(HOOKLESS, eventFor('evt-f08-refused'))
    expect(refused.delivered).toBe(false)
    expect(refused.duplicate).toBe(false)
    expect(refused.error).toMatch(/onEvent/)

    const delivered = await harness.gateway.deliverEvent(HOOKED, eventFor('evt-f08-hooked'))
    expect(delivered).toEqual({ delivered: true, duplicate: false })
    const replay = await harness.gateway.deliverEvent(HOOKED, eventFor('evt-f08-hooked'))
    expect(replay).toEqual({ delivered: true, duplicate: true })
    const applied = await workerEvents(harness, HOOKED)
    expect(applied.filter((entry) => entry.id === 'evt-f08-hooked')).toHaveLength(1)
  })

  const offerFor = (plugin: string): CommerceOffer => ({
    id: `${plugin}.seat`,
    plugin,
    label: `${plugin} seat`,
    kind: 'one-time',
    entitlement: `${plugin}.access`,
    amountMinor: '2500',
    currency: 'USD',
    revision: 'class-1',
    published: true,
    checkoutCapability: 'payments.checkout.one_time',
  })

  const commerceHarness = (gateway: () => ExtensionActionGateway) => {
    const stores = {
      facts: new InMemoryCommerceFactStore(),
      orders: new InMemoryCommerceOrderStore(),
      entitlements: new InMemoryCommerceEntitlementStore(),
      outbox: new InMemoryCommerceOutboxStore(),
      deliveries: new InMemoryCommerceDeliveryStore(),
    }
    const alerts = new InMemoryCommerceAlertSink()
    let idCounter = 0
    // The package leg of the production composite transport
    // (commerce-service.ts) is this same runtime delivery, reached
    // through the gateway's record check here; the transport closure
    // lets the test re-point delivery at a redeployed package, which
    // is how a fixed consumer reaches production.
    const transport: CommerceEventTransport = {
      deliver: (plugin, event) => gateway().deliverEvent(plugin, event),
    }
    const service = new ExtensionCommerceService({
      lifecycle: harness.service,
      offers: () => commerceOffers(),
      ...stores,
      transport,
      alerts,
      audit: new InMemoryCommerceAuditSink(),
      now: () => new Date(NOW),
      createId: (prefix: string) => `${prefix}-f08-${++idCounter}`,
    })
    return { service, stores, alerts }
  }

  const settle = async (
    service: ExtensionCommerceService,
    offer: CommerceOffer,
    key: string,
  ): Promise<string> => {
    const order = await service.beginCheckout({
      siteId: SITE,
      accountId: ACCOUNT,
      offerId: offer.id,
      checkoutKey: key,
    })
    const applied = await service.applyFact({
      factId: `fact-${key}`,
      kind: 'settled',
      siteId: SITE,
      orderId: order.id,
      revision: 1,
      amountMinor: offer.amountMinor,
      currency: offer.currency,
      occurredAt: NOW,
    })
    expect(applied.outcome).toBe('applied')
    return order.id
  }

  it('pump: hook-less delivery stays parked and undelivered while the hooked consumer on the same feed delivers', async () => {
    registerCommerceOffer(offerFor(HOOKLESS))
    registerCommerceOffer(offerFor(HOOKED))
    let activeGateway = harness.gateway
    const { service, stores } = commerceHarness(() => activeGateway)
    await settle(service, offerFor(HOOKLESS), 'checkout-hookless-1')
    await settle(service, offerFor(HOOKED), 'checkout-hooked-1')
    const hookedEventId = (await stores.outbox.loadAll()).find(
      (event) => event.plugin === HOOKED,
    )!.id

    const first = await service.pumpDeliveries()
    expect(first.delivered).toBe(1) // the hooked consumer only
    expect(first.retried).toBe(1) // the hook-less consumer, parked for retry
    expect(first.deadLettered).toBe(0)

    const rows = await stores.deliveries.loadAll()
    const hooklessRow = rows.find((row) => row.plugin === HOOKLESS)
    expect(hooklessRow?.status).toBe('pending')
    expect(hooklessRow?.attempts).toBe(1)
    expect(hooklessRow?.lastError).toMatch(/onEvent/)
    const hookedRow = rows.find((row) => row.plugin === HOOKED)
    expect(hookedRow?.status).toBe('delivered')

    // The cursor is honest: it advanced only over the delivered event.
    expect(await service.deliveryCursor({ plugin: HOOKLESS, siteId: SITE })).toBe(0)
    expect(await service.deliveryCursor({ plugin: HOOKED, siteId: SITE })).toBeGreaterThan(0)
    const hookedEvents = await workerEvents(harness, HOOKED)
    expect(hookedEvents.filter((entry) => entry.id === hookedEventId)).toHaveLength(1)

    // The consumer gains a hook: the fixed package is redeployed
    // (fresh runtime + lifecycle over a staging area whose
    // example.hookless now wires onEvent). The parked event must
    // deliver exactly once.
    fixedHarness = await makeHarness('a08fix2-f08-fixed-', [
      {
        descriptor: metaDescriptor(HOOKLESS),
        entry: hookedEntry(
          manifestFor(HOOKLESS, '0.1.0', { provides: ['payments.checkout.one_time'] }),
        ),
      },
    ])
    await enable(fixedHarness, HOOKLESS)
    activeGateway = fixedHarness.gateway

    const second = await service.pumpDeliveries()
    expect(second.delivered).toBe(1)
    expect(second.retried).toBe(0)
    const after = await stores.deliveries.loadAll()
    expect(after.find((row) => row.plugin === HOOKLESS)?.status).toBe('delivered')
    expect(await service.deliveryCursor({ plugin: HOOKLESS, siteId: SITE })).toBeGreaterThan(0)
    const applied = await workerEvents(fixedHarness, HOOKLESS)
    expect(applied).toHaveLength(1)

    // A further pump delivers nothing again: exactly once, durably.
    const third = await service.pumpDeliveries()
    expect(third.delivered).toBe(0)
    expect(await workerEvents(fixedHarness, HOOKLESS)).toHaveLength(1)
  }, 90_000)

  it('pump to exhaustion: dead-letter, operator alert naming the hook, reconcile flags the event', async () => {
    const { service, stores, alerts } = commerceHarness(() => harness.gateway)
    await settle(service, offerFor(HOOKLESS), 'checkout-hookless-dl')
    const eventId = (await stores.outbox.loadAll()).find((event) => event.plugin === HOOKLESS)!.id

    let totals = { delivered: 0, retried: 0, deadLettered: 0 }
    for (let round = 0; round < 3; round += 1) {
      const roundResult = await service.pumpDeliveries()
      totals = {
        delivered: totals.delivered + roundResult.delivered,
        retried: totals.retried + roundResult.retried,
        deadLettered: totals.deadLettered + roundResult.deadLettered,
      }
    }
    expect(totals.delivered).toBe(0)
    expect(totals.deadLettered).toBe(1)

    const row = (await stores.deliveries.loadAll()).find((entry) => entry.eventId === eventId)
    expect(row?.status).toBe('dead-letter')
    expect(row?.lastError).toMatch(/onEvent/)
    const alert = alerts.entries.find((entry) => entry.kind === 'delivery-dead-letter')
    expect(alert).toBeTruthy()
    expect(alert?.detail).toMatch(/onEvent/)
    expect(await service.deliveryCursor({ plugin: HOOKLESS, siteId: SITE })).toBe(0)

    const reconciliation = await service.reconcile({ siteId: SITE })
    expect(reconciliation.ok).toBe(false)
    expect(
      reconciliation.discrepancies.some(
        (entry) => entry.kind === 'undelivered-event' && entry.id === eventId,
      ),
    ).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* F-09: actor propagation + denial semantics                         */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A08-fix-2 — F-09 workflow actor and denial semantics', () => {
  let harness: Harness
  let workflows: ExtensionWorkflowService
  let audit: InMemoryWorkflowAuditSink
  let subscriptionStore: InMemoryWorkflowSubscriptionStore

  beforeAll(async () => {
    const descriptor = bookingsDescriptor()
    harness = await makeHarness('a08fix2-f09-', [
      { descriptor, entry: bookingsEntry(descriptor.manifest) },
    ])
    await enable(harness, BOOKINGS)

    const registration = registerPackageWorkflowBindings(descriptor)
    expect(registration.skipped).toEqual([])

    const toolRuntime = new AgentToolRuntime({})
    for (const tool of packageAgentTools(descriptor, harness.gateway))
      toolRuntime.registerTool(tool)

    audit = new InMemoryWorkflowAuditSink()
    subscriptionStore = new InMemoryWorkflowSubscriptionStore()
    workflows = new ExtensionWorkflowService({
      lifecycle: harness.service,
      bindings: () => new Map(workflowBindings()),
      subscriptions: subscriptionStore,
      runs: new InMemoryWorkflowRunStore(),
      tools: toolRuntime,
      commands: harness.gateway,
      commandDescriptors: () => new Map([[BOOKINGS, descriptor]]),
      notifications: new InMemoryWorkflowNotificationSink(),
      audit,
      queue: new InMemoryWorkflowQueue(),
      events: new InMemoryWorkflowEventSink(),
    })
  }, 90_000)

  afterAll(async () => {
    await harness.runtime.shutdown()
    await rm(harness.root, { recursive: true, force: true })
  })

  const calls = async () => {
    const response = await harness.gateway.invoke({
      plugin: BOOKINGS,
      action: 'booking.calls',
      site: SITE,
      actor: { id: 'user-9', grants: [] },
      body: {},
    })
    expect(response.status).toBe('accepted')
    return response.result as {
      attempts: number
      effects: number
      actors: string[]
      reservation: { classId: string; revision: number }
    }
  }

  it('records the subscribing actor on the subscription', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.bookings.whoami-command',
      siteId: SITE,
      actorId: 'member-7',
    })
    expect(subscription.actorId).toBe('member-7')
    const stored = await workflows.getSubscription(subscription.id)
    expect(stored?.actorId).toBe('member-7')
  })

  it('command dispatch executes under the subscription\u2019s recorded actor', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.bookings.whoami-command',
      siteId: SITE,
      actorId: 'member-7',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: {},
      idempotencyKey: 'f09-whoami-1',
      actorId: 'member-7',
    })
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect((done.output?.result as { actorId: string }).actorId).toBe('member-7')
  })

  it('tool dispatch: a member\u2019s subscription runs the tool as that member; the ownership check passes and the effect commits once', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.bookings.reschedule-request',
      siteId: SITE,
      approvedGrants: ['booking.reschedule'],
      actorId: 'member-1',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: { reservationId: 'res-1', classId: 'class-2' },
      idempotencyKey: 'f09-resched-owner',
      actorId: 'member-1',
    })
    // Sensitive (approval-always tool): parks with no effect.
    const parked = await workflows.executeRun(run.id)
    expect(parked.status).toBe('awaiting-approval')
    expect((await calls()).effects).toBe(0)

    await workflows.approveRun(run.id, { by: 'operator-1' })
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(done.dispatchState).toBe('committed')
    expect(done.output).toMatchObject({ reservation: 'res-1', revision: 2 })
    const after = await calls()
    expect(after.effects).toBe(1)
    expect(after.actors).toEqual(['member-1'])
    expect(after.reservation).toMatchObject({ classId: 'class-2', revision: 2 })
  })

  it('tool dispatch: a plugin denial is the run\u2019s outcome — failed, plugin status preserved, no effect', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.bookings.reschedule-request',
      siteId: SITE,
      approvedGrants: ['booking.reschedule'],
      actorId: 'member-2',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: { reservationId: 'res-1', classId: 'class-3' },
      idempotencyKey: 'f09-resched-stranger',
      actorId: 'member-2',
    })
    const parked = await workflows.executeRun(run.id)
    expect(parked.status).toBe('awaiting-approval')
    await workflows.approveRun(run.id, { by: 'operator-1' })
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('failed')
    expect(done.errorCode).toBe('protocol.forbidden')
    expect(done.error).toMatch(/forbidden/)
    expect(done.dispatchState).toBe('none')
    expect(done.output).toMatchObject({ status: 'forbidden', code: 'protocol.forbidden' })
    const after = await calls()
    expect(after.effects).toBe(1) // unchanged: the denial committed nothing
    expect(after.reservation).toMatchObject({ classId: 'class-2', revision: 2 })
  })

  it('command dispatch: a plugin denial is likewise a failed run, not a committed one', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.bookings.reschedule-command',
      siteId: SITE,
      approvedGrants: ['booking.reschedule'],
      actorId: 'member-2',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: { reservationId: 'res-1', classId: 'class-9' },
      idempotencyKey: 'f09-resched-command-stranger',
      actorId: 'member-2',
    })
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('failed')
    expect(done.errorCode).toBe('protocol.forbidden')
    expect(done.dispatchState).toBe('none')
    expect((await calls()).effects).toBe(1)
  })

  it('a subscription with no recorded actor falls back to the synthetic actor — and the record says so plainly', async () => {
    const legacy: WorkflowSubscription = {
      id: 'sub-legacy-f09',
      bindingId: 'example.bookings.reschedule-request',
      plugin: BOOKINGS,
      siteId: SITE,
      enabled: true,
      approvedGrants: ['booking.reschedule'],
      approval: 'approved',
      actorId: null,
      config: {},
      lastScheduledAt: null,
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    }
    await subscriptionStore.save(legacy)
    const run = await workflows.fire({
      subscriptionId: legacy.id,
      input: { reservationId: 'res-1', classId: 'class-4' },
      idempotencyKey: 'f09-resched-legacy',
      actorId: 'member-1',
    })
    // The legacy row carries a subscription-level approval, so the
    // run dispatches on first execution (no park) — under the
    // synthetic actor, since the subscription records none.
    const done = await workflows.executeRun(run.id)
    // The synthetic actor owns nothing in the plugin: denied, and the
    // run records the denial — while the audit plainly records that
    // the run executed under a synthetic actor and why.
    expect(done.status).toBe('failed')
    expect(done.errorCode).toBe('protocol.forbidden')
    const synthetic = audit.entries.filter(
      (entry) => entry.action === 'workflow.run.synthetic_actor',
    )
    expect(synthetic.length).toBeGreaterThan(0)
    expect(synthetic[0]?.subject).toMatchObject({
      subscriptionId: 'sub-legacy-f09',
      actorId: 'workflow:sub-legacy-f09',
    })
    expect((await calls()).actors).toContain('workflow:sub-legacy-f09')
  })
})
