import { randomBytes, randomUUID } from 'node:crypto'
import type { Payload, TypedUser } from 'payload'
import { Pool } from 'pg'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'

import { extensionCredentialBoundary } from '../../src/modules/extensions/provider-connection-admin'
import { PostgresProviderConnectionStore } from '../../src/modules/extensions/provider-connection-store'
import { createStockMediaPickerService } from '../../src/modules/media/stock-media-picker-service'
import {
  createStockProbeAdapter,
  PostgresStockSearchCache,
} from '../../src/modules/media/stock-media-search'

const siteA = randomUUID(),
  siteB = randomUUID()
const keySecret = randomBytes(32).toString('hex')
const fixtureKey = 'fixture-picker-never-real-provider-key'
const originalKey = process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
const resolve = async () => [{ address: '93.184.216.34' }]
const photo = {
  id: 456,
  url: 'https://www.pexels.com/photo/synthetic-456/',
  photographer: 'Fixture photographer',
  src: {
    large: 'https://images.pexels.com/photos/example.jpg',
    medium: 'https://images.pexels.com/photos/preview.jpg',
  },
}
const json = () =>
  new Response(JSON.stringify({ photos: [photo] }), {
    headers: { 'content-type': 'application/json' },
  })
let pool: Pool
let teamRole = 'editor'
let siteReadable = true
let moduleEnabled = true
const user = {
  id: 'fixture-editor',
  role: 'staff',
  member: 'fixture-member',
  authorizedSiteIds: [siteA],
} as unknown as TypedUser
const mockPayload = {
  db: {
    get pool() {
      return pool
    },
  },
  get collections() {
    return moduleEnabled ? { 'media-assets': {}, 'media-jobs': {} } : {}
  },
  find: async (args: { collection: string }) => {
    if (args.collection === 'team-memberships')
      return { docs: [{ role: teamRole, status: 'active', grants: [] }] }
    return { docs: [] }
  },
  count: async (args: {
    collection: string
    where: { id: { equals: string } }
    overrideAccess: boolean
    user: TypedUser
    disableErrors: boolean
  }) => {
    expect(args.collection).toBe('sites')
    expect(args.overrideAccess).toBe(false)
    expect(args.disableErrors).toBe(true)
    expect(args.user.id).toBeTruthy()
    if (!siteReadable) return { totalDocs: 0 }
    const result = await pool.query('SELECT id FROM sites WHERE id=$1', [args.where.id.equals])
    return { totalDocs: result.rowCount }
  },
} as unknown as Payload
const store = (siteId: string) =>
  new PostgresProviderConnectionStore(pool, extensionCredentialBoundary().cipher, {
    siteId,
    actorId: 'fixture-owner',
    authorize: async (id) => {
      if (id !== siteId) throw Error('denied')
    },
  })
const service = (fetcher: typeof fetch, actor: TypedUser | null = user, siteId = siteA) =>
  createStockMediaPickerService(mockPayload, actor, siteId, { keySecret, fetcher, resolve })
const input = (connectionId: string, query: string) => ({
  provider: 'pexels' as const,
  kind: 'image' as const,
  connectionId,
  query,
})

async function verified(siteId: string) {
  const c = await store(siteId).configure('stock.pexels', fixtureKey + '-' + randomUUID())
  const result = await store(siteId).testConnection(c.id, (credential) =>
    createStockProbeAdapter({
      provider: 'pexels',
      connectionId: c.id,
      siteId,
      credential,
      cache: new PostgresStockSearchCache(pool),
      keySecret,
      fetcher: async () => json(),
      resolve,
    }),
  )
  expect(result.status).toBe('active')
  return c.id
}

beforeAll(async () => {
  process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL = randomBytes(32).toString('base64url')
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  for (const siteId of [siteA, siteB])
    await pool.query(
      "INSERT INTO sites (id,name,slug,lifecycle) VALUES ($1::uuid,$1::text,$1::text,'active')",
      [siteId],
    )
})
afterAll(async () => {
  if (originalKey === undefined) delete process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
  else process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL = originalKey
  await pool.end()
})

describe('SP12C content-scoped picker service (fixture authority and transport, real PostgreSQL)', () => {
  it('keeps keys and download URLs private, uses one cache, and separates read from edit', async () => {
    teamRole = 'editor'
    const id = await verified(siteA)
    const fetcher = vi.fn(async () => json())
    const picker = service(fetcher as typeof fetch)
    const page = await picker.search(input(id, 'mountains'))
    expect(page.results[0]).toMatchObject({ providerId: '456', creator: 'Fixture photographer' })
    const token = page.results[0].selection
    const encoded = JSON.stringify(page)
    expect(encoded).not.toContain(fixtureKey)
    expect(encoded).not.toContain(photo.src.large)
    expect(encoded).not.toContain(photo.src.medium)
    const decoded = Buffer.from(token.split('.')[0], 'base64url').toString()
    expect(decoded).not.toContain(fixtureKey)
    expect(decoded).not.toContain(photo.src.large)
    expect((await picker.resolveForImport(token)).directUrl).toBe(photo.src.large)
    expect(fetcher).toHaveBeenCalledTimes(1)
    teamRole = 'moderator'
    expect((await picker.search(input(id, 'mountains'))).cached).toBe(true)
    await expect(picker.resolveForImport(token)).rejects.toMatchObject({ status: 403 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    teamRole = 'editor'
    await expect(
      service(fetcher as typeof fetch, { ...user, id: 'different-actor' }).resolveForImport(token),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      service(fetcher as typeof fetch, user, siteB).search(input(id, 'mountains')),
    ).rejects.toMatchObject({ status: 403 })
    const foreign = await verified(siteB)
    await expect(picker.search(input(foreign, 'mountains'))).rejects.toMatchObject({ status: 403 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('fails closed before provider calls for missing module, vault, site access and active connection', async () => {
    teamRole = 'editor'
    const id = (await store(siteA).configure('stock.pexels', fixtureKey)).id
    const fetcher = vi.fn(async () => json())
    expect(() => service(fetcher as typeof fetch, null)).toThrow(/denied/)
    moduleEnabled = false
    try {
      expect(() => service(fetcher as typeof fetch)).toThrow(/not enabled/)
    } finally {
      moduleEnabled = true
    }
    const saved = process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
    delete process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
    try {
      expect(() => service(fetcher as typeof fetch)).toThrow(/unavailable/)
    } finally {
      process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL = saved
    }
    await expect(
      service(fetcher as typeof fetch).search(input(id, 'unverified')),
    ).rejects.toMatchObject({ status: 403 })
    const active = await verified(siteA)
    siteReadable = false
    try {
      await expect(
        service(fetcher as typeof fetch).search(input(active, 'denied')),
      ).rejects.toMatchObject({ status: 403 })
    } finally {
      siteReadable = true
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses results if the native site grant or credential disappears during upstream I/O', async () => {
    teamRole = 'editor'
    const id = await verified(siteA)
    const lost = vi.fn(async () => {
      siteReadable = false
      return json()
    })
    try {
      await expect(
        service(lost as typeof fetch).search(input(id, 'lost grant')),
      ).rejects.toMatchObject({ status: 403 })
    } finally {
      siteReadable = true
    }
    expect(lost).toHaveBeenCalledTimes(1)
    const rotated = vi.fn(async () => {
      await store(siteA).configure('stock.pexels', fixtureKey + '-rotated')
      return json()
    })
    await expect(
      service(rotated as typeof fetch).search(input(id, 'lost key')),
    ).rejects.toMatchObject({ status: 403 })
    expect(rotated).toHaveBeenCalledTimes(1)
    const next = await verified(siteA)
    const disconnect = vi.fn(async () => {
      await store(siteA).disconnect(next)
      return json()
    })
    await expect(
      service(disconnect as typeof fetch).search(input(next, 'disconnect')),
    ).rejects.toMatchObject({ status: 403 })
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})
