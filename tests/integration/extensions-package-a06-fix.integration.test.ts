/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A06-fix — B07-partial finding F-07, replayed through
// the real operator route: a staged successor release was unreachable
// (upgrade upgraded the record to its own manifest), rollback could
// never exist (no second activation ever produced a previous
// pointer), and staging a successor bricked re-enable of the
// installed release.
//
// Harness: the A04-integration pattern — the REAL route handler and
// the REAL PayloadExtensionRecordStore over an in-memory Payload
// mock; the package runtime is NOT mocked (real staged pairs in a
// temp staging dir, real supervised workers). The fixture package
// keeps its note in its own version directory, so "the same data"
// after a rollback is checked against bytes the worker itself wrote
// while that release was live. The PostgreSQL twin of this suite
// (extensions-package-a06-fix-pg) proves the same sequence over the
// real Payload store.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import {
  createExtensionArchive,
  serializeExtensionArchive,
} from '../../packages/extension-sdk/src/archive'
import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { extensionManifestDigest } from '../../src/modules/extensions/lifecycle'
import { sharedPackageRuntime } from '../../src/modules/extensions/package-runtime'

const pools = new Map<string, any[]>()

const matchesWhere = (doc: any, where: any): boolean => {
  if (!where) return true
  return Object.entries(where).every(([field, condition]: [string, any]) => {
    if (condition && typeof condition === 'object' && 'equals' in condition)
      return String(doc[field]) === String(condition.equals)
    return true
  })
}

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner', isGlobalOwner: true } })),
  find: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  }),
  findByID: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  }),
  create: vi.fn(async (args: any) => {
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  }),
  update: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    const index = pool.findIndex((doc) => String(doc.id) === String(args.id))
    if (index >= 0) {
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    }
    return { id: args.id, ...args.data }
  }),
  delete: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    pools.set(
      args.collection,
      pool.filter((doc) => !matchesWhere(doc, args.where)),
    )
    return { docs: [] }
  }),
}

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({
  getPayload: vi.fn(async () => mockPayload),
}))

// center.list composes the module plan and theme rows from registries
// whose real import graph reaches Payload runtime exports the mock
// does not provide; the A06 suite's seams are reused verbatim.
vi.mock('@/modules/payload-domains', async () => {
  const { OPTIONAL_MODULES } = await import('../../src/modules/module-registry')
  return {
    registeredPayloadDomains: () => ({
      collections: OPTIONAL_MODULES.flatMap((entry) =>
        entry.collections.map((slug) => ({ slug, fields: [] })),
      ),
      globals: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.globals ?? []).map((slug) => ({ slug, fields: [] })),
      ),
      tasks: OPTIONAL_MODULES.flatMap((entry) =>
        (entry.tasks ?? []).map((slug) => ({ slug, fields: [] })),
      ),
    }),
  }
})

vi.mock('@/modules/presentation/packages', () => ({
  discoverThemes: async () => [],
}))

vi.mock('@/modules/presentation/registry', () => ({
  themes: {},
}))

vi.mock('@/modules/presentation/contracts', () => ({
  RENEGADE_PRESENTATION_VERSION: '1.1.0',
}))

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const PUBLISHER = 'test-publisher'
const KEY = 'example.ledger'

const manifestFor = (version: string): ExtensionManifest =>
  ({
    key: KEY,
    name: 'Ledger',
    version,
    contractVersion: 1,
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: ['content.read'],
    configSchema: {
      version: 1,
      jsonSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { memo: { type: 'string' } },
      },
    },
    migrations: { owner: KEY, versions: [] },
    failureMode: 'degraded',
    dataOwner: KEY,
    exportOwner: KEY,
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'one supervised worker',
      peak: 'one supervised worker',
      separateWorker: true,
      externalProvider: false,
      concurrency: 4,
      degradedMode: 'unavailable',
    },
  }) as ExtensionManifest

const entryFor = (manifest: ExtensionManifest) => `
import { readFile, writeFile } from 'node:fs/promises'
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

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.ledger.read', 'content.read', async () => {
      let note = null
      try {
        note = await readFile('note.txt', 'utf8')
      } catch {
        note = null
      }
      return { release: '${manifest.version}', note }
    }),
    tool('example.ledger.write', 'content.read', async (input) => {
      await writeFile('note.txt', String(input.note ?? ''), 'utf8')
      return { release: '${manifest.version}', note: String(input.note ?? '') }
    }),
  ],
})
export const manifest = extension.manifest
`

const stagePair = async (stagingDir: string, version: string) => {
  const manifest = manifestFor(version)
  const dir = join(stagingDir, KEY)
  await mkdir(dir, { recursive: true })
  const files = [
    {
      path: 'package.json',
      contents: `${JSON.stringify({ name: 'example-ledger', version, private: true, type: 'module' }, null, 2)}\n`,
    },
    { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'src/index.ts', contents: entryFor(manifest) },
  ]
  const archive = createExtensionArchive(manifest as never, files)
  // One pair per directory: the previous release's archive leaves with
  // its descriptor, exactly as an operator re-staging would leave it.
  await rm(join(dir, `${KEY}-0.1.0.repkg`), { force: true })
  await rm(join(dir, `${KEY}-0.2.0.repkg`), { force: true })
  await writeFile(join(dir, `${KEY}-${version}.repkg`), serializeExtensionArchive(archive))
  const descriptor: ExtensionDescriptorV1 = {
    kind: 'renegade.extension-descriptor',
    protocol: 1,
    plugin: KEY,
    versions: {
      release: version,
      contract: 1,
      sdkRange: '^0.1.0',
      coreRange: '^0.1.0',
      schemaRange: '^1.0.0',
      dataRevision: 1,
    },
    family: 'module',
    publisher: { keyId: PUBLISHER, digest: archive.integrity.archive },
    manifest,
    commands: [
      { id: 'ledger.read', kind: 'read', grants: [], idempotency: 'none' },
      { id: 'ledger.write', kind: 'command', grants: ['content.read'], idempotency: 'required' },
    ],
    contributions: [],
    propMigrations: [],
  } as ExtensionDescriptorV1
  await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(descriptor, null, 2)}\n`)
  return manifest
}

const getExtension = async () => {
  const res = await post({ action: 'extensions.list' })
  const body = await res.json()
  return body.extensions.find((entry: any) => entry.key === KEY)
}

const invoke = async (command: string, body: Record<string, unknown> = {}, key?: string) => {
  const res = await post({
    action: 'extensions.invoke',
    version: 1,
    key: KEY,
    command,
    siteId: 'site-a',
    body,
    ...(key ? { idempotencyKey: key } : {}),
  })
  return { status: res.status, body: await res.json() }
}

describe('EXTENSION-PRO A06-fix — F-07 sequences through the operator route', () => {
  let root: string
  let stagingDir: string
  let manifestP: ExtensionManifest
  let manifestP1: ExtensionManifest

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a06fix-route-'))
    stagingDir = join(root, 'staging')
    manifestP = await stagePair(stagingDir, '0.1.0')
    manifestP1 = manifestFor('0.2.0')
    process.env.RENEGADE_EXTENSION_STAGING_DIR = stagingDir
    process.env.RENEGADE_EXTENSION_RUNTIME_DIR = join(root, 'runtime')
    process.env.RENEGADE_EXTENSION_PUBLISHERS = PUBLISHER
  }, 60_000)

  afterAll(async () => {
    await sharedPackageRuntime()?.shutdown()
    delete process.env.RENEGADE_EXTENSION_STAGING_DIR
    delete process.env.RENEGADE_EXTENSION_RUNTIME_DIR
    delete process.env.RENEGADE_EXTENSION_PUBLISHERS
    await rm(root, { recursive: true, force: true })
  })

  it('installs P through review → install → enable and records data on it', async () => {
    const reviewed = await post({
      action: 'extensions.review',
      key: KEY,
      approved: ['content.read'],
    })
    expect(reviewed.status).toBe(200)
    expect((await reviewed.json()).extension.approvedDigest).toBe(
      extensionManifestDigest(manifestP),
    )

    const installed = await post({ action: 'extensions.install', key: KEY })
    expect((await installed.json()).extension.state).toBe('installed')

    const enabled = await post({ action: 'extensions.enable', key: KEY })
    const enabledBody = (await enabled.json()).extension
    expect(enabledBody.state).toBe('enabled')
    expect(enabledBody.version).toBe('0.1.0')
    expect(enabledBody.source).toBe('trusted-package')

    const written = await invoke('ledger.write', { note: 'alpha' }, 'write-alpha')
    expect(written.status).toBe(200)
    expect(written.body.status).toBe('accepted')
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.1.0', note: 'alpha' })

    const configured = await post({
      action: 'extensions.configure',
      key: KEY,
      config: { memo: 'keep-me' },
    })
    expect(configured.status).toBe(200)
  }, 60_000)

  it('rollback before any upgrade is refused: no previous version exists yet (B07 §2.9)', async () => {
    const res = await post({ action: 'extensions.rollback', key: KEY })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.reason).toContain('no previous version to roll back to')
  }, 30_000)

  it('staging P+1 shows the update without touching the running release (B07 §2.4 setup)', async () => {
    await stagePair(stagingDir, '0.2.0')

    const extension = await getExtension()
    expect(extension.state).toBe('enabled')
    expect(extension.version).toBe('0.1.0')
    expect(extension.manifestVersion).toBe('0.1.0')
    expect(extension.updatedVersion).toBe('0.2.0')
    expect(extension.candidateDigest).toBe(extensionManifestDigest(manifestP1))
    expect(extension.approvedDigest).toBe(extensionManifestDigest(manifestP))

    const center = await post({ action: 'center.list' })
    const item = (await center.json()).items.find(
      (entry: any) => entry.kind === 'extension' && entry.key === KEY,
    )
    expect(item.currentVersion).toBe('0.1.0')
    expect(item.candidateVersion).toBe('0.2.0')
    expect(item.updateAvailable).toBe(true)

    // The staged successor is inert: the running worker is still P.
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.1.0', note: 'alpha' })
  }, 30_000)

  it('upgrade before the candidate review is refused with the review gate’s error (B07 driver 1)', async () => {
    const res = await post({ action: 'extensions.upgrade', key: KEY })
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error).toContain('Upgrade refused')
    expect(body.reason).toContain('permission not reviewed: content.read')

    const extension = await getExtension()
    expect(extension.version).toBe('0.1.0')
    expect(extension.state).toBe('enabled')
    const pointers = await sharedPackageRuntime()!.pointers(KEY)
    expect(pointers.current?.release).toBe('0.1.0')
    expect(pointers.previous).toBeNull()
  }, 30_000)

  it('disable → enable with the successor staged and unreviewed never bricks (B07 §2.6)', async () => {
    const disabled = await post({ action: 'extensions.disable', key: KEY })
    expect((await disabled.json()).extension.state).toBe('disabled')

    const enabled = await post({ action: 'extensions.enable', key: KEY })
    const extension = (await enabled.json()).extension
    expect(extension.state).toBe('enabled')
    expect(extension.diagnostics).toEqual([])

    const read = await invoke('ledger.read')
    expect(read.status).toBe(200)
    expect(read.body.result).toEqual({ release: '0.1.0', note: 'alpha' })
  }, 60_000)

  it('the recorded review binds the staged candidate, not the installed release (B07 driver 2)', async () => {
    const reviewed = await post({
      action: 'extensions.review',
      key: KEY,
      approved: ['content.read'],
    })
    const extension = (await reviewed.json()).extension
    expect(extension.candidateApprovedDigest).toBe(extensionManifestDigest(manifestP1))
    expect(extension.approvedDigest).toBe(extensionManifestDigest(manifestP))
    expect(extension.state).toBe('enabled')
    expect(extension.version).toBe('0.1.0')

    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.1.0', note: 'alpha' })
  }, 30_000)

  it('upgrade after the candidate review promotes P+1: pointers advance, data intact, new version live', async () => {
    const res = await post({ action: 'extensions.upgrade', key: KEY })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.extension.state).toBe('enabled')
    expect(body.extension.version).toBe('0.2.0')
    expect(body.extension.manifestVersion).toBe('0.2.0')
    expect(body.extension.approvedDigest).toBe(extensionManifestDigest(manifestP1))
    expect(body.extension.updatedVersion).toBeNull()
    expect(body.pointer?.release).toBe('0.2.0')

    const pointers = await sharedPackageRuntime()!.pointers(KEY)
    expect(pointers.current?.release).toBe('0.2.0')
    expect(pointers.previous?.release).toBe('0.1.0')

    // Host-side data recorded on P survives the promotion.
    const center = await post({ action: 'center.list' })
    const item = (await center.json()).items.find(
      (entry: any) => entry.kind === 'extension' && entry.key === KEY,
    )
    expect(item.config).toEqual({ memo: 'keep-me' })
    expect(item.currentVersion).toBe('0.2.0')
    expect(item.canRollback).toBe(true)

    // The new release is the live worker, with its own data directory.
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.2.0', note: null })
    const written = await invoke('ledger.write', { note: 'beta' }, 'write-beta')
    expect(written.body.status).toBe('accepted')
    const reread = await invoke('ledger.read')
    expect(reread.body.result).toEqual({ release: '0.2.0', note: 'beta' })
  }, 60_000)

  it('disable → enable on the upgraded release still never bricks', async () => {
    const disabled = await post({ action: 'extensions.disable', key: KEY })
    expect((await disabled.json()).extension.state).toBe('disabled')
    const enabled = await post({ action: 'extensions.enable', key: KEY })
    expect((await enabled.json()).extension.state).toBe('enabled')
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.2.0', note: 'beta' })
  }, 60_000)

  it('rollback restores P on the same data (B07 §2.9, unblocked)', async () => {
    const res = await post({ action: 'extensions.rollback', key: KEY })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.extension.version).toBe('0.1.0')
    expect(body.extension.manifestVersion).toBe('0.1.0')
    expect(body.extension.approvedDigest).toBe(extensionManifestDigest(manifestP))
    expect(body.pointer?.release).toBe('0.1.0')

    const pointers = await sharedPackageRuntime()!.pointers(KEY)
    expect(pointers.current?.release).toBe('0.1.0')
    expect(pointers.previous?.release).toBe('0.2.0')

    // P is live again and its own data — written before the upgrade —
    // is exactly where it left it.
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.1.0', note: 'alpha' })

    const center = await post({ action: 'center.list' })
    const item = (await center.json()).items.find(
      (entry: any) => entry.kind === 'extension' && entry.key === KEY,
    )
    expect(item.config).toEqual({ memo: 'keep-me' })
  }, 60_000)

  it('a second rollback returns to P+1: the pointer/record swap is symmetric', async () => {
    const res = await post({ action: 'extensions.rollback', key: KEY })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.extension.version).toBe('0.2.0')
    expect(body.extension.approvedDigest).toBe(extensionManifestDigest(manifestP1))
    const read = await invoke('ledger.read')
    expect(read.body.result).toEqual({ release: '0.2.0', note: 'beta' })
  }, 60_000)
})
