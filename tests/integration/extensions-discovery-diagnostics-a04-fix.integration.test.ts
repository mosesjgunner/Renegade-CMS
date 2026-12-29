/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A04-fix — discovery diagnostics on the operator route
// surface (B08 finding F-13).
//
// A04 discovery refuses invalid or incompatible staged pairs with
// precise diagnostics carrying the frozen codes, but until this pass
// they lived only in-process (PackageRuntime.diagnostics()): the
// operator route answered review / install / enable with a bare 404
// "Unknown extension key" and extensions.list omitted the package
// entirely, so an operator could not tell a digest typo from a
// contract-version refusal from the surface they actually use.
//
// This suite stages B08's four refusal variants (built in-tree with
// the SDK archive builder, self-consistent where B's variants driver
// was self-consistent) plus a valid pair, and asserts:
//   - review / install / enable on a refused key return the
//     structured refusal (error / reason / recovery) with the frozen
//     diagnostic verbatim — never a bare 404;
//   - extensions.list carries the diagnostics for the operator
//     (global owner) and the refused package has NO list entry (no
//     record implying install is ever created);
//   - a non-operator staff role cannot read the diagnostics, and a
//     non-staff caller is refused by the route gate as before;
//   - a valid pair stages, lists (diagnostics empty), installs and
//     enables exactly as before.
//
// Harness pattern copied from extensions-package-a04.integration.test.ts:
// the REAL route handler and the REAL record store over an in-memory
// Payload mock; the package runtime is NOT mocked — staged pairs are
// discovered from a temp staging dir via the env deployment policy.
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

let currentUser: any = { id: 'admin-1', role: 'owner', isGlobalOwner: true }

const mockPayload = {
  auth: vi.fn(async () => ({ user: currentUser })),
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

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const call = async (body: Record<string, unknown>) => {
  const res = await post(body)
  return { status: res.status, body: await res.json().catch(() => null) }
}

const PUBLISHER = 'test-publisher'
const KEY = 'example.workshops'

const manifest: ExtensionManifest = {
  key: KEY,
  name: 'Workshops',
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
} as ExtensionManifest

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

export const extension = defineExtension({
  manifest: ${JSON.stringify(manifest)},
  tools: [
    tool('example.workshops.availability', 'booking.availability', async () => ({ seats: 42 })),
  ],
})
export const manifest = extension.manifest
`

const buildArchive = (forManifest: ExtensionManifest) =>
  createExtensionArchive(forManifest as never, [
    {
      path: 'package.json',
      contents: `${JSON.stringify({ name: 'example-workshops', version: forManifest.version, private: true, type: 'module' }, null, 2)}\n`,
    },
    { path: 'manifest.json', contents: `${JSON.stringify(forManifest, null, 2)}\n` },
    { path: 'src/index.ts', contents: entry },
  ])

const descriptorFor = (
  forManifest: ExtensionManifest,
  archiveDigest: string,
  versions: Partial<ExtensionDescriptorV1['versions']> = {},
): ExtensionDescriptorV1 =>
  ({
    kind: 'renegade.extension-descriptor',
    protocol: 1,
    plugin: KEY,
    versions: {
      release: forManifest.version,
      contract: 1,
      sdkRange: '^0.1.0',
      coreRange: '^0.1.0',
      schemaRange: '^1.0.0',
      dataRevision: 1,
      ...versions,
    },
    family: 'module',
    publisher: { keyId: PUBLISHER, digest: archiveDigest },
    manifest: forManifest,
    commands: [{ id: 'booking.availability', kind: 'read', grants: [], idempotency: 'none' }],
    contributions: [],
    propMigrations: [],
  }) as ExtensionDescriptorV1

describe('EXTENSION-PRO A04-fix — discovery diagnostics on the operator surface', () => {
  let root: string
  let stagingDir: string
  const pluginDir = () => join(stagingDir, KEY)

  const stage = async (
    descriptor: ExtensionDescriptorV1,
    archiveFile: { name: string; serialized: string } | null,
  ) => {
    await rm(pluginDir(), { recursive: true, force: true })
    await mkdir(pluginDir(), { recursive: true })
    await writeFile(
      join(pluginDir(), 'descriptor.json'),
      `${JSON.stringify(descriptor, null, 2)}\n`,
    )
    if (archiveFile) await writeFile(join(pluginDir(), archiveFile.name), archiveFile.serialized)
  }

  const stageValid = async () => {
    const archive = buildArchive(manifest)
    await stage(descriptorFor(manifest, archive.integrity.archive), {
      name: `${KEY}-0.1.0.repkg`,
      serialized: serializeExtensionArchive(archive),
    })
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a04-fix-route-'))
    stagingDir = join(root, 'staging')
    await mkdir(stagingDir, { recursive: true })
    // Deployment policy comes from the environment only — set before
    // the first route call creates the shared runtime.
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

  it('contract-2 pair: review / install / enable carry the frozen refusal, list carries the diagnostic, nothing is recorded', async () => {
    const contract2Manifest = { ...manifest, contractVersion: 2 } as ExtensionManifest
    const archive = buildArchive(contract2Manifest)
    await stage(descriptorFor(contract2Manifest, archive.integrity.archive, { contract: 2 }), {
      name: `${KEY}-0.1.0.repkg`,
      serialized: serializeExtensionArchive(archive),
    })

    for (const action of ['extensions.review', 'extensions.install', 'extensions.enable']) {
      const res = await call({ action, key: KEY, approved: [] })
      expect(res.status, `${action} status`).toBe(422)
      expect(res.body.error).toContain('refused at discovery')
      expect(res.body.error).toContain(KEY)
      expect(res.body.reason).toContain('descriptor.unsupported_contract_version')
      expect(typeof res.body.recovery).toBe('string')
      expect(res.body.recovery.length).toBeGreaterThan(0)
    }

    const listed = await call({ action: 'extensions.list' })
    expect(listed.status).toBe(200)
    // No record implying install: the refused package has no entry.
    expect((listed.body.extensions ?? []).find((e: any) => e.key === KEY)).toBeUndefined()
    const diagnostic = (listed.body.discoveryDiagnostics ?? []).find((d: any) => d.key === KEY)
    expect(diagnostic).toBeDefined()
    expect(diagnostic.message).toContain('descriptor.unsupported_contract_version')

    // Containment unchanged: invoke is refused, never served.
    const probe = await call({
      action: 'extensions.invoke',
      version: 1,
      key: KEY,
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(probe.body?.status).not.toBe('accepted')
  }, 60_000)

  it('sdkRange pair: the refusal names descriptor.unsupported_sdk_range', async () => {
    const archive = buildArchive(manifest)
    await stage(descriptorFor(manifest, archive.integrity.archive, { sdkRange: '^0.2.0' }), {
      name: `${KEY}-0.1.0.repkg`,
      serialized: serializeExtensionArchive(archive),
    })

    const review = await call({ action: 'extensions.review', key: KEY, approved: [] })
    expect(review.status).toBe(422)
    expect(review.body.reason).toContain('descriptor.unsupported_sdk_range')

    const listed = await call({ action: 'extensions.list' })
    const diagnostic = (listed.body.discoveryDiagnostics ?? []).find((d: any) => d.key === KEY)
    expect(diagnostic).toBeDefined()
    expect(diagnostic.message).toContain('descriptor.unsupported_sdk_range')
    expect((listed.body.extensions ?? []).find((e: any) => e.key === KEY)).toBeUndefined()
  }, 60_000)

  it('digest-mismatch pair: the refusal names the archive verification failure', async () => {
    const bound = buildArchive(manifest)
    const other = buildArchive({ ...manifest, version: '0.2.0' } as ExtensionManifest)
    // Descriptor bound to the 0.1.0 archive digest; the staged archive
    // is a different release's bytes (B08's construction).
    await stage(descriptorFor(manifest, bound.integrity.archive), {
      name: `${KEY}-0.1.0.repkg`,
      serialized: serializeExtensionArchive(other),
    })

    const review = await call({ action: 'extensions.review', key: KEY, approved: [] })
    expect(review.status).toBe(422)
    expect(review.body.reason).toContain('archive verification failed')
    expect(review.body.reason).toContain('does not match the descriptor')

    const listed = await call({ action: 'extensions.list' })
    const diagnostic = (listed.body.discoveryDiagnostics ?? []).find((d: any) => d.key === KEY)
    expect(diagnostic).toBeDefined()
    expect(diagnostic.message).toMatch(/digest/i)
  }, 60_000)

  it('missing-archive pair: the refusal names the missing archive', async () => {
    const archive = buildArchive(manifest)
    await stage(descriptorFor(manifest, archive.integrity.archive), null)

    const review = await call({ action: 'extensions.review', key: KEY, approved: [] })
    expect(review.status).toBe(422)
    expect(review.body.reason).toContain('no .repkg archive staged beside the descriptor')

    const listed = await call({ action: 'extensions.list' })
    const diagnostic = (listed.body.discoveryDiagnostics ?? []).find((d: any) => d.key === KEY)
    expect(diagnostic).toBeDefined()
    expect(diagnostic.message).toContain('no .repkg archive staged beside the descriptor')
  }, 60_000)

  it('role gates: site staff cannot read the diagnostics; non-staff are refused by the route', async () => {
    const contract2Manifest = { ...manifest, contractVersion: 2 } as ExtensionManifest
    const archive = buildArchive(contract2Manifest)
    await stage(descriptorFor(contract2Manifest, archive.integrity.archive, { contract: 2 }), {
      name: `${KEY}-0.1.0.repkg`,
      serialized: serializeExtensionArchive(archive),
    })

    currentUser = { id: 'staff-1', role: 'staff', authorizedSiteIds: ['site-a'] }
    const staffList = await call({ action: 'extensions.list' })
    expect(staffList.status).toBe(200)
    // The list itself is a staff read; the deployment's discovery
    // diagnostics are the operator's — the field is not served.
    expect(staffList.body.discoveryDiagnostics).toBeUndefined()
    expect(JSON.stringify(staffList.body)).not.toContain('unsupported_contract_version')

    currentUser = { id: 'viewer-1', role: 'viewer' }
    const refused = await call({ action: 'extensions.list' })
    expect(refused.status).toBe(403)

    currentUser = { id: 'admin-1', role: 'owner', isGlobalOwner: true }
  }, 60_000)

  it('valid pair: no diagnostics noise, lifecycle works exactly as before', async () => {
    await stageValid()

    const listed = await call({ action: 'extensions.list' })
    expect(listed.status).toBe(200)
    expect(listed.body.discoveryDiagnostics).toEqual([])

    const install = await call({ action: 'extensions.install', key: KEY })
    expect(install.status).toBe(200)
    const enable = await call({ action: 'extensions.enable', key: KEY })
    expect(enable.status).toBe(200)
    expect(enable.body.extension.state).toBe('enabled')
    expect(enable.body.extension.source).toBe('trusted-package')

    const after = await call({ action: 'extensions.list' })
    expect((after.body.extensions ?? []).find((e: any) => e.key === KEY)?.state).toBe('enabled')
    expect(after.body.discoveryDiagnostics).toEqual([])
  }, 60_000)
})
