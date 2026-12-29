/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A02: recorded review + floor fail-closed behaviour through
// the REAL admin integrations route and the REAL PayloadExtensionRecordStore,
// with Payload itself an in-memory mock (the harness pattern for this route
// family, as in extensions-lifecycle.integration.test.ts). Live-Postgres
// proof of the advisory lock lives in extensions-lifecycle-a02-pg.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'

const pools = new Map<string, any[]>()
let failExtensionRecords = false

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
    if (failExtensionRecords && args.collection === 'extension-records')
      throw new Error("The collection with slug extension-records can't be found.")
    const pool = pools.get(args.collection) ?? []
    return { docs: pool.filter((doc) => matchesWhere(doc, args.where)) }
  }),
  findByID: vi.fn(async (args: any) => {
    const pool = pools.get(args.collection) ?? []
    return pool.find((doc) => String(doc.id) === String(args.id)) ?? null
  }),
  create: vi.fn(async (args: any) => {
    if (failExtensionRecords && args.collection === 'extension-records')
      throw new Error("The collection with slug extension-records can't be found.")
    const doc = { id: `doc-${Math.random().toString(36).slice(2)}`, ...args.data }
    const pool = pools.get(args.collection) ?? []
    pool.push(doc)
    pools.set(args.collection, pool)
    return doc
  }),
  update: vi.fn(async (args: any) => {
    if (failExtensionRecords && args.collection === 'extension-records')
      throw new Error("The collection with slug extension-records can't be found.")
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

describe('A02 extension lifecycle — recorded review through the admin route', () => {
  beforeEach(() => {
    pools.clear()
    failExtensionRecords = false
    mockPayload.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'owner' } })
  })

  it('refuses install until an explicit extensions.review approves the requested permissions', async () => {
    // storage.local-filesystem requests connections.manage.
    const refused = await post({ action: 'extensions.install', key: 'storage.local-filesystem' })
    expect(refused.status).toBe(200)
    const refusedBody = await refused.json()
    expect(refusedBody.extension.state).toBe('incompatible')
    expect(refusedBody.extension.diagnostics.join(' ')).toContain(
      'permission not reviewed: connections.manage',
    )
    expect(refusedBody.extension.grantedPermissions).toEqual([])

    // An empty review approves nothing.
    await post({ action: 'extensions.review', key: 'storage.local-filesystem', approved: [] })
    const stillRefused = await post({
      action: 'extensions.install',
      key: 'storage.local-filesystem',
    })
    expect((await stillRefused.json()).extension.state).toBe('incompatible')

    // The recorded review: persisted, digest-bound, reviewer-stamped.
    const review = await post({
      action: 'extensions.review',
      key: 'storage.local-filesystem',
      approved: ['connections.manage'],
    })
    const reviewBody = await review.json()
    expect(reviewBody.extension.permissionsReviewed).toEqual(['connections.manage'])
    expect(reviewBody.extension.approvedDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(reviewBody.extension.grantedPermissions).toEqual(['connections.manage'])

    const installed = await post({ action: 'extensions.install', key: 'storage.local-filesystem' })
    expect((await installed.json()).extension.state).toBe('installed')

    const enabled = await post({ action: 'extensions.enable', key: 'storage.local-filesystem' })
    const enabledBody = await enabled.json()
    expect(enabledBody.extension.state).toBe('enabled')
    expect(enabledBody.extension.grantedPermissions).toEqual(['connections.manage'])
    expect(enabledBody.extension.generation).toBeGreaterThan(0)
  })

  it('fails closed at floor: an unregistered extension-records collection hydrates safely', async () => {
    failExtensionRecords = true
    const list = await post({ action: 'extensions.list' })
    expect(list.status).toBe(200)
    const listed = (await list.json()).extensions
    expect(listed.length).toBeGreaterThan(0)
    // Discovery-derived states only — nothing can report enabled from a
    // store that could not be read.
    for (const extension of listed) {
      expect(['compatible', 'incompatible']).toContain(extension.state)
      expect(extension.capabilities).toEqual([])
    }

    const install = await post({ action: 'extensions.install', key: 'example.health-check' })
    expect(install.status).toBe(200)
    const installBody = await install.json()
    expect(installBody.extension.diagnostics.join(' ')).toContain('record store unavailable')
  })
})
