/* eslint-disable @typescript-eslint/no-explicit-any */
// RC4-12 (#72): extension lifecycle persistence + admin route actions.
//
// NOTE on harness: like integrations-admin-api.integration.test.ts, this
// suite drives the REAL route handler and the REAL
// PayloadExtensionRecordStore, but Payload itself is an in-memory mock
// (the integration harness pattern for this route family) — so this proves
// store/route/service behaviour, not live Postgres DDL. The migration file
// itself is verified by the fresh-migration verifier at the lead level.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { createExtensionLifecycleService } from '../../src/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '../../src/modules/extensions/payload-store'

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

const post = (body: Record<string, unknown>) =>
  POST(
    new Request('http://localhost/api/admin/integrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('RC4-12 extension lifecycle persistence', () => {
  beforeEach(() => {
    pools.clear()
    mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } })
  })

  it('survives a restart: a new service over the same store sees the enabled record', async () => {
    const store = new PayloadExtensionRecordStore(mockPayload)
    const first = createExtensionLifecycleService(store)
    first.reviewPermissions('example.health-check', [])
    first.install('example.health-check')
    await first.enable('example.health-check')
    await first.flushPersistence()

    const second = createExtensionLifecycleService(store)
    await second.hydrate()
    const record = second.records().find((item) => item.manifest.key === 'example.health-check')
    expect(record?.state).toBe('enabled')
    expect(record?.installedVersion).toBe('1.0.0')
    expect(second.capabilities('example.health-check').map((item) => item.key)).toEqual([
      'grammar.local.check',
    ])
  })

  it('drives install → enable → disable → uninstall through the real admin route', async () => {
    const install = await post({ action: 'extensions.install', key: 'example.health-check' })
    expect(install.status).toBe(200)
    expect((await install.json()).extension.state).toBe('installed')

    const enable = await post({ action: 'extensions.enable', key: 'example.health-check' })
    expect((await enable.json()).extension.state).toBe('enabled')

    // A fresh request rebuilds the service from the store: state persisted.
    const list = await post({ action: 'extensions.list' })
    const listed = (await list.json()).extensions.find(
      (item: any) => item.key === 'example.health-check',
    )
    expect(listed.state).toBe('enabled')
    expect(listed.capabilities).toEqual(['grammar.local.check'])

    const disable = await post({ action: 'extensions.disable', key: 'example.health-check' })
    expect((await disable.json()).extension.state).toBe('disabled')

    const missing = await post({ action: 'extensions.install', key: 'nope.missing' })
    expect(missing.status).toBe(404)

    const uninstall = await post({ action: 'extensions.uninstall', key: 'example.health-check' })
    expect(uninstall.status).toBe(200)
    expect((await uninstall.json()).removed).toBe(true)
  })

  it('rejects extension actions without a staff role', async () => {
    mockPayload.auth.mockResolvedValue({ user: { id: 'user-1', role: 'subscriber' } })
    const res = await post({ action: 'extensions.install', key: 'example.health-check' })
    expect(res.status).toBe(403)
  })
})
