import { createServer } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import {
  GRANT_CATALOGUE_V1,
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
  discoverStagedPackages,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'

/**
 * EXTENSION-PRO A04 — the real supervised process boundary.
 *
 * These tests stage real A03-shaped pairs (archive + digest-bound
 * descriptor) in a temp staging area, run real worker processes over a
 * restricted Unix socket, and drive them through the lifecycle service
 * and the action gateway. Nothing here is simulator evidence: plugin
 * code executes in the child process or the test fails.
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
  contributions: ExtensionDescriptorV1['contributions'] = [],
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
  contributions,
  propMigrations: [],
})

const stagePair = async (
  stagingDir: string,
  descriptor: ExtensionDescriptorV1,
  entrySource: string,
  options: { tamperArchive?: boolean; publisherKeyId?: string } = {},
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
  let repkg = serializeExtensionArchive(archive)
  if (options.tamperArchive) repkg = repkg.replace('"version":"0.1.0"', '"version":"0.1.9"')
  const bound: ExtensionDescriptorV1 = {
    ...descriptor,
    publisher: {
      keyId: options.publisherKeyId ?? PUBLISHER,
      digest: archive.integrity.archive,
    },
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

const workshopsEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

const calls = {}
const events = []
const reservations = new Map()
let sequence = 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
${toolHelper}
const counted = (name, permission, run) =>
  tool(name, permission, async (input, context) => {
    calls[permission] = (calls[permission] ?? 0) + 1
    return run(input, context)
  })

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  hooks: {
    onEvent: async (event) => {
      events.push({ id: event.event, kind: event.kind })
    },
  },
  tools: [
    counted('example.workshops.reserve', 'booking.reserve', async () => {
      sequence += 1
      const reservation = 'res-' + sequence
      reservations.set(reservation, 1)
      return { operation: 'op-' + sequence, reservation, revision: 1 }
    }),
    counted('example.workshops.availability', 'booking.availability', async () => ({
      seats: ${manifest.version === '0.2.0' ? '99' : '42'},
      reservations: reservations.size,
    })),
    counted('example.workshops.slow', 'meta.slow', async (input) => {
      await sleep(Number(input.ms ?? 250))
      return { slept: Number(input.ms ?? 250) }
    }),
    counted('example.workshops.hang', 'meta.hang', async () => {
      await new Promise(() => undefined)
      return {}
    }),
    counted('example.workshops.crash', 'meta.crash', async () => {
      setTimeout(() => process.exit(42), 25)
      await sleep(60)
      return {}
    }),
    counted('example.workshops.env', 'meta.env', async () => ({
      databaseUrl: process.env.DATABASE_URL ? 'present' : 'absent',
      payloadSecret: process.env.PAYLOAD_SECRET ? 'present' : 'absent',
      envKeys: Object.keys(process.env).sort(),
    })),
    counted('example.workshops.fsread', 'meta.fsread', async (input) => {
      try {
        const { readFile } = await import('node:fs/promises')
        const data = await readFile(String(input.path), 'utf8')
        return { result: 'ok', bytes: data.length }
      } catch (error) {
        return { result: 'denied', code: String(error?.code ?? 'error') }
      }
    }),
    counted('example.workshops.net', 'meta.net', async (input) => {
      try {
        const { createConnection } = await import('node:net')
        return await new Promise((resolve) => {
          const socket = createConnection(Number(input.port), String(input.host ?? '127.0.0.1'))
          socket.on('connect', () => { socket.destroy(); resolve({ result: 'connected' }) })
          socket.on('error', (error) => resolve({ result: 'error', code: String(error?.code ?? 'error') }))
          setTimeout(() => { socket.destroy(); resolve({ result: 'timeout' }) }, 700)
        })
      } catch (error) {
        return { result: 'denied', code: String(error?.code ?? 'error') }
      }
    }),
    counted('example.workshops.calls', 'meta.calls', async () => ({ calls })),
    counted('example.workshops.events', 'meta.events', async () => ({ events })),
  ],
})
export const manifest = extension.manifest
`

const recordsEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

const RECORDS = [
  { id: 'r1', site: 'site-a', title: 'Alpha' },
  { id: 'r2', site: 'site-b', title: 'Beta' },
  { id: 'r3', site: 'site-a', title: 'Gamma' },
]
${toolHelper}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.records.list', 'records.read', async (input, context) => ({
      items: RECORDS.filter((record) => record.site === context.site),
      nextCursor: null,
    })),
    tool('example.records.get', 'records.read', async (input, context) => {
      const found = RECORDS.find(
        (record) => record.id === String(input.id) && record.site === context.site,
      )
      return found ? { found: true, item: found } : { found: false }
    }),
    tool('example.records.export', 'data.export', async (input, context) => ({
      exported: RECORDS.filter((record) => record.site === context.site).length,
    })),
    tool('example.records.purge', 'data.delete', async () => ({ purged: 0 })),
  ],
})
export const manifest = extension.manifest
`

const workshopsManifest = (version: string) => manifestFor('example.workshops', version)
const workshopsDescriptor = (version: string) =>
  descriptorFor(workshopsManifest(version), [
    {
      id: 'booking.reserve',
      kind: 'command',
      grants: ['booking.reserve'],
      idempotency: 'required',
    },
    { id: 'booking.availability', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.slow', kind: 'command', grants: [], idempotency: 'required' },
    { id: 'meta.hang', kind: 'command', grants: [], idempotency: 'none' },
    { id: 'meta.crash', kind: 'command', grants: [], idempotency: 'none' },
    { id: 'meta.env', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.fsread', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.net', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.calls', kind: 'read', grants: [], idempotency: 'none' },
    { id: 'meta.events', kind: 'read', grants: [], idempotency: 'none' },
  ])

const recordsManifest = () =>
  manifestFor('example.records', '0.1.0', { permissions: ['data.export'] })
const recordsDescriptor = () =>
  descriptorFor(recordsManifest(), [
    { id: 'records.list', kind: 'read', grants: ['records.read'], idempotency: 'none' },
    { id: 'records.get', kind: 'read', grants: ['records.read'], idempotency: 'none' },
    { id: 'records.export', kind: 'command', grants: ['data.export'], idempotency: 'required' },
    { id: 'records.purge', kind: 'command', grants: ['data.delete'], idempotency: 'required' },
  ])

type Harness = {
  root: string
  stagingDir: string
  runtimeDir: string
  policy: ExtensionDeploymentPolicy
  runtime: PackageRuntime
  service: ExtensionLifecycleService
  gateway: ExtensionActionGateway
}

const makeHarness = async (
  workerOverrides: ExtensionDeploymentPolicy['worker'] = {},
): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), 'a04-'))
  const stagingDir = join(root, 'staging')
  const runtimeDir = join(root, 'runtime')
  await mkdir(stagingDir, { recursive: true })
  await stagePair(
    stagingDir,
    workshopsDescriptor('0.1.0'),
    workshopsEntry(workshopsManifest('0.1.0')),
  )
  await stagePair(stagingDir, recordsDescriptor(), recordsEntry(recordsManifest()))
  const policy: ExtensionDeploymentPolicy = {
    stagingDir,
    runtimeDir,
    pinnedPublishers: [PUBLISHER],
    worker: {
      readTimeoutMs: 1500,
      commandTimeoutMs: 1500,
      handshakeTimeoutMs: 8000,
      ...workerOverrides,
    },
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
  return { root, stagingDir, runtimeDir, policy, runtime, service, gateway }
}

const actor = {
  id: 'user-9',
  grants: ['booking.reserve', 'records.read', 'data.export', 'data.delete'],
}

describe('EXTENSION-PRO A04 — deployment discovery', () => {
  it('discovers verified staged pairs and rejects tampered or unpinned ones', async () => {
    const root = await mkdtemp(join(tmpdir(), 'a04-discovery-'))
    const stagingDir = join(root, 'staging')
    await mkdir(stagingDir, { recursive: true })
    await stagePair(
      stagingDir,
      workshopsDescriptor('0.1.0'),
      workshopsEntry(workshopsManifest('0.1.0')),
    )
    await stagePair(stagingDir, recordsDescriptor(), recordsEntry(recordsManifest()), {
      tamperArchive: true,
    })
    const policy: ExtensionDeploymentPolicy = {
      stagingDir,
      runtimeDir: join(root, 'runtime'),
      pinnedPublishers: [PUBLISHER],
    }
    const discovery = discoverStagedPackages(policy)
    expect(discovery.packages.map((entry) => entry.descriptor.plugin)).toEqual([
      'example.workshops',
    ])
    expect(
      discovery.diagnostics.some(
        (entry) => entry.plugin === 'example.records' && /digest|integrity/i.test(entry.message),
      ),
    ).toBe(true)

    const unpinned = discoverStagedPackages({ ...policy, pinnedPublishers: ['someone-else'] })
    expect(unpinned.packages).toEqual([])
    expect(unpinned.diagnostics.some((entry) => /publisher/i.test(entry.message))).toBe(true)
    await rm(root, { recursive: true, force: true })
  })

  it('survives a garbage staging area without throwing (startup independence)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'a04-garbage-'))
    const stagingDir = join(root, 'staging')
    await mkdir(join(stagingDir, 'broken'), { recursive: true })
    await writeFile(join(stagingDir, 'broken', 'descriptor.json'), '{not json')
    const discovery = discoverStagedPackages({
      stagingDir,
      runtimeDir: join(root, 'runtime'),
      pinnedPublishers: [PUBLISHER],
    })
    expect(discovery.packages).toEqual([])
    expect(discovery.diagnostics.length).toBeGreaterThan(0)
    const missing = discoverStagedPackages({
      stagingDir: join(root, 'does-not-exist'),
      runtimeDir: join(root, 'runtime'),
      pinnedPublishers: [PUBLISHER],
    })
    expect(missing.packages).toEqual([])
    await rm(root, { recursive: true, force: true })
  })
})

describe('EXTENSION-PRO A04 — supervised process boundary', () => {
  let harness: Harness

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgresql://cms:cms-secret@db.internal:5432/cms'
    process.env.PAYLOAD_SECRET = 'host-secret-that-must-never-cross'
    harness = await makeHarness()
    harness.service.install('example.workshops')
    const enabled = await harness.service.enable('example.workshops')
    expect(enabled.state).toBe('enabled')
    // records needs its data.export request reviewed before activation.
    harness.service.reviewPermissions('example.records', ['data.export'], 'a04-operator')
    harness.service.install('example.records')
    const recordsEnabled = await harness.service.enable('example.records')
    expect(recordsEnabled.state).toBe('enabled')
  }, 60_000)

  afterAll(async () => {
    await harness.runtime.shutdown()
    await rm(harness.root, { recursive: true, force: true })
    delete process.env.DATABASE_URL
    delete process.env.PAYLOAD_SECRET
  })

  const invoke = (
    action: string,
    body: Record<string, unknown> = {},
    overrides: Partial<{ plugin: string; site: string; key: string }> & {
      actor?: { id: string; grants: readonly string[] }
    } = {},
  ) =>
    harness.gateway.invoke({
      plugin: overrides.plugin ?? 'example.workshops',
      action,
      site: overrides.site ?? 'site-a',
      actor: overrides.actor ?? actor,
      body,
      key: overrides.key,
    })

  it('runs a declared command in the worker and returns its committed result', async () => {
    const response = await invoke(
      'booking.reserve',
      {
        order: 'order-42',
        orderLine: 'item-1',
        offerRevision: 'class-1',
      },
      { key: 'order-42/item-1/create' },
    )
    expect(response.status).toBe('accepted')
    expect(response.operation).toBe('op-1')
    expect(response.reservation).toBe('res-1')
    expect(response.revision).toBe(1)

    const availability = await invoke('booking.availability')
    expect(availability.status).toBe('accepted')
    expect((availability.result as { seats: number }).seats).toBe(42)
  })

  it('denies undeclared actions and ungranted actors at the host gate, without dispatch', async () => {
    const callsBefore = ((await invoke('meta.calls')).result as { calls: Record<string, number> })
      .calls
    const undeclared = await invoke('booking.steal', {}, { key: 'steal-1' })
    expect(undeclared.status).toBe('invalid')
    const ungranted = await invoke(
      'booking.reserve',
      { order: 'order-99' },
      { key: 'order-99/item-1/create', actor: { id: 'user-2', grants: [] } },
    )
    expect(ungranted.status).toBe('forbidden')
    const callsAfter = ((await invoke('meta.calls')).result as { calls: Record<string, number> })
      .calls
    expect(callsAfter['booking.reserve']).toBe(callsBefore['booking.reserve'])
  })

  it('enforces the approval intersection: a catalogue grant the plugin was never granted stays forbidden', async () => {
    // records.purge requires data.delete; the plugin requested (and was
    // granted) only data.export. The actor holds data.delete — still denied.
    const denied = await invoke('records.purge', {}, { plugin: 'example.records', key: 'purge-1' })
    expect(denied.status).toBe('forbidden')
    const allowed = await invoke(
      'records.export',
      {},
      { plugin: 'example.records', key: 'export-1' },
    )
    expect(allowed.status).toBe('accepted')
    expect((allowed.result as { exported: number }).exported).toBe(2)
  })

  it('scopes reads to the host-resolved site and hides other tenants\u2019 records', async () => {
    const listA = await invoke('records.list', {}, { plugin: 'example.records', site: 'site-a' })
    const itemsA = (listA.result as { items: { id: string }[] }).items
    expect(itemsA.map((item) => item.id)).toEqual(['r1', 'r3'])
    const listB = await invoke('records.list', {}, { plugin: 'example.records', site: 'site-b' })
    expect((listB.result as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([
      'r2',
    ])
    const cross = await invoke(
      'records.get',
      { id: 'r2' },
      { plugin: 'example.records', site: 'site-a' },
    )
    expect((cross.result as { found: boolean }).found).toBe(false)
  })

  it('replays the same key + intent as the original operation and conflicts on changed intent', async () => {
    const first = await invoke(
      'booking.reserve',
      { order: 'order-7', orderLine: 'item-1' },
      { key: 'order-7/item-1/create' },
    )
    expect(first.status).toBe('accepted')
    const replay = await invoke(
      'booking.reserve',
      { order: 'order-7', orderLine: 'item-1' },
      { key: 'order-7/item-1/create' },
    )
    expect(replay.status).toBe('accepted')
    expect(replay.operation).toBe(first.operation)
    const conflict = await invoke(
      'booking.reserve',
      { order: 'order-7', orderLine: 'item-2' },
      { key: 'order-7/item-1/create' },
    )
    expect(conflict.status).toBe('conflict')
  })

  it('never gives the worker the CMS database credentials or host secrets', async () => {
    const probe = await invoke('meta.env')
    const result = probe.result as {
      databaseUrl: string
      payloadSecret: string
      envKeys: string[]
    }
    expect(result.databaseUrl).toBe('absent')
    expect(result.payloadSecret).toBe('absent')
    expect(result.envKeys).not.toContain('DATABASE_URL')
    expect(result.envKeys).not.toContain('PAYLOAD_SECRET')
  })

  it('restricts the worker\u2019s OS access: no reads outside its package, no network egress', async () => {
    const outside = await invoke('meta.fsread', { path: '/etc/hostname' })
    expect((outside.result as { result: string }).result).toBe('denied')
    const inside = await invoke('meta.fsread', {
      path: join(harness.runtimeDir, 'example.workshops', 'current', 'descriptor.json'),
    })
    expect((inside.result as { result: string }).result).toBe('ok')

    const server = createServer(() => undefined)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    try {
      const net = await invoke('meta.net', { port, host: '127.0.0.1' })
      expect((net.result as { result: string }).result).not.toBe('connected')
    } finally {
      server.close()
    }
  })

  it('delivers events with dedupe: the same (site, event) is handled once', async () => {
    const event = {
      v: 1 as const,
      event: 'evt-1',
      site: 'site-a',
      kind: 'entitlement.changed',
      aggregate: 'order-42',
      revision: 3,
      body: { line: 'item-1', state: 'active' },
    }
    const first = await harness.gateway.deliverEvent('example.workshops', event)
    expect(first).toEqual({ delivered: true, duplicate: false })
    const second = await harness.gateway.deliverEvent('example.workshops', event)
    expect(second).toEqual({ delivered: true, duplicate: true })
    const log = await invoke('meta.events')
    const events = (log.result as { events: { id: string }[] }).events
    expect(events.filter((entry) => entry.id === 'evt-1')).toHaveLength(1)
  })

  it('survives a worker crash: the in-flight call fails, the next call reconnects, other plugins are unaffected', async () => {
    const crashed = await invoke('meta.crash', {}, { key: 'crash-1' })
    expect(crashed.status).toBe('unavailable')
    // Unrelated work survives while workshops is down.
    const records = await invoke('records.list', {}, { plugin: 'example.records', site: 'site-a' })
    expect(records.status).toBe('accepted')
    // Reconnect: the supervisor relaunches and re-handshakes.
    const after = await invoke('booking.availability')
    expect(after.status).toBe('accepted')
    expect((after.result as { seats: number }).seats).toBe(42)
  })

  it('disconnect mid-command: no commit is recorded and the retry dispatches fresh', async () => {
    const pending = invoke('meta.slow', { ms: 600 }, { key: 'slow-disconnect' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    await harness.runtime.restartWorker('example.workshops')
    const interrupted = await pending
    expect(interrupted.status).toBe('unavailable')
    const retry = await invoke('meta.slow', { ms: 10 }, { key: 'slow-disconnect' })
    expect(retry.status).toBe('accepted')
    const calls = ((await invoke('meta.calls')).result as { calls: Record<string, number> }).calls
    // The counter lives in the worker process, and the restart
    // replaced it: exactly 1 in the new worker proves the retry was
    // dispatched and executed fresh — a journal replay would have
    // returned the original response without executing (0), and a
    // wrongly-committed first attempt would have made this different
    // intent a `conflict`, not an acceptance.
    expect(calls['meta.slow']).toBe(1)
  })

  it('a stale worker cannot commit: a generation change during execution discards the result', async () => {
    const pending = invoke('meta.slow', { ms: 500 }, { key: 'slow-fenced' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    // A fresh recorded review commits a new record generation while the
    // command is in flight; the in-flight result must not commit over it.
    harness.service.reviewPermissions('example.workshops', [], 'a04-operator')
    const fenced = await pending
    expect(fenced.status).toBe('unavailable')
    const retry = await invoke('meta.slow', { ms: 10 }, { key: 'slow-fenced' })
    expect(retry.status).toBe('accepted')
  })

  it('rejects oversized invoke bodies at the host without dispatch', async () => {
    const callsBefore = ((await invoke('meta.calls')).result as { calls: Record<string, number> })
      .calls
    const huge = await invoke('booking.availability', { blob: 'x'.repeat(300_000) })
    expect(huge.status).toBe('invalid')
    const callsAfter = ((await invoke('meta.calls')).result as { calls: Record<string, number> })
      .calls
    expect(callsAfter['booking.availability']).toBe(callsBefore['booking.availability'])
  })

  it('refuses unauthenticated connections to the worker channel', async () => {
    const { connect } = await import('node:net')
    const socketPath = harness.runtime.sessionSocketPath('example.workshops')
    expect(socketPath).toBeTruthy()
    const outcome = await new Promise<string>((resolve) => {
      const socket = connect(socketPath!)
      let received = ''
      const timer = setTimeout(() => {
        socket.destroy()
        resolve(received.includes('auth-ok') ? 'authenticated' : 'no-auth-ok')
      }, 600)
      socket.on('connect', () => {
        socket.write(`${JSON.stringify({ type: 'auth', token: 'forged-token' })}\n`)
      })
      socket.on('data', (chunk) => {
        received += chunk.toString('utf8')
      })
      socket.on('close', () => {
        clearTimeout(timer)
        resolve(received.includes('auth-ok') ? 'authenticated' : 'closed-without-auth')
      })
      socket.on('error', () => {
        clearTimeout(timer)
        resolve('error')
      })
    })
    expect(outcome).not.toBe('authenticated')
    // The legitimate session is unaffected by the attack.
    const after = await invoke('booking.availability')
    expect(after.status).toBe('accepted')
  })
})

describe('EXTENSION-PRO A04 — limits, breaker and rollback', () => {
  it('bounds a hung worker by the command budget and recovers on the next call', async () => {
    const harness = await makeHarness({ commandTimeoutMs: 400 })
    try {
      harness.service.install('example.workshops')
      await harness.service.enable('example.workshops')
      const gateway = harness.gateway
      const hung = await gateway.invoke({
        plugin: 'example.workshops',
        action: 'meta.hang',
        site: 'site-a',
        actor,
        body: {},
      })
      expect(['retry_later', 'unavailable']).toContain(hung.status)
      const after = await gateway.invoke({
        plugin: 'example.workshops',
        action: 'booking.availability',
        site: 'site-a',
        actor,
        body: {},
      })
      expect(after.status).toBe('accepted')
    } finally {
      await harness.runtime.shutdown()
      await rm(harness.root, { recursive: true, force: true })
    }
  }, 30_000)

  it('opens the circuit breaker after repeated crashes and fails fast until cooldown', async () => {
    const harness = await makeHarness({
      breaker: { failureThreshold: 2, cooldownMs: 600 },
    })
    try {
      harness.service.install('example.workshops')
      await harness.service.enable('example.workshops')
      const call = (action: string, key?: string) =>
        harness.gateway.invoke({
          plugin: 'example.workshops',
          action,
          site: 'site-a',
          actor,
          body: {},
          key,
        })
      expect((await call('meta.crash', 'breaker-crash-1')).status).toBe('unavailable')
      expect((await call('meta.crash', 'breaker-crash-2')).status).toBe('unavailable')
      const fastFail = await call('booking.availability')
      expect(fastFail.status).toBe('unavailable')
      expect(fastFail.retryAfterSeconds).toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 800))
      const recovered = await call('booking.availability')
      expect(recovered.status).toBe('accepted')
    } finally {
      await harness.runtime.shutdown()
      await rm(harness.root, { recursive: true, force: true })
    }
  }, 30_000)

  it('rolls back atomically: staging a new release, activating it, then returning to the previous one', async () => {
    const harness = await makeHarness()
    try {
      harness.service.install('example.workshops')
      await harness.service.enable('example.workshops')
      const v1 = await harness.gateway.invoke({
        plugin: 'example.workshops',
        action: 'booking.availability',
        site: 'site-a',
        actor,
        body: {},
      })
      expect((v1.result as { seats: number }).seats).toBe(42)

      await stagePair(
        harness.stagingDir,
        workshopsDescriptor('0.2.0'),
        workshopsEntry(workshopsManifest('0.2.0')),
      )
      const staged = await harness.runtime.stageAndActivate('example.workshops')
      expect(staged.release).toBe('0.2.0')
      const v2 = await harness.gateway.invoke({
        plugin: 'example.workshops',
        action: 'booking.availability',
        site: 'site-a',
        actor,
        body: {},
      })
      expect((v2.result as { seats: number }).seats).toBe(99)

      const rolledBack = await harness.runtime.rollback('example.workshops')
      expect(rolledBack.release).toBe('0.1.0')
      const back = await harness.gateway.invoke({
        plugin: 'example.workshops',
        action: 'booking.availability',
        site: 'site-a',
        actor,
        body: {},
      })
      expect((back.result as { seats: number }).seats).toBe(42)
      const pointer = JSON.parse(
        await readFile(join(harness.runtimeDir, 'example.workshops', 'current.json'), 'utf8'),
      ) as { release: string }
      expect(pointer.release).toBe('0.1.0')
    } finally {
      await harness.runtime.shutdown()
      await rm(harness.root, { recursive: true, force: true })
    }
  }, 30_000)

  it('keeps CMS startup independent of a package whose entry crashes at import', async () => {
    const root = await mkdtemp(join(tmpdir(), 'a04-badpkg-'))
    const stagingDir = join(root, 'staging')
    await mkdir(stagingDir, { recursive: true })
    const badManifest = manifestFor('example.broken', '0.1.0')
    await stagePair(
      stagingDir,
      descriptorFor(badManifest, [
        { id: 'meta.env', kind: 'read', grants: [], idempotency: 'none' },
      ]),
      `throw new Error('this package explodes at import')\n`,
    )
    await stagePair(
      stagingDir,
      workshopsDescriptor('0.1.0'),
      workshopsEntry(workshopsManifest('0.1.0')),
    )
    const runtime = new PackageRuntime({
      stagingDir,
      runtimeDir: join(root, 'runtime'),
      pinnedPublishers: [PUBLISHER],
      worker: { handshakeTimeoutMs: 8000 },
    })
    const service = new ExtensionLifecycleService(
      {
        coreVersion: '0.1.0',
        schemaVersion: '1.0.0',
        grantedPermissions: CATALOGUE,
        grantCatalogue: CATALOGUE,
      },
      new InMemoryExtensionRecordStore(),
    )
    try {
      runtime.registerInto(service)
      service.install('example.broken')
      const broken = await service.enable('example.broken')
      expect(broken.state).not.toBe('enabled')
      service.install('example.workshops')
      const healthy = await service.enable('example.workshops')
      expect(healthy.state).toBe('enabled')
      const gateway = new ExtensionActionGateway({ service, runtime })
      const response = await gateway.invoke({
        plugin: 'example.workshops',
        action: 'booking.availability',
        site: 'site-a',
        actor,
        body: {},
      })
      expect(response.status).toBe('accepted')
    } finally {
      await runtime.shutdown()
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
