/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A07-fix: the worker records channel against REAL
// PostgreSQL and the REAL Payload config — an RG-shaped package's
// worker persists a reading list through `context.records` into the
// host's `extension-custom-records` collection, the worker is
// killed, and a fresh worker process (and a fresh host-side service
// instance) read the list back from the database.
//
// Requires a disposable, migrations-built database; the suite is
// skipped unless A07FIX_PG_URL names one (database name must end in
// _release_acceptance, the repo's fixture-safety convention):
//   A07FIX_PG_URL=postgresql://postgres@127.0.0.1:54352/a07fix_release_acceptance \
//   DATABASE_URL=<same> RENEGADE_MODULES=all npm test -- <this file>
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import {
  GRANT_CATALOGUE_V1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { ExtensionLifecycleService } from '../../src/modules/extensions/lifecycle'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'
import { ExtensionActionGateway } from '../../src/modules/extensions/package-gateway'
import {
  attachPackageRecordsChannel,
  InMemoryExtensionRecordsJournal,
  registerPackageRecordDefinitions,
} from '../../src/modules/extensions/package-records'
import {
  PackageRuntime,
  type ExtensionDeploymentPolicy,
} from '../../src/modules/extensions/package-runtime'
import { ExtensionSurfaceService } from '../../src/modules/extensions/surfaces'
import {
  PayloadCustomRecordStore,
  PayloadSurfacePlacementStore,
} from '../../src/modules/extensions/surface-store'

const pgUrl = process.env.A07FIX_PG_URL
// Run-scoped record key: the suite stays rerunnable against a reused
// disposable database.
const LIST_KEY = `list-pg-${randomUUID().slice(0, 8)}`
const PUBLISHER = 'test-publisher'
const RG = 'example.reading-guide'
const RG_WRITE = 'reading-guide.list.write'
const RG_READ = 'reading-guide.list.read'
const CATALOGUE = GRANT_CATALOGUE_V1.map((entry) => entry.key)

const manifest = {
  key: RG,
  version: '0.1.0',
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
  migrations: { owner: RG, versions: [] },
  failureMode: 'degraded',
  dataOwner: RG,
  exportOwner: RG,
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
} as unknown as ExtensionManifest

const descriptor: ExtensionDescriptorV1 = {
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: RG,
  versions: {
    release: '0.1.0',
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: '^0.1.0',
    schemaRange: '^1.0.0',
    dataRevision: 1,
  },
  family: 'module',
  publisher: { keyId: PUBLISHER, digest: `sha256:${'0'.repeat(64)}` },
  manifest,
  commands: [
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
  ],
  contributions: [],
  propMigrations: [],
  records: [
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
  ],
}

const entry = `
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'
const tool = (name, permission, execute) =>
  defineExtensionTool({
    manifest: {
      name, version: 1, input: {}, output: {}, permission,
      dataSensitivity: 'member', rateLimit: '600/min', idempotency: 'supported',
      approval: 'never', timeoutMs: 30000, audit: 'required', rollback: 'none',
    },
    execute,
  })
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
        return { status: 'published', revision: found.revision, entries: found.data.entries }
      }),
    ),
  ],
})
export const manifest = extension.manifest
`

describe.skipIf(!pgUrl)('A07-fix PostgreSQL records channel', () => {
  let payload: Payload
  let root = ''
  let runtime: PackageRuntime
  let gateway: ExtensionActionGateway
  let surfaces: ExtensionSurfaceService
  const journal = new InMemoryExtensionRecordsJournal()

  const invoke = (action: string, body: Record<string, unknown>) =>
    gateway.invoke({
      plugin: RG,
      action,
      site: 'site-red',
      actor: { id: 'editor-red', grants: [RG_WRITE, RG_READ] },
      body,
    })

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A07FIX_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })

    root = await mkdtemp(join(tmpdir(), 'a07fix-pg-'))
    const stagingDir = join(root, 'staging')
    const runtimeDir = join(root, 'runtime')
    const dir = join(stagingDir, RG)
    await mkdir(dir, { recursive: true })
    const archive = createExtensionArchive(manifest, [
      {
        path: 'package.json',
        contents: `${JSON.stringify({ name: 'example-reading-guide', version: '0.1.0', private: true, type: 'module' }, null, 2)}\n`,
      },
      { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: 'src/index.ts', contents: entry },
    ])
    const bound: ExtensionDescriptorV1 = {
      ...descriptor,
      publisher: { keyId: PUBLISHER, digest: archive.integrity.archive },
    }
    await writeFile(join(dir, `${RG}-0.1.0.repkg`), serializeExtensionArchive(archive))
    await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(bound, null, 2)}\n`)

    const policy: ExtensionDeploymentPolicy = {
      stagingDir,
      runtimeDir,
      pinnedPublishers: [PUBLISHER],
      worker: { readTimeoutMs: 5_000, commandTimeoutMs: 5_000, handshakeTimeoutMs: 10_000 },
    }
    runtime = new PackageRuntime(policy)
    const service = new ExtensionLifecycleService(
      {
        coreVersion: '0.1.0',
        schemaVersion: '1.0.0',
        grantedPermissions: CATALOGUE,
        grantCatalogue: CATALOGUE,
      },
      new PayloadExtensionRecordStore(payload),
    )
    runtime.registerInto(service)
    await service.hydrate()
    const descriptors = new Map<string, ExtensionDescriptorV1>([[RG, bound]])
    registerPackageRecordDefinitions(bound)
    surfaces = new ExtensionSurfaceService({
      lifecycle: service,
      descriptors: () => descriptors,
      placements: new PayloadSurfacePlacementStore(payload),
      records: new PayloadCustomRecordStore(payload),
    })
    attachPackageRecordsChannel(runtime, {
      service,
      surfaces,
      descriptors: () => descriptors,
      journal,
    })
    gateway = new ExtensionActionGateway({ service, runtime })
    service.install(RG)
    await service.enable(RG)
    await service.flushPersistence()
  }, 240_000)

  afterAll(async () => {
    await runtime?.shutdown()
    await payload?.db.destroy?.()
    if (root) await rm(root, { recursive: true, force: true })
  }, 60_000)

  it('persists the list into the host’s extension-custom-records collection', async () => {
    const created = await invoke('reading-guide.list.create', {
      id: LIST_KEY,
      title: { en: 'PG Survival' },
      entries: [{ id: 'e1' }],
    })
    expect(created.result).toMatchObject({ status: 'draft', revision: 1 })
    const published = await invoke('reading-guide.list.publish', { id: LIST_KEY })
    expect(published.result).toMatchObject({ status: 'published', revision: 2 })

    // The row is in the host database, in the generic collection —
    // not in any worker's memory.
    const rows = await payload.find({
      collection: 'extension-custom-records',
      where: {
        plugin: { equals: RG },
        definition: { equals: 'reading-list' },
        recordKey: { equals: LIST_KEY },
      },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(rows.totalDocs).toBe(1)
    const row = rows.docs[0] as any
    expect(row.siteId).toBe('site-red')
    expect(row.revision).toBe(2)
    expect(row.data.status).toBe('published')
    expect(row.data.entries).toEqual([{ id: 'e1' }])
  })

  it('a fresh worker process reads the list back after a kill', async () => {
    await runtime.restartWorker(RG)
    const read = await invoke('reading-guide.list.read', { id: LIST_KEY })
    expect(read.result).toMatchObject({ status: 'published', revision: 2 })
    expect((read.result as { entries: { id: string }[] }).entries.map((entry) => entry.id)).toEqual(
      ['e1'],
    )
  })

  it('a fresh host-side service instance reads the same record from the database', async () => {
    const fresh = new ExtensionSurfaceService({
      lifecycle: { records: () => [] },
      descriptors: () => new Map(),
      placements: new PayloadSurfacePlacementStore(payload),
      records: new PayloadCustomRecordStore(payload),
    })
    const record = await fresh.getRecord(RG, 'reading-list', 'site-red', LIST_KEY)
    expect(record?.revision).toBe(2)
    expect(record?.data.status).toBe('published')
    // Cross-site reads hide existence, from the database itself.
    expect(await fresh.getRecord(RG, 'reading-list', 'site-blue', LIST_KEY)).toBeNull()
  })
})
