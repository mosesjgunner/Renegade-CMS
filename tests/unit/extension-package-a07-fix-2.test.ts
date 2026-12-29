import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import {
  composePackageRecordsChannel,
  InMemoryExtensionRecordsJournal,
  type PackageRecordsChannel,
} from '../../src/modules/extensions/package-records'
import {
  PackageRuntime,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'
import {
  ExtensionSurfaceService,
  InMemoryCustomRecordStore,
  InMemorySurfacePlacementStore,
} from '../../src/modules/extensions/surfaces'

/**
 * EXTENSION-PRO A07-fix-2 — the records channel's composition,
 * answering B06-rerun-3 finding F-11 (MEDIUM):
 *
 * A07-fix attached the records channel only inside the surfaces
 * composition (createPayloadSurfaceService and the integrations
 * route's surfaces branch). A records-backed invoke as a process's
 * first surfaces-touching request therefore failed closed — "no
 * records channel is attached… records are not served" — until a
 * surfaces request had run and the worker relaunched. B's proven
 * workaround was surfaces.list → restartWorker → invoke.
 *
 * The fix is one composition point: registration of the declared
 * record definitions and the channel attach are a single step
 * (`composePackageRecordsChannel`), and every composition that can
 * serve a records-backed tool runs it — the route's lifecycle
 * composition (invoke/enable), the surface service, the commerce
 * service (event path) and the workflow service (gateway
 * dispatch). The runtime half: an attach also rebinds sessions
 * that are already live, so a worker launched before the first
 * composition in its process is healed in place, no relaunch.
 *
 * These tests compose the way the invoke path composes — lifecycle
 * service + shared runtime + the composition point, then gateway
 * actions only; no surfaces composition anywhere — over real
 * worker processes on the real bootstrap (the A07-fix harness
 * pattern). The RG-shaped package is A07-fix's fixture package,
 * unchanged: its tools persist lists through `context.records`.
 */

const PUBLISHER = 'test-publisher'
const CATALOGUE = [
  'connections.manage',
  'content.read',
  'forms.submission.read',
  'extensions.review',
  'extensions.lifecycle',
  'data.export',
  'data.delete',
  'vault.reference',
  'network.egress',
]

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
/* The RG-shaped fixture package (A07-fix's, unchanged)                */
/* ------------------------------------------------------------------ */

const RG = 'example.reading-guide'
const RG_WRITE = 'reading-guide.list.write'
const RG_READ = 'reading-guide.list.read'

const rgCommands: ExtensionDescriptorV1['commands'] = [
  {
    id: 'reading-guide.list.create',
    kind: 'command',
    grants: [RG_WRITE],
    idempotency: 'supported',
  },
  {
    id: 'reading-guide.list.publish',
    kind: 'command',
    grants: [RG_WRITE],
    idempotency: 'supported',
  },
  { id: 'reading-guide.list.read', kind: 'read', grants: [RG_READ], idempotency: 'none' },
  { id: 'meta.pid', kind: 'read', grants: [], idempotency: 'none' },
]

const rgRecords: ExtensionDescriptorV1['records'] = [
  {
    name: 'reading-list',
    version: 1,
    fields: [
      { name: 'title', type: 'json', required: true },
      { name: 'status', type: 'select', required: true, options: ['draft', 'published'] },
      { name: 'entries', type: 'json' },
    ],
    grants: [RG_WRITE],
    readGrants: [RG_READ],
  },
  {
    name: 'event-log',
    version: 1,
    fields: [{ name: 'note', type: 'text', required: true }],
    grants: [],
    readGrants: [],
  },
]

const rgDescriptor = (version: string): ExtensionDescriptorV1 =>
  descriptorFor(manifestFor(RG, version), rgCommands, { records: rgRecords })

const rgEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

const guard = async (run) => {
  try {
    return await run()
  } catch (error) {
    return { status: 'invalid', code: error?.code ?? 'protocol.invalid' }
  }
}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.reading-guide.list.create', 'reading-guide.list.create', (input, context) =>
      guard(async () => {
        const saved = await context.records.put('reading-list', String(input.id), {
          title: input.title ?? {},
          status: 'draft',
          entries: input.entries ?? [],
        })
        return { status: 'draft', revision: saved.revision }
      }),
    ),
    tool('example.reading-guide.list.publish', 'reading-guide.list.publish', (input, context) =>
      guard(async () => {
        const existing = await context.records.get('reading-list', String(input.id))
        if (!existing) return { status: 'invalid', code: 'protocol.invalid' }
        const saved = await context.records.put(
          'reading-list',
          String(input.id),
          { ...existing.data, status: 'published' },
          { expectedRevision: existing.revision },
        )
        return { status: 'published', revision: saved.revision }
      }),
    ),
    tool('example.reading-guide.list.read', 'reading-guide.list.read', (input, context) =>
      guard(async () => {
        const found = await context.records.get('reading-list', String(input.id))
        if (!found || found.data.status !== 'published')
          return { status: 'invalid', code: 'protocol.invalid' }
        return {
          status: 'published',
          revision: found.revision,
          title: found.data.title,
          entries: found.data.entries,
        }
      }),
    ),
    tool('meta.pid', 'meta.pid', async () => ({ pid: process.pid })),
  ],
  hooks: {
    onEvent: async (message, context) => {
      await context.records.put('event-log', String(message.event), {
        note: String(message.kind),
      })
    },
  },
})
export const manifest = extension.manifest
`

const OTHER = 'example.other'
const otherDescriptor = (): ExtensionDescriptorV1 =>
  descriptorFor(
    manifestFor(OTHER, '0.1.0'),
    [{ id: 'other.peek', kind: 'read', grants: [], idempotency: 'none' }],
    {},
  )

/** A package that declares NO record definitions tries to read RG's kind. */
const otherEntry = (manifest: ExtensionManifest) => `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
${toolHelper}

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.other.peek', 'other.peek', async (input, context) => {
      try {
        const found = await context.records.get('reading-list', String(input.id))
        return { status: 'accepted', found: found !== null }
      } catch (error) {
        return { status: 'invalid', code: error?.code ?? 'protocol.invalid' }
      }
    }),
  ],
})
export const manifest = extension.manifest
`

/* ------------------------------------------------------------------ */
/* The harness: an invoke-path composition, nothing else               */
/* ------------------------------------------------------------------ */

type Harness = {
  root: string
  runtime: PackageRuntime
  service: ExtensionLifecycleService
  gateway: ExtensionActionGateway
  surfaces: ExtensionSurfaceService
  journal: InMemoryExtensionRecordsJournal
  channel: PackageRecordsChannel | null
  /** Run the one composition point now (the deferred-attach harness). */
  compose: () => PackageRecordsChannel
}

/**
 * Compose the way the invoke path composes after A07-fix-2: a
 * lifecycle service with the shared runtime registered into it,
 * then — when `composeFirst` — the single records composition point
 * over that same lifecycle service, all before any action runs.
 * The surface service exists only as the channel's execution target
 * (exactly as `composePayloadRecordsChannel` builds it inside the
 * composition); no surfaces action is ever served in these tests.
 * With `composeFirst: false` the composition point is deferred so a
 * test can attach it after workers have already launched.
 */
const makeHarness = async (options: { composeFirst?: boolean } = {}): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), 'a07fix2-worker-'))
  const stagingDir = join(root, 'staging')
  const runtimeDir = join(root, 'runtime')
  await mkdir(stagingDir, { recursive: true })
  const rgStaged = await stagePair(
    stagingDir,
    rgDescriptor('0.1.0'),
    rgEntry(manifestFor(RG, '0.1.0')),
  )
  const otherStaged = await stagePair(
    stagingDir,
    otherDescriptor(),
    otherEntry(manifestFor(OTHER, '0.1.0')),
  )
  const policy: ExtensionDeploymentPolicy = {
    stagingDir,
    runtimeDir,
    pinnedPublishers: [PUBLISHER],
    worker: { readTimeoutMs: 5_000, commandTimeoutMs: 5_000, handshakeTimeoutMs: 10_000 },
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
  const descriptors = new Map<string, ExtensionDescriptorV1>([
    [RG, rgStaged.descriptor],
    [OTHER, otherStaged.descriptor],
  ])
  const surfaces = new ExtensionSurfaceService({
    lifecycle: service,
    descriptors: () => descriptors,
    placements: new InMemorySurfacePlacementStore(),
    records: new InMemoryCustomRecordStore(),
  })
  const journal = new InMemoryExtensionRecordsJournal()
  let channel: PackageRecordsChannel | null = null
  const compose = () => {
    channel = composePackageRecordsChannel(runtime, {
      service,
      surfaces,
      descriptors: () => descriptors,
      journal,
    })
    return channel
  }
  if (options.composeFirst !== false) compose()
  const gateway = new ExtensionActionGateway({ service, runtime })
  service.install(RG)
  await service.enable(RG)
  service.install(OTHER)
  await service.enable(OTHER)
  return {
    root,
    runtime,
    service,
    gateway,
    surfaces,
    journal,
    get channel() {
      return channel
    },
    compose,
  }
}

const invoke = (
  harness: Harness,
  plugin: string,
  action: string,
  body: Record<string, unknown>,
  site = 'site-red',
  grants: readonly string[] = [RG_WRITE, RG_READ],
) =>
  harness.gateway.invoke({
    plugin,
    action,
    site,
    actor: { id: 'editor-red', grants: [...grants] },
    body,
  })

const LIST_BODY = {
  id: 'list-first-touch',
  title: { en: 'First Touch' },
  entries: [{ id: 'e1', ref: 'post-a', note: '', status: 'published', titles: { en: 'Post A' } }],
}

/* ------------------------------------------------------------------ */
/* B's exact scenario: the invoke is the first request                 */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A07-fix-2 — records invoke as the very first request (F-11)', () => {
  let harness: Harness

  beforeAll(async () => {
    harness = await makeHarness()
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('serves a records-backed invoke with no surfaces warm-up', async () => {
    // The first surfaces-touching request this process ever serves
    // is the records-backed invoke itself — B06-rerun-3's repro,
    // which answered 503 protocol.unavailable before the fix.
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.status).toBe('accepted')
    expect(created.result).toMatchObject({ status: 'draft', revision: 1 })

    const published = await invoke(harness, RG, 'reading-guide.list.publish', {
      id: 'list-first-touch',
    })
    expect(published.result).toMatchObject({ status: 'published', revision: 2 })

    const read = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-first-touch' })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
    expect((read.result as { entries: { id: string }[] }).entries.map((entry) => entry.id)).toEqual(
      ['e1'],
    )
  })

  it('journaled the first-touch operations as committed under their bound site', async () => {
    const committed = harness.journal.entries.filter(
      (entry) => entry.plugin === RG && entry.outcome === 'committed',
    )
    expect(committed.length).toBeGreaterThanOrEqual(3)
    expect(committed.every((entry) => entry.site === 'site-red')).toBe(true)
  })
})

describe('EXTENSION-PRO A07-fix-2 — event-path records write as the first touch', () => {
  let harness: Harness

  beforeAll(async () => {
    harness = await makeHarness()
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('writes through the channel when an event is the first records touch', async () => {
    // No invoke of any kind has run in this harness: the delivered
    // event is the first thing the worker ever serves, and its
    // onEvent hook writes through context.records.
    const delivered = await harness.gateway.deliverEvent(RG, {
      v: 1,
      event: 'evt-first',
      site: 'site-red',
      kind: 'reading-guide.list.published',
      aggregate: 'list-first-touch',
      revision: 1,
      body: {},
    })
    expect(delivered.delivered).toBe(true)
    const record = await harness.surfaces.getRecord(RG, 'event-log', 'site-red', 'evt-first')
    expect(record?.data).toEqual({ note: 'reading-guide.list.published' })
    expect(
      harness.journal.entries.some(
        (entry) => entry.definition === 'event-log' && entry.actorId === `plugin:${RG}`,
      ),
    ).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* Attach after launch: the live session is healed, not relaunched     */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A07-fix-2 — a composition attaching late heals live sessions', () => {
  let harness: Harness
  let pidBefore = 0

  beforeAll(async () => {
    harness = await makeHarness({ composeFirst: false })
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('fails closed while no composition has attached a channel', async () => {
    // The pre-fix steady state, kept as the control: with no
    // composition at all the channel is absent and records calls
    // answer records.store_unavailable — never an empty success.
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.result).toMatchObject({
      status: 'invalid',
      code: 'records.store_unavailable',
    })
    const pid = await invoke(harness, RG, 'meta.pid', {})
    pidBefore = (pid.result as { pid: number }).pid
    expect(pidBefore).toBeGreaterThan(0)
  })

  it('serves records on the same live session once a composition attaches', async () => {
    // B's workaround needed restartWorker here. The attach rebinds
    // the live session's handler, so the very next invoke succeeds
    // in the same worker process.
    harness.compose()
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.status).toBe('accepted')
    expect(created.result).toMatchObject({ status: 'draft', revision: 1 })

    const pid = await invoke(harness, RG, 'meta.pid', {})
    expect((pid.result as { pid: number }).pid).toBe(pidBefore)
  })
})

/* ------------------------------------------------------------------ */
/* Refusals hold as first touch                                        */
/* ------------------------------------------------------------------ */

describe('EXTENSION-PRO A07-fix-2 — refusals hold as first touch', () => {
  let harness: Harness

  beforeAll(async () => {
    harness = await makeHarness()
  }, 120_000)

  afterAll(async () => {
    await harness?.runtime.shutdown()
    if (harness) await rm(harness.root, { recursive: true, force: true })
  })

  it('keeps an undeclared kind unreachable when it is the first records touch', async () => {
    // The first records operation attempted in this harness is the
    // undeclared-kind probe: composition order must not widen the
    // declaration gate.
    const peek = await invoke(
      harness,
      OTHER,
      'other.peek',
      { id: 'list-first-touch' },
      'site-red',
      [],
    )
    expect(peek.result).toMatchObject({ status: 'invalid', code: 'records.unknown_definition' })
  })

  it('refuses a disabled package on the invoke path and at the channel', async () => {
    const created = await invoke(harness, RG, 'reading-guide.list.create', LIST_BODY)
    expect(created.status).toBe('accepted')

    await harness.service.disable(RG)
    const refused = await invoke(harness, RG, 'reading-guide.list.read', { id: 'list-first-touch' })
    expect(refused.status).toBe('unavailable')

    const channel = harness.channel
    expect(channel).not.toBeNull()
    const frame = await channel!.handle(RG, {
      v: 1,
      type: 'records',
      id: 'req-disabled',
      op: 'get',
      definition: 'reading-list',
      key: 'list-first-touch',
      context: {
        site: 'site-red',
        actor: { id: 'editor-red', grants: [RG_WRITE, RG_READ] },
      },
    })
    expect(frame).toMatchObject({ ok: false, code: 'protocol.unavailable' })
    expect(harness.journal.entries.at(-1)).toMatchObject({
      plugin: RG,
      outcome: 'refused',
      code: 'protocol.unavailable',
    })
  })
})
