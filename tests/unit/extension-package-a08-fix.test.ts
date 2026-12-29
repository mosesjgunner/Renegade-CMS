import { createServer, type Server } from 'node:net'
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
  InMemoryCommerceTransport,
  commerceOffers,
  registerCommerceOffer,
  type CommerceOffer,
} from '../../src/modules/extensions/commerce'
import {
  GRANT_CATALOGUE_V1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import { DESCRIPTOR_SCHEMA_V1 } from '../../src/modules/extensions/contract-v1-schemas'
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
  packageWorkflowBindings,
  registerPackageWorkflowBindings,
} from '../../src/modules/extensions/package-workflows'
import {
  ExtensionWorkflowService,
  InMemoryWorkflowAuditSink,
  InMemoryWorkflowEventSink,
  InMemoryWorkflowNotificationSink,
  InMemoryWorkflowQueue,
  InMemoryWorkflowRunStore,
  InMemoryWorkflowSubscriptionStore,
  workflowBindings,
} from '../../src/modules/extensions/workflows'

/**
 * EXTENSION-PRO A08-fix — the platform repairs answering B06-rerun:
 *
 * - F-04: deployment-policy-bound egress. A workshops-shaped package
 *   (externalProvider: false, no network.egress) whose database
 *   endpoint is bound in deployment policy reaches exactly that
 *   endpoint through the real bootstrap; unbound endpoints stay
 *   denied; a package with no binding gets nothing.
 * - F-03: the readiness ruling pinned — exposure is `provides`;
 *   a capability declared only in `requires` leaves offers not-ready.
 * - Package workflow bindings: descriptor-declared bindings register
 *   into the shared registry and run end-to-end through the A08
 *   service (trigger → run → action → notification).
 * - Package agent tools: descriptor-declared tools mount into the
 *   AgentToolRuntime as gateway proxies; an approval-`always` tool
 *   parks without a recorded approval, exactly like a native tool.
 *
 * Everything below runs real worker processes over the real
 * bootstrap (the A04 harness pattern); nothing is simulator evidence.
 */

const PUBLISHER = 'test-publisher'
const CATALOGUE = GRANT_CATALOGUE_V1.map((entry) => entry.key)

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
/* F-04 fixture: a workshops-shaped package that only opens sockets   */
/* ------------------------------------------------------------------ */

const netEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('meta.netprobe', 'meta.net', async (input) => {
      try {
        const { createConnection } = await import('node:net')
        return await new Promise((resolve) => {
          const socket = input.path
            ? createConnection(String(input.path))
            : createConnection(Number(input.port), String(input.host ?? '127.0.0.1'))
          socket.on('connect', () => { socket.destroy(); resolve({ result: 'connected' }) })
          socket.on('error', (error) => resolve({ result: 'error', code: String(error?.code ?? 'error') }))
          setTimeout(() => { socket.destroy(); resolve({ result: 'timeout' }) }, 700)
        })
      } catch (error) {
        return { result: 'denied', code: String(error?.code ?? 'error') }
      }
    }),
    tool('meta.envprobe', 'meta.env', async () => ({
      fixtureDbPort: process.env.FIXTURE_DB_PORT ?? null,
      egress: process.env.RENEGADE_EXTENSION_EGRESS ?? null,
      databaseUrl: process.env.DATABASE_URL ? 'present' : 'absent',
    })),
  ],
})
export const manifest = extension.manifest
`

const netDescriptor = (key: string) =>
  descriptorFor(manifestFor(key, '0.1.0'), [
    { id: 'meta.net', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.env', kind: 'read', grants: [], idempotency: 'none' },
  ])

const listen = (server: Server, ...args: unknown[]): Promise<void> =>
  new Promise((resolve) => (server.listen as (...a: unknown[]) => void)(...args, resolve))

type NetHarness = {
  root: string
  runtime: PackageRuntime
  service: ExtensionLifecycleService
  gateway: ExtensionActionGateway
}

const makeNetHarness = async (
  bindings: ExtensionDeploymentPolicy['bindings'],
): Promise<NetHarness> => {
  const root = await mkdtemp(join(tmpdir(), 'a08fix-net-'))
  const stagingDir = join(root, 'staging')
  const runtimeDir = join(root, 'runtime')
  await mkdir(stagingDir, { recursive: true })
  await stagePair(
    stagingDir,
    netDescriptor('example.workshops'),
    netEntry(manifestFor('example.workshops', '0.1.0')),
  )
  await stagePair(
    stagingDir,
    netDescriptor('example.other'),
    netEntry(manifestFor('example.other', '0.1.0')),
  )
  const policy: ExtensionDeploymentPolicy = {
    stagingDir,
    runtimeDir,
    pinnedPublishers: [PUBLISHER],
    ...(bindings ? { bindings } : {}),
    worker: { readTimeoutMs: 2000, commandTimeoutMs: 2000, handshakeTimeoutMs: 8000 },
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

const probe = (
  harness: NetHarness,
  plugin: string,
  action: string,
  body: Record<string, unknown>,
) =>
  harness.gateway.invoke({
    plugin,
    action,
    site: 'site-a',
    actor: { id: 'user-9', grants: [] },
    body,
  })

describe('EXTENSION-PRO A08-fix — F-04 deployment-bound egress', () => {
  let dbServer: Server
  let otherServer: Server
  let unixServer: Server
  let outsideUnixServer: Server
  let dbPort = 0
  let otherPort = 0
  let unixDir = ''
  let outsideDir = ''
  let bound: NetHarness
  let unbound: NetHarness

  beforeAll(async () => {
    dbServer = createServer((socket) => socket.end())
    await listen(dbServer, 0, '127.0.0.1')
    dbPort = (dbServer.address() as { port: number }).port
    otherServer = createServer((socket) => socket.end())
    await listen(otherServer, 0, '127.0.0.1')
    otherPort = (otherServer.address() as { port: number }).port
    unixDir = await mkdtemp(join(tmpdir(), 'a08fix-unix-'))
    unixServer = createServer((socket) => socket.end())
    await listen(unixServer, join(unixDir, '.s.PGSQL.5432'))
    outsideDir = await mkdtemp(join(tmpdir(), 'a08fix-unix-out-'))
    outsideUnixServer = createServer((socket) => socket.end())
    await listen(outsideUnixServer, join(outsideDir, 'other.sock'))

    bound = await makeNetHarness({
      'example.workshops': {
        endpoints: [`tcp://127.0.0.1:${dbPort}`, `unix://${unixDir}`],
        env: { FIXTURE_DB_PORT: String(dbPort) },
      },
    })
    bound.service.install('example.workshops')
    const enabled = await bound.service.enable('example.workshops')
    expect(enabled.state).toBe('enabled')
    bound.service.install('example.other')
    const otherEnabled = await bound.service.enable('example.other')
    expect(otherEnabled.state).toBe('enabled')

    unbound = await makeNetHarness(undefined)
    unbound.service.install('example.workshops')
    const unboundEnabled = await unbound.service.enable('example.workshops')
    expect(unboundEnabled.state).toBe('enabled')
  }, 90_000)

  afterAll(async () => {
    await bound?.runtime.shutdown()
    await unbound?.runtime.shutdown()
    dbServer?.close()
    otherServer?.close()
    unixServer?.close()
    outsideUnixServer?.close()
    if (bound) await rm(bound.root, { recursive: true, force: true })
    if (unbound) await rm(unbound.root, { recursive: true, force: true })
    if (unixDir) await rm(unixDir, { recursive: true, force: true })
    if (outsideDir) await rm(outsideDir, { recursive: true, force: true })
  })

  it('reaches its deployment-bound TCP endpoint through the real bootstrap', async () => {
    const response = await probe(bound, 'example.workshops', 'meta.net', { port: dbPort })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'connected' })
  })

  it('reaches a unix endpoint under its bound directory (the PostgreSQL socket shape)', async () => {
    const response = await probe(bound, 'example.workshops', 'meta.net', {
      path: join(unixDir, '.s.PGSQL.5432'),
    })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'connected' })
  })

  it('is still refused at an unbound TCP endpoint', async () => {
    const response = await probe(bound, 'example.workshops', 'meta.net', { port: otherPort })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'denied', code: 'ERR_ACCESS_DENIED' })
  })

  it('is still refused at a unix socket outside the bound directory', async () => {
    const response = await probe(bound, 'example.workshops', 'meta.net', {
      path: join(outsideDir, 'other.sock'),
    })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'denied', code: 'ERR_ACCESS_DENIED' })
  })

  it('carries the binding env — and only the binding env — into the worker', async () => {
    const response = await probe(bound, 'example.workshops', 'meta.env', {})
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({
      fixtureDbPort: String(dbPort),
      egress: 'bound',
      databaseUrl: 'absent',
    })
  })

  it('gives a package with no policy binding nothing, in the same deployment', async () => {
    const response = await probe(bound, 'example.other', 'meta.net', { port: dbPort })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'denied', code: 'ERR_ACCESS_DENIED' })
    const env = await probe(bound, 'example.other', 'meta.env', {})
    expect(env.result).toMatchObject({ egress: 'denied', fixtureDbPort: null })
  })

  it('gives the same package nothing when the deployment binds nothing for it', async () => {
    const response = await probe(unbound, 'example.workshops', 'meta.net', { port: dbPort })
    expect(response.status).toBe('accepted')
    expect(response.result).toMatchObject({ result: 'denied', code: 'ERR_ACCESS_DENIED' })
  })
})

/* ------------------------------------------------------------------ */
/* Descriptor declarations (items 3 + 4 validation surface)           */
/* ------------------------------------------------------------------ */

const FLOW_PLUGIN = 'example.flowtools'

const flowManifest = () => manifestFor(FLOW_PLUGIN, '0.1.0')
const flowCommands: ExtensionDescriptorV1['commands'] = [
  { id: 'flow.ping', kind: 'read', grants: ['flow.ping'], idempotency: 'none' },
  { id: 'flow.note', kind: 'command', grants: ['flow.note'], idempotency: 'supported' },
  { id: 'flow.guarded', kind: 'command', grants: ['flow.guarded'], idempotency: 'supported' },
]
const flowWorkflows: ExtensionDescriptorV1['workflows'] = [
  {
    id: 'example.flowtools.ping-on-event',
    label: 'Ping on event',
    trigger: { kind: 'event', event: 'flowtools.pinged' },
    action: { kind: 'tool', tool: 'flowtools.ping' },
    grants: ['flow.ping'],
    inputFields: [{ name: 'note', type: 'text', maxLength: 200 }],
    quotaPerMinute: 60,
    timeoutMs: 5_000,
    retry: { maxAttempts: 3, backoffMs: 1_000 },
    notifyOnComplete: true,
  },
  {
    id: 'example.flowtools.note-on-command',
    label: 'Note on command',
    trigger: { kind: 'manual' },
    action: { kind: 'command', command: 'flow.note' },
    grants: ['flow.note'],
    inputFields: [{ name: 'note', type: 'text', required: true, maxLength: 200 }],
    quotaPerMinute: 60,
    timeoutMs: 5_000,
    retry: { maxAttempts: 3, backoffMs: 1_000 },
    notifyOnComplete: false,
  },
  {
    id: 'example.flowtools.guarded-on-manual',
    label: 'Guarded tool on manual fire',
    trigger: { kind: 'manual' },
    action: { kind: 'tool', tool: 'flowtools.guarded' },
    grants: ['flow.guarded'],
    inputFields: [],
    quotaPerMinute: 60,
    timeoutMs: 5_000,
    retry: { maxAttempts: 3, backoffMs: 1_000 },
    notifyOnComplete: false,
  },
]
const flowTools: ExtensionDescriptorV1['tools'] = [
  {
    name: 'flowtools.ping',
    version: 1,
    input: { note: 'string?' },
    output: { pong: 'string' },
    permission: 'flow.ping',
    dataSensitivity: 'member',
    rateLimit: '600/min',
    idempotency: 'none',
    approval: 'never',
    timeoutMs: 30_000,
    audit: 'required',
    rollback: 'none',
    command: 'flow.ping',
  },
  {
    name: 'flowtools.guarded',
    version: 1,
    input: {},
    output: { guarded: 'boolean' },
    permission: 'flow.guarded',
    dataSensitivity: 'member',
    rateLimit: '600/min',
    idempotency: 'supported',
    approval: 'always',
    timeoutMs: 30_000,
    audit: 'required',
    rollback: 'none',
    command: 'flow.guarded',
  },
]
const flowDescriptor = (extras: Partial<ExtensionDescriptorV1> = {}): ExtensionDescriptorV1 =>
  descriptorFor(flowManifest(), flowCommands, {
    workflows: flowWorkflows,
    tools: flowTools,
    ...extras,
  })

describe('EXTENSION-PRO A08-fix — descriptor declarations validate', () => {
  const codes = (descriptor: ExtensionDescriptorV1) =>
    validateExtensionDescriptorV1(descriptor).issues.map((entry) => entry.code)

  it('accepts a descriptor declaring workflow bindings and agent tools', () => {
    expect(validateExtensionDescriptorV1(flowDescriptor()).ok).toBe(true)
    expect(DESCRIPTOR_SCHEMA_V1.properties).toHaveProperty('workflows')
    expect(DESCRIPTOR_SCHEMA_V1.properties).toHaveProperty('tools')
  })

  it('rejects a binding whose command action is not declared', () => {
    const descriptor = flowDescriptor({
      workflows: [
        {
          ...flowWorkflows[1]!,
          id: 'example.flowtools.broken',
          action: { kind: 'command', command: 'flow.missing' },
        },
      ],
    })
    expect(codes(descriptor)).toContain('descriptor.undeclared_command')
  })

  it('rejects the multi-segment binding name shape (the A08 grammar is <plugin>.<one segment>)', () => {
    const descriptor = flowDescriptor({
      workflows: [{ ...flowWorkflows[0]!, id: 'example.flowtools.workflow.ping-on-event' }],
    })
    expect(codes(descriptor)).toContain('descriptor.invalid_id')
  })

  it('rejects a binding requiring a grant the descriptor declares nowhere', () => {
    const descriptor = flowDescriptor({
      workflows: [{ ...flowWorkflows[0]!, id: 'example.flowtools.broken', grants: ['flow.nope'] }],
    })
    expect(codes(descriptor)).toContain('descriptor.undeclared_grant')
  })

  it('rejects a tool whose permission is not among its dispatch command grants', () => {
    const descriptor = flowDescriptor({
      tools: [{ ...flowTools[0]!, permission: 'flow.note' }],
    })
    expect(codes(descriptor)).toContain('descriptor.undeclared_grant')
  })

  it('rejects a tool dispatching through an undeclared command', () => {
    const descriptor = flowDescriptor({
      tools: [{ ...flowTools[0]!, command: 'flow.missing' }],
    })
    expect(codes(descriptor)).toContain('descriptor.undeclared_command')
  })

  it('still rejects unknown fields inside a binding declaration', () => {
    const descriptor = flowDescriptor({
      workflows: [{ ...flowWorkflows[0]!, id: 'example.flowtools.broken', extra: true } as never],
    })
    expect(codes(descriptor)).toContain('descriptor.malformed')
  })
})

/* ------------------------------------------------------------------ */
/* Items 3 + 4: package bindings and tools, end to end                */
/* ------------------------------------------------------------------ */

const flowEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

const calls = { ping: 0, note: 0, guarded: 0 }
export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.flowtools.ping', 'flow.ping', async (input, context) => {
      calls.ping += 1
      return { pong: typeof input.note === 'string' ? input.note : 'pong', site: context.site, calls: calls.ping }
    }),
    tool('example.flowtools.note', 'flow.note', async (input) => {
      calls.note += 1
      return { noted: calls.note, note: typeof input.note === 'string' ? input.note : null }
    }),
    tool('example.flowtools.guarded', 'flow.guarded', async () => {
      calls.guarded += 1
      return { guarded: true, calls: calls.guarded }
    }),
  ],
})
export const manifest = extension.manifest
`

describe('EXTENSION-PRO A08-fix — package workflow bindings and agent tools', () => {
  let root = ''
  let runtime: PackageRuntime
  let service: ExtensionLifecycleService
  let gateway: ExtensionActionGateway
  let descriptor: ExtensionDescriptorV1
  let workflows: ExtensionWorkflowService
  let notifications: InMemoryWorkflowNotificationSink
  let toolRuntime: AgentToolRuntime

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a08fix-flow-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    await mkdir(stagingDir, { recursive: true })
    const staged = await stagePair(stagingDir, flowDescriptor(), flowEntry(flowManifest()))
    descriptor = staged.descriptor
    // A dormant package: declared binding, never enabled.
    await stagePair(
      stagingDir,
      descriptorFor(manifestFor('example.dormant', '0.1.0'), [], {
        workflows: [
          {
            id: 'example.dormant.never',
            label: 'Never enabled',
            trigger: { kind: 'manual' },
            action: { kind: 'notification' },
            grants: [],
            inputFields: [],
            quotaPerMinute: 10,
            timeoutMs: 1_000,
            retry: { maxAttempts: 1, backoffMs: 0 },
            notifyOnComplete: false,
          },
        ],
      }),
      netEntry(manifestFor('example.dormant', '0.1.0')),
    )
    const policy: ExtensionDeploymentPolicy = {
      stagingDir,
      runtimeDir,
      pinnedPublishers: [PUBLISHER],
      worker: { readTimeoutMs: 3000, commandTimeoutMs: 3000, handshakeTimeoutMs: 8000 },
    }
    runtime = new PackageRuntime(policy)
    service = new ExtensionLifecycleService(
      {
        coreVersion: '0.1.0',
        schemaVersion: '1.0.0',
        grantedPermissions: CATALOGUE,
        grantCatalogue: CATALOGUE,
      },
      new InMemoryExtensionRecordStore(),
    )
    runtime.registerInto(service)
    gateway = new ExtensionActionGateway({ service, runtime })

    const registration = registerPackageWorkflowBindings(descriptor)
    expect(registration.skipped).toEqual([])
    expect(registration.registered).toEqual([
      'example.flowtools.ping-on-event',
      'example.flowtools.note-on-command',
      'example.flowtools.guarded-on-manual',
    ])
    const dormant = runtime.descriptorFor('example.dormant')
    expect(dormant).not.toBeNull()
    expect(registerPackageWorkflowBindings(dormant!).skipped).toEqual([])

    service.install(FLOW_PLUGIN)
    const enabled = await service.enable(FLOW_PLUGIN)
    expect(enabled.state).toBe('enabled')

    toolRuntime = new AgentToolRuntime({})
    for (const tool of packageAgentTools(descriptor, gateway)) toolRuntime.registerTool(tool)

    notifications = new InMemoryWorkflowNotificationSink()
    workflows = new ExtensionWorkflowService({
      lifecycle: service,
      // The production composition path: the shared registry the
      // package bindings were registered into (workflow-service.ts
      // reads it the same way).
      bindings: () => new Map(workflowBindings()),
      subscriptions: new InMemoryWorkflowSubscriptionStore(),
      runs: new InMemoryWorkflowRunStore(),
      tools: toolRuntime,
      commands: gateway,
      commandDescriptors: () => new Map([[FLOW_PLUGIN, descriptor]]),
      notifications,
      audit: new InMemoryWorkflowAuditSink(),
      queue: new InMemoryWorkflowQueue(),
      events: new InMemoryWorkflowEventSink(),
    })
  }, 90_000)

  afterAll(async () => {
    await runtime?.shutdown()
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('materializes the declared bindings in the host shape', () => {
    const bindings = packageWorkflowBindings(descriptor)
    expect(bindings.map((binding) => binding.id)).toEqual([
      'example.flowtools.ping-on-event',
      'example.flowtools.note-on-command',
      'example.flowtools.guarded-on-manual',
    ])
    expect(bindings[0]).toMatchObject({ plugin: FLOW_PLUGIN, trigger: { kind: 'event' } })
  })

  it('lists the package bindings through the service, with plugin state', () => {
    const listed = workflows.listBindings()
    const ping = listed.find((entry) => entry.binding.id === 'example.flowtools.ping-on-event')
    expect(ping?.pluginState).toBe('enabled')
    // The dormant package's binding is listed too — declaration is
    // not enablement; its state is reported, and subscribing refuses.
    const dormant = listed.find((entry) => entry.binding.id === 'example.dormant.never')
    expect(dormant?.pluginState).toBe('compatible')
  })

  it('refuses to subscribe a binding whose plugin is not enabled', async () => {
    await expect(
      workflows.subscribe({
        bindingId: 'example.dormant.never',
        siteId: 'site-a',
        actorId: 'test-operator',
      }),
    ).rejects.toMatchObject({ code: 'workflow.plugin_not_enabled' })
  })

  it('runs a package event binding end to end: trigger → run → tool action → notification', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.ping-on-event',
      siteId: 'site-a',
      approvedGrants: ['flow.ping'],
      actorId: 'test-operator',
    })
    const fired = await workflows.fireEvent({
      event: 'flowtools.pinged',
      siteId: 'site-a',
      input: { note: 'hello pg' },
      idempotencyKey: 'a08fix-evt-1',
    })
    expect(fired).toHaveLength(1)
    const done = await workflows.executeRun(fired[0]!.id)
    expect(done.status).toBe('completed')
    expect(done.output).toMatchObject({ pong: 'hello pg', site: 'site-a' })
    expect(done.activityEventId).toBeTruthy()
    expect(notifications.entries).toHaveLength(1)
    expect(notifications.entries[0]).toMatchObject({ bindingId: 'example.flowtools.ping-on-event' })
  })

  it('runs a package command binding through the gateway', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.note-on-command',
      siteId: 'site-a',
      approvedGrants: ['flow.note'],
      actorId: 'test-operator',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: { note: 'first note' },
      idempotencyKey: 'a08fix-note-1',
      actorId: 'test-operator',
    })
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(JSON.stringify(done.output)).toContain('"noted":1')
  })

  it('mounts the package tools in the agent runtime — callable, with the approval gate intact', async () => {
    expect(toolRuntime.hasTool('flowtools.ping')).toBe(true)
    expect(toolRuntime.hasTool('flowtools.guarded')).toBe(true)
    expect(toolRuntime.toolManifest('flowtools.guarded')?.approval).toBe('always')

    const runBase = {
      id: 'agent-run-1',
      agentId: 'a08fix-test',
      status: 'running' as const,
      toolCalls: [],
    }
    const pinged = await toolRuntime.invoke(
      runBase,
      'flowtools.ping',
      { note: 'direct' },
      ['flow.ping'],
      {
        context: {
          plugin: FLOW_PLUGIN,
          site: 'site-a',
          actor: { id: 'user-9', grants: ['flow.ping'] },
          action: 'flowtools.ping',
          requestId: 'agent-req-1',
        },
      },
    )
    expect(pinged.run.status).toBe('completed')
    expect(pinged.run.toolCalls.at(-1)?.output).toMatchObject({ pong: 'direct' })

    // Approval-always: parks without a recorded approval, and the
    // worker does not run the tool (guarded count stays at zero).
    const parked = await toolRuntime.invoke(
      { ...runBase, id: 'agent-run-2' },
      'flowtools.guarded',
      {},
      ['flow.guarded'],
      {
        context: {
          plugin: FLOW_PLUGIN,
          site: 'site-a',
          actor: { id: 'user-9', grants: ['flow.guarded'] },
          action: 'flowtools.guarded',
          requestId: 'agent-req-2',
        },
      },
    )
    expect(parked.run.status).toBe('awaiting-approval')
    expect(parked.approval?.status).toBe('pending')

    const approved = await toolRuntime.invoke(
      { ...runBase, id: 'agent-run-3' },
      'flowtools.guarded',
      {},
      ['flow.guarded'],
      {
        approved: true,
        context: {
          plugin: FLOW_PLUGIN,
          site: 'site-a',
          actor: { id: 'user-9', grants: ['flow.guarded'] },
          action: 'flowtools.guarded',
          requestId: 'agent-req-3',
        },
      },
    )
    expect(approved.run.status).toBe('completed')
    expect(approved.run.toolCalls.at(-1)?.output).toMatchObject({ guarded: true, calls: 1 })
  })

  it('parks a sensitive package-tool workflow run until a recorded approval releases it', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.guarded-on-manual',
      siteId: 'site-a',
      approvedGrants: ['flow.guarded'],
      actorId: 'test-operator',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: {},
      idempotencyKey: 'a08fix-guarded-1',
      actorId: 'test-operator',
    })
    const parked = await workflows.executeRun(run.id)
    expect(parked.status).toBe('awaiting-approval')
    const released = await workflows.approveRun(run.id, { by: 'test-operator' })
    expect(released.approvalStatus).toBe('approved')
    const done = await workflows.executeRun(run.id)
    expect(done.status).toBe('completed')
    expect(JSON.stringify(done.output)).toContain('"guarded":true')
  })

  it('cancels a queued package-binding run when the plugin is disabled before execution', async () => {
    const subscription = await workflows.subscribe({
      bindingId: 'example.flowtools.note-on-command',
      siteId: 'site-a',
      approvedGrants: ['flow.note'],
      actorId: 'test-operator',
    })
    const run = await workflows.fire({
      subscriptionId: subscription.id,
      input: { note: 'never runs' },
      idempotencyKey: 'a08fix-note-disabled',
      actorId: 'test-operator',
    })
    await service.disable(FLOW_PLUGIN)
    const after = await workflows.executeRun(run.id)
    expect(after.status).toBe('cancelled')
    expect(after.errorCode).toBe('workflow.plugin_not_enabled')
  })
})

/* ------------------------------------------------------------------ */
/* F-03: the readiness ruling, pinned                                 */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A08-fix — F-03 readiness keys on provides, never requires', () => {
  const commerceLifecycle = (key: string, manifestOverrides: Partial<ExtensionManifest>) => {
    const service = new ExtensionLifecycleService(
      { coreVersion: '0.1.0', schemaVersion: '1.0.0', grantedPermissions: [] },
      new InMemoryExtensionRecordStore(),
    )
    service.discover({
      manifest: manifestFor(key, '1.0.0', {
        family: 'trusted-plugin',
        ...manifestOverrides,
      }),
      source: 'local-deployment',
      trusted: true,
    })
    return service
  }

  const offerFor = (plugin: string): CommerceOffer => ({
    id: `${plugin}.intro-class`,
    plugin,
    label: 'Intro class',
    kind: 'one-time',
    entitlement: 'workshops.access',
    amountMinor: '2500',
    currency: 'USD',
    revision: 'class-1',
    published: true,
    checkoutCapability: 'payments.checkout.one_time',
  })

  const commerceService = (lifecycle: ExtensionLifecycleService) =>
    new ExtensionCommerceService({
      lifecycle,
      offers: () => commerceOffers(),
      facts: new InMemoryCommerceFactStore(),
      orders: new InMemoryCommerceOrderStore(),
      entitlements: new InMemoryCommerceEntitlementStore(),
      outbox: new InMemoryCommerceOutboxStore(),
      deliveries: new InMemoryCommerceDeliveryStore(),
      transport: new InMemoryCommerceTransport(),
      alerts: new InMemoryCommerceAlertSink(),
      audit: new InMemoryCommerceAuditSink(),
      now: () => new Date('2026-12-26T15:00:00.000Z'),
      createId: (prefix: string) => `${prefix}-a08fix`,
    })

  it('an enabled plugin declaring the capability only in requires is NOT ready', async () => {
    const lifecycle = commerceLifecycle('example.requiresonly', {
      provides: [],
      requires: ['payments.checkout.one_time'],
    })
    lifecycle.install('example.requiresonly')
    await lifecycle.enable('example.requiresonly')
    const offer = offerFor('example.requiresonly')
    registerCommerceOffer(offer)
    const readiness = commerceService(lifecycle).readinessFor(offer)
    expect(readiness.ready).toBe(false)
    expect(readiness.reason).toContain('does not expose payments.checkout.one_time')
  })

  it('an enabled plugin declaring the capability in provides IS ready', async () => {
    const lifecycle = commerceLifecycle('example.provides', {
      provides: ['payments.checkout.one_time'],
      requires: [],
    })
    lifecycle.install('example.provides')
    await lifecycle.enable('example.provides')
    const offer = offerFor('example.provides')
    registerCommerceOffer(offer)
    const readiness = commerceService(lifecycle).readinessFor(offer)
    expect(readiness).toEqual({ ready: true, reason: null })
  })
})
