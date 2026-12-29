/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A04 — the action gateway through the real admin route.
//
// Harness pattern copied from extensions-lifecycle.integration.test.ts:
// the REAL route handler and the REAL PayloadExtensionRecordStore over
// an in-memory Payload mock. The package runtime is NOT mocked: a real
// staged pair is discovered from a temp staging dir (env-configured
// deployment policy), and enable/invoke spawn the real supervised
// worker process. This is the real process boundary, not the A03
// simulator.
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

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const PUBLISHER = 'test-publisher'

const manifest: ExtensionManifest = {
  key: 'example.workshops',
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
  // No catalogue permissions: enable needs no recorded review, which
  // keeps this suite about the gateway, not the A02 review flow.
  permissions: [],
  configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
  migrations: { owner: 'example.workshops', versions: [] },
  failureMode: 'degraded',
  dataOwner: 'example.workshops',
  exportOwner: 'example.workshops',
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
    tool('example.workshops.reserve', 'booking.reserve', async () => ({
      operation: 'op-1',
      reservation: 'res-1',
      revision: 1,
    })),
  ],
})
export const manifest = extension.manifest
`

describe('EXTENSION-PRO A04 — gateway through the admin route', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'a04-route-'))
    const stagingDir = join(root, 'staging')
    const dir = join(stagingDir, 'example.workshops')
    await mkdir(dir, { recursive: true })
    const files = [
      {
        path: 'package.json',
        contents: `${JSON.stringify({ name: 'example-workshops', version: '0.1.0', private: true, type: 'module' }, null, 2)}\n`,
      },
      { path: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: 'src/index.ts', contents: entry },
    ]
    const archive = createExtensionArchive(manifest as never, files)
    await writeFile(join(dir, 'example.workshops-0.1.0.repkg'), serializeExtensionArchive(archive))
    const descriptor: ExtensionDescriptorV1 = {
      kind: 'renegade.extension-descriptor',
      protocol: 1,
      plugin: 'example.workshops',
      versions: {
        release: '0.1.0',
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
        { id: 'booking.availability', kind: 'read', grants: [], idempotency: 'none' },
        {
          id: 'booking.reserve',
          kind: 'command',
          grants: ['booking.reserve'],
          idempotency: 'required',
        },
      ],
      contributions: [],
      propMigrations: [],
    } as ExtensionDescriptorV1
    await writeFile(join(dir, 'descriptor.json'), `${JSON.stringify(descriptor, null, 2)}\n`)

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

  it('answers 503 for an invoke against a package that is not enabled', async () => {
    const response = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(response.status).toBe(503)
    expect((await response.json()).status).toBe('unavailable')
  })

  it('installs and enables the staged package through the route', async () => {
    const install = await post({ action: 'extensions.install', key: 'example.workshops' })
    expect(install.status).toBe(200)
    const enable = await post({ action: 'extensions.enable', key: 'example.workshops' })
    expect(enable.status).toBe(200)
    const enabled = (await enable.json()).extension
    expect(enabled.state).toBe('enabled')
    expect(enabled.source).toBe('trusted-package')
  }, 30_000)

  it('dispatches an invoke through the gateway to the real worker', async () => {
    const availability = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(availability.status).toBe(200)
    const availabilityBody = await availability.json()
    expect(availabilityBody.status).toBe('accepted')
    expect(availabilityBody.result.seats).toBe(42)

    const reserve = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.reserve',
      siteId: 'site-a',
      body: { order: 'order-1' },
      idempotencyKey: 'order-1/create',
    })
    expect(reserve.status).toBe(200)
    const reserveBody = await reserve.json()
    expect(reserveBody.status).toBe('accepted')
    expect(reserveBody.reservation).toBe('res-1')
  }, 30_000)

  it('rejects an unknown protocol version with 400', async () => {
    const response = await post({
      action: 'extensions.invoke',
      version: 2,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(response.status).toBe(400)
  })

  it('denies a site outside the operator grant with 403', async () => {
    mockPayload.auth.mockResolvedValueOnce({
      user: { id: 'staff-1', role: 'staff', authorizedSiteIds: ['site-a'] },
    } as any)
    const denied = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-b',
      body: {},
    })
    expect(denied.status).toBe(403)

    mockPayload.auth.mockResolvedValueOnce({
      user: { id: 'staff-1', role: 'staff', authorizedSiteIds: ['site-a'] },
    } as any)
    const allowed = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(allowed.status).toBe(200)
  }, 30_000)

  it('keeps non-staff callers out entirely', async () => {
    mockPayload.auth.mockResolvedValueOnce({ user: { id: 'viewer-1', role: 'viewer' } } as any)
    const response = await post({
      action: 'extensions.invoke',
      version: 1,
      key: 'example.workshops',
      command: 'booking.availability',
      siteId: 'site-a',
      body: {},
    })
    expect(response.status).toBe(403)
  })
})
