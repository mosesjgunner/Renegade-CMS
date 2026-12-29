/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A10: an existing provider routed through the shared
// extension controls.
//
// The provider under proof is the pre-existing local-filesystem
// storage adapter (`storage.local-filesystem`, capability
// `storage.object`), which predates EXTENSION-PRO. This suite drives
// its full lifecycle through the shared controls the admin route
// exposes — catalog visibility with a grant diff, operator review,
// install, enable, disable — and proves the capability is resolvable
// and executable exactly while the shared lifecycle says enabled,
// and fails closed the moment it is disabled. The CapabilityRegistry
// is composed here exactly as the route composes it (route.ts
// extensionService: the two reference adapters plus a resolver over
// the lifecycle service's records); the resolver's state comes from
// the real service through real route responses, never a fixture.
//
// Harness: the A06 mock-Payload pattern — the REAL route handler and
// the REAL lifecycle service over an in-memory Payload stand-in; no
// database is touched. The payload-domains seam returns the real
// registry manifests' slugs with stubbed fields, as in A06.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { CapabilityRegistry } from '../../src/modules/extensions/registry'
import {
  developmentEmailAdapter,
  localFilesystemAdapter,
} from '../../src/modules/extensions/reference-adapters'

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

const mockPayload = {
  auth: vi.fn(async () => ({ user: { id: 'admin-1', role: 'owner' } })),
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
  themes: {
    'neutral-starter': {
      id: 'neutral-starter',
      label: 'Neutral starter',
      version: '1.0.0',
      renegade: '^1.0.0',
      integrity: { source: 'bundled', release: 'test-release' },
    },
  },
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

const asOperator = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } } as any)
const asSiteAdmin = () =>
  mockPayload.auth.mockResolvedValue({
    user: { id: 'admin-2', role: 'administrator', authorizedSiteIds: ['site-1'] },
  } as any)

const extensionsList = async () => {
  const res = await post({ action: 'extensions.list' })
  expect(res.status).toBe(200)
  return res.json()
}

describe('A10 provider fit: storage.local-filesystem through the shared controls', () => {
  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('catalog → review → install → enable → execute → disable (fail closed)', async () => {
    // 1. The provider is visible in the shared catalog with its
    //    grant diff, before any lifecycle action.
    const centerRes = await post({ action: 'center.list' })
    expect(centerRes.status).toBe(200)
    const center = await centerRes.json()
    const item = center.items.find(
      (entry: any) => entry.kind === 'extension' && entry.key === 'storage.local-filesystem',
    )
    expect(item).toBeDefined()
    expect(item.source).toBe('local-deployment')
    expect(item.grantDiff.entries).toEqual([
      expect.objectContaining({ permission: 'connections.manage', state: 'not-reviewed' }),
    ])

    // 2. Before enable, the route's own registry composition reports
    //    no available storage capability.
    const before = await extensionsList()
    expect(before.availableCapabilities).not.toContain('storage.object')

    // 3. Shared controls: recorded operator review, install, enable —
    //    the same route actions the Extension Center UI drives.
    const reviewed = await post({
      action: 'extensions.review',
      key: 'storage.local-filesystem',
      approved: ['connections.manage'],
    })
    expect((await reviewed.json()).extension.grantedPermissions).toEqual(['connections.manage'])
    const installed = await post({ action: 'extensions.install', key: 'storage.local-filesystem' })
    expect((await installed.json()).extension.state).toBe('installed')
    const enabled = await post({ action: 'extensions.enable', key: 'storage.local-filesystem' })
    expect((await enabled.json()).extension.state).toBe('enabled')

    const afterEnable = await extensionsList()
    const record = afterEnable.extensions.find(
      (entry: any) => entry.key === 'storage.local-filesystem',
    )
    expect(record.state).toBe('enabled')
    expect(afterEnable.availableCapabilities).toContain('storage.object')

    // 4. A registry composed exactly as the route composes it
    //    resolves the provider and executes its real operation:
    //    bytes are persisted by the adapter and read back.
    let snapshot = afterEnable.extensions
    const registry = new CapabilityRegistry(
      [developmentEmailAdapter, localFilesystemAdapter],
      (key: string) => snapshot.find((entry: any) => entry.key === key)?.state,
    )
    const adapter = registry.adapter('storage.local-filesystem')
    expect(adapter).toBeDefined()
    const receipt = await adapter!.execute(
      {
        capability: 'storage.object',
        payload: { objectKey: 'a10/probe.txt', contents: 'a10 fit probe bytes' },
        idempotencyKey: 'a10-storage-op-1',
      },
      undefined as never,
    )
    expect(receipt.status).toBe('stored')
    expect(localFilesystemAdapter.readObject('a10/probe.txt')).toBe('a10 fit probe bytes')

    // 5. Disable through the same shared control: the capability
    //    disappears from the route's composition and the registry
    //    fails closed against the refreshed lifecycle state.
    const disabled = await post({ action: 'extensions.disable', key: 'storage.local-filesystem' })
    expect((await disabled.json()).extension.state).toBe('disabled')
    const afterDisable = await extensionsList()
    snapshot = afterDisable.extensions
    expect(snapshot.find((entry: any) => entry.key === 'storage.local-filesystem').state).toBe(
      'disabled',
    )
    expect(afterDisable.availableCapabilities).not.toContain('storage.object')
    expect(registry.adapter('storage.local-filesystem')).toBeUndefined()
  })

  it('the shared controls refuse lifecycle mutations from a non-operator', async () => {
    asSiteAdmin()
    const denied = await post({ action: 'extensions.enable', key: 'storage.local-filesystem' })
    expect(denied.status).toBe(403)
    const denial = await denied.json()
    expect(denial.error).toContain('operator-only')
    expect(denial.reason).toContain('deployment-scoped')
    expect(denial.recovery).toContain('global owner')
  })
})
