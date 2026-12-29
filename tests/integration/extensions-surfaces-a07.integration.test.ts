/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A07: native UI and content surfaces over the real
// admin route.
//
// Harness: the same mock-Payload pattern as the A06 suite — the REAL
// route handler, the REAL lifecycle service and record store, the REAL
// surface service over the REAL Payload-backed surface stores (reading
// the mock pools), and the REAL page-builder validation for editor
// insertion. The presentation registry is the real one (the surface
// system must resolve contributions against the real theme registry);
// the payload-domains and theme-package seams stay fixture-backed
// exactly as in A06, because the Center handlers share this route.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '../../src/app/(frontend)/api/admin/integrations/route'
import { ExtensionSurfaceService } from '../../src/modules/extensions/surfaces'
import {
  PayloadCustomRecordStore,
  PayloadSurfacePlacementStore,
} from '../../src/modules/extensions/surface-store'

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
      pool.filter((doc) => String(doc.id) !== String(args.id)),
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
const asSubscriber = () =>
  mockPayload.auth.mockResolvedValue({ user: { id: 'user-1', role: 'subscriber' } } as any)

const enableExample = async () => {
  expect((await post({ action: 'extensions.install', key: 'example.health-check' })).status).toBe(
    200,
  )
  expect((await post({ action: 'extensions.enable', key: 'example.health-check' })).status).toBe(
    200,
  )
}

describe('A07 surfaces — operator flow over the real route', () => {
  beforeEach(() => {
    pools.clear()
    asOperator()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('lists the six slots and the enabled example contributions', async () => {
    await enableExample()
    const res = await post({ action: 'surfaces.list' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.slots.map((slot: any) => slot.id)).toEqual([
      'menu',
      'dashboard',
      'settings',
      'account',
      'public-theme',
      'puck',
    ])
    expect(body.canOperate).toBe(true)
    const ids = body.contributions.map((entry: any) => entry.id)
    expect(ids).toEqual(
      expect.arrayContaining([
        'example.health-check.dashboard-card',
        'example.health-check.account-note',
        'example.health-check.public-banner',
      ]),
    )
    expect(body.contributions.every((entry: any) => entry.enabled)).toBe(true)
  })

  it('places, publishes and renders a contribution; drafts stay out of public renders', async () => {
    await enableExample()
    const placed = await post({
      action: 'surfaces.place',
      slot: 'dashboard',
      contributionId: 'example.health-check.dashboard-card',
      status: 'draft',
    })
    expect(placed.status).toBe(200)
    const placement = (await placed.json()).placement

    const publicDraft = await (await post({ action: 'surfaces.render', slot: 'dashboard' })).json()
    expect(publicDraft.entries).toHaveLength(0)

    const preview = await (
      await post({ action: 'surfaces.render', slot: 'dashboard', mode: 'preview' })
    ).json()
    expect(preview.entries).toHaveLength(1)
    expect(preview.entries[0].html).toContain('Extension health')

    const published = await post({
      action: 'surfaces.update',
      id: placement.id,
      status: 'published',
    })
    expect(published.status).toBe(200)

    const publicLive = await (await post({ action: 'surfaces.render', slot: 'dashboard' })).json()
    expect(publicLive.entries).toHaveLength(1)
    expect(publicLive.entries[0].html).toContain('Open the Extension Center')

    const removed = await post({ action: 'surfaces.remove', id: placement.id })
    expect(removed.status).toBe(200)
    const afterRemove = await (await post({ action: 'surfaces.render', slot: 'dashboard' })).json()
    expect(afterRemove.entries).toHaveLength(0)
  })

  it('inspects a contribution into typed fields; unknown contributions 404', async () => {
    await enableExample()
    const res = await post({
      action: 'surfaces.inspect',
      contributionId: 'example.health-check.public-banner',
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.propsVersion).toBe(2)
    expect(body.fields).toEqual([
      expect.objectContaining({ name: 'text', type: 'text', required: true }),
      expect.objectContaining({ name: 'level', type: 'number', required: true }),
    ])
    expect(
      (await post({ action: 'surfaces.inspect', contributionId: 'nope.nope.nope' })).status,
    ).toBe(404)
  })

  it('writes, revises and reads scoped custom records with revision fencing', async () => {
    const created = await post({
      action: 'records.put',
      plugin: 'example.health-check',
      definition: 'health-note',
      key: 'first',
      data: { note: 'hello', count: 1 },
    })
    expect(created.status).toBe(200)
    expect((await created.json()).record.revision).toBe(1)

    const revised = await post({
      action: 'records.put',
      plugin: 'example.health-check',
      definition: 'health-note',
      key: 'first',
      data: { note: 'hello again', count: 2 },
      expectedRevision: 1,
    })
    expect(revised.status).toBe(200)
    expect((await revised.json()).record.revision).toBe(2)

    expect(
      (
        await post({
          action: 'records.put',
          plugin: 'example.health-check',
          definition: 'health-note',
          key: 'first',
          data: { note: 'stale writer' },
          expectedRevision: 1,
        })
      ).status,
    ).toBe(409)

    const invalid = await post({
      action: 'records.put',
      plugin: 'example.health-check',
      definition: 'health-note',
      key: 'second',
      data: { count: 3 },
    })
    expect(invalid.status).toBe(422)

    expect(
      (
        await post({
          action: 'records.put',
          plugin: 'example.health-check',
          definition: 'no-such-definition',
          key: 'x',
          data: {},
        })
      ).status,
    ).toBe(404)

    const got = await post({
      action: 'records.get',
      plugin: 'example.health-check',
      definition: 'health-note',
      key: 'first',
    })
    expect(got.status).toBe(200)
    expect((await got.json()).record.data).toEqual({ note: 'hello again', count: 2 })

    const listed = await post({
      action: 'records.list',
      plugin: 'example.health-check',
      definition: 'health-note',
    })
    expect((await listed.json()).records).toHaveLength(1)
  })

  it('inserts a contribution block into a layout through real layout validation', async () => {
    await enableExample()
    pools.set('page-layouts', [
      {
        id: 'layout-1',
        site: 'site-1',
        name: 'Home',
        path: '/',
        status: 'draft',
        themeId: 'neutral-starter',
        surface: 'page',
        slot: 'main',
        layoutVersion: 1,
        blocks: [],
        unknownBlocks: [],
        revision: 1,
      },
    ])
    const res = await post({
      action: 'editor.insert',
      layoutId: 'layout-1',
      contributionId: 'example.health-check.public-banner',
      props: { text: 'Inserted banner' },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.layout.revision).toBe(2)
    expect(body.block.component).toBe('extension.contribution')
    expect(JSON.parse(body.block.props.valuesJson)).toEqual({ text: 'Inserted banner' })

    const stored = pools.get('page-layouts')?.find((doc) => doc.id === 'layout-1')
    expect(stored.blocks).toHaveLength(1)
    expect(stored.revision).toBe(2)

    // The stable block ID makes a second insert of the same
    // contribution a conflict, never a silent overwrite.
    const duplicate = await post({
      action: 'editor.insert',
      layoutId: 'layout-1',
      contributionId: 'example.health-check.public-banner',
      props: { text: 'Again' },
    })
    expect(duplicate.status).toBe(409)
  })
})

describe('A07 surfaces — authority per role', () => {
  beforeEach(() => {
    pools.clear()
    pools.set('sites', [{ id: 'site-1', name: 'Site One' }])
  })

  it('site admin reads but every surface mutation is operator-only, with reason and recovery', async () => {
    asOperator()
    await enableExample()
    asSiteAdmin()
    expect((await post({ action: 'surfaces.list' })).status).toBe(200)
    for (const body of [
      {
        action: 'surfaces.place',
        slot: 'dashboard',
        contributionId: 'example.health-check.dashboard-card',
      },
      { action: 'surfaces.update', id: 'whatever', status: 'published' },
      { action: 'surfaces.remove', id: 'whatever' },
      {
        action: 'editor.insert',
        layoutId: 'layout-1',
        contributionId: 'example.health-check.public-banner',
        props: {},
      },
      {
        action: 'records.put',
        plugin: 'example.health-check',
        definition: 'health-note',
        key: 'k',
        data: { note: 'n' },
      },
      {
        action: 'records.remove',
        plugin: 'example.health-check',
        definition: 'health-note',
        key: 'k',
      },
    ]) {
      const res = await post(body)
      expect(res.status, JSON.stringify(body)).toBe(403)
      const denied = await res.json()
      expect(denied.error).toContain('operator-only')
      expect(denied.reason).toBeTruthy()
      expect(denied.recovery).toBeTruthy()
    }
  })

  it('subscribers are refused at the staff gate', async () => {
    asSubscriber()
    expect((await post({ action: 'surfaces.list' })).status).toBe(403)
    expect((await post({ action: 'records.list', plugin: 'p', definition: 'd' })).status).toBe(403)
  })
})

describe('A07 surface stores — unregistered collections fail closed', () => {
  it('reports store_unavailable (503) instead of empty truth at floor', async () => {
    const throwingPayload = {
      find: async () => {
        throw new Error("The collection with slug extension-surface-placements can't be found.")
      },
      create: async () => {
        throw new Error("The collection with slug extension-surface-placements can't be found.")
      },
      update: async () => {
        throw new Error("The collection with slug extension-surface-placements can't be found.")
      },
      delete: async () => {
        throw new Error("The collection with slug extension-surface-placements can't be found.")
      },
    }
    const service = new ExtensionSurfaceService({
      lifecycle: { records: () => [] },
      descriptors: () => new Map(),
      placements: new PayloadSurfacePlacementStore(throwingPayload),
      records: new PayloadCustomRecordStore(throwingPayload),
    })
    await expect(service.listPlacements()).rejects.toMatchObject({
      code: 'surface.store_unavailable',
      status: 503,
    })
    await expect(
      service.listRecords({ plugin: 'example.health-check', definition: 'health-note' }),
    ).rejects.toMatchObject({ code: 'records.store_unavailable', status: 503 })
  })
})
