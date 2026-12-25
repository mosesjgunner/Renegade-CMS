import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  GET as getAdmin,
  POST as postAdmin,
} from '../../src/app/(frontend)/api/admin/integrations/stock/route'
import {
  GET as getPicker,
  POST as postPicker,
} from '../../src/app/(frontend)/api/media/stock-library/route'

const siteA = randomUUID(),
  siteB = randomUUID()
const fixtureKey = 'fixture-never-real-stock-route-key'
const keySecret = randomBytes(32).toString('hex')
const originalKey = process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
const photo = {
  id: 456,
  url: 'https://www.pexels.com/photo/synthetic-456/',
  photographer: 'Fixture photographer',
  src: {
    large: 'https://images.pexels.com/photos/example.jpg',
    medium: 'https://images.pexels.com/photos/preview.jpg',
  },
}
let enabled = false
let pool: Pool
let user: Record<string, unknown> | null
let role = 'administrator'
const fetcher = vi.fn(
  async () =>
    new Response(JSON.stringify({ photos: [photo] }), {
      headers: { 'content-type': 'application/json' },
    }),
)
const mockPayload = {
  db: {
    get pool() {
      return pool
    },
  },
  collections: { 'media-assets': {}, 'media-jobs': {} },
  auth: async () => ({ user }),
  find: async (args: { collection: string }) => {
    if (args.collection === 'team-memberships')
      return { docs: [{ role, status: 'active', grants: [] }] }
    return { docs: [] }
  },
  count: async (args: {
    collection: string
    where: { id: { equals: string } }
    overrideAccess: boolean
    user: unknown
    disableErrors: boolean
  }) => {
    expect(args.collection).toBe('sites')
    expect(args.overrideAccess).toBe(false)
    expect(args.user).toBe(user)
    expect(args.disableErrors).toBe(true)
    const result = await pool.query('SELECT id FROM sites WHERE id=$1', [args.where.id.equals])
    return { totalDocs: result.rowCount }
  },
}
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({ getPayload: async () => mockPayload }))
vi.mock('@/modules/public/site-scope', () => ({
  samePublicOrigin: async (_payload: unknown, request: Request, requireOrigin: boolean) =>
    !requireOrigin || request.headers.get('origin') === 'https://fixture.test',
}))
vi.mock('@/modules/media/stock-media-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/media/stock-media-transport')>()),
  stockMediaTransport: () =>
    enabled ? { keySecret, fetcher, resolve: async () => [{ address: '93.184.216.34' }] } : null,
}))
const adminUser = () => ({
  id: 'fixture-admin',
  role: 'administrator',
  member: 'fixture-member',
  authorizedSiteIds: [siteA],
})
const editor = () => ({
  id: 'fixture-editor',
  role: 'staff',
  member: 'fixture-member',
  authorizedSiteIds: [siteA],
})
const adminUrl = 'https://fixture.test/api/admin/integrations/stock'
const pickerUrl = 'https://fixture.test/api/media/stock-library'
const request = (url: string, body: unknown, origin = 'https://fixture.test') =>
  new Request(url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const configure = () =>
  postAdmin(
    request(adminUrl, {
      siteId: siteA,
      action: 'configure',
      provider: 'stock.pexels',
      apiKey: fixtureKey,
    }),
  )
const verify = (connectionId: string, origin?: string) =>
  postAdmin(request(adminUrl, { siteId: siteA, action: 'test', connectionId }, origin))
const search = (connectionId: string, extra: Record<string, unknown> = {}, origin?: string) =>
  postPicker(
    request(
      pickerUrl,
      {
        siteId: siteA,
        provider: 'pexels',
        kind: 'image',
        query: 'mountains',
        connectionId,
        ...extra,
      },
      origin,
    ),
  )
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

describe('Stock routes (real DB, authenticated fixture and synthetic provider only)', () => {
  it('default disabled state never calls provider and saving does not verify', async () => {
    enabled = false
    user = adminUser()
    const response = await configure()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      connection: { status: 'unconfigured' },
      verificationAvailable: false,
    })
    const id = body.connection.id
    expect((await verify(id)).status).toBe(503)
    expect((await getPicker(new Request(`${pickerUrl}?siteId=${siteA}`))).status).toBe(503)
    expect((await search(id)).status).toBe(503)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('allows explicit scoped verification, cached retest and authorized search through HTTP', async () => {
    enabled = true
    user = adminUser()
    role = 'administrator'
    const body = await (await configure()).json()
    const id = body.connection.id
    expect(body.verificationAvailable).toBe(true)
    expect(fetcher).not.toHaveBeenCalled()
    expect((await verify(id, 'https://foreign.test')).status).toBe(403)
    user = editor()
    role = 'editor'
    expect((await verify(id)).status).toBe(403)
    expect((await search(id)).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
    user = adminUser()
    role = 'administrator'
    const verified = await (await verify(id)).json()
    expect(verified).toMatchObject({
      connection: { status: 'active' },
      verificationAvailable: true,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const deferred = await (await verify(id)).json()
    expect(deferred.connection).toMatchObject({
      status: 'active',
      verificationDeferred: true,
      lastHealthCheckAt: verified.connection.lastHealthCheckAt,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(await (await getAdmin(new Request(`${adminUrl}?siteId=${siteA}`))).json()).toMatchObject(
      { verificationAvailable: true },
    )
    user = editor()
    role = 'editor'
    expect(await (await getPicker(new Request(`${pickerUrl}?siteId=${siteA}`))).json()).toEqual({
      connections: [{ id, providerKey: 'stock.pexels', label: 'Pexels' }],
    })
    expect((await search(id, {}, 'https://foreign.test')).status).toBe(403)
    expect((await search(id, { siteId: siteB })).status).toBe(403)
    expect((await search(id, { apiKey: 'attacker-key' })).status).toBe(400)
    expect((await search(id, { provider: 'unsplash' })).status).toBe(400)
    const page = await (await search(id)).json()
    expect(page.results[0]).toMatchObject({ providerId: '456', creator: 'Fixture photographer' })
    expect(JSON.stringify(page)).not.toContain(photo.src.large)
    expect(JSON.stringify(page)).not.toContain(photo.src.medium)
    expect(JSON.stringify(page)).not.toContain(fixtureKey)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect((await (await search(id)).json()).cached).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
