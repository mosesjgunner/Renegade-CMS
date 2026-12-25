import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET, POST } from '../../src/app/(frontend)/api/admin/integrations/stock/route'
import { extensionCredentialBoundary } from '../../src/modules/extensions/provider-connection-admin'

const siteA = randomUUID(),
  siteB = randomUUID(),
  siteC = randomUUID()
const fixtureKey = 'fixture-never-real-provider-key'
let pool: Pool
let user: Record<string, unknown> | null
let teamRole = 'administrator'
let originAllowed = true
let siteReadAllowed = true
const mockPayload = {
  db: {
    get pool() {
      return pool
    },
  },
  auth: async () => ({ user }),
  // Fixture authentication/grants, real database persistence.
  find: async (args: { collection: string }) => {
    if (args.collection === 'team-memberships')
      return { docs: [{ role: teamRole, status: 'active', grants: [] }] }
    return { docs: [] }
  },
  count: async (args: {
    collection: string
    where: { id: { equals: string } }
    overrideAccess?: boolean
    user?: unknown
    disableErrors?: boolean
  }) => {
    if (args.collection === 'sites') {
      // A privileged read must not bypass the collection access gate.
      expect(args.overrideAccess).toBe(false)
      expect(args.user).toBe(user)
      expect(args.disableErrors).toBe(true)
      if (!siteReadAllowed) return { totalDocs: 0 }
      const result = await pool.query('SELECT id FROM sites WHERE id=$1', [args.where.id.equals])
      return { totalDocs: result.rowCount }
    }
    throw Error('Unexpected collection')
  },
}
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({ getPayload: async () => mockPayload }))
vi.mock('@/modules/public/site-scope', () => ({
  samePublicOrigin: async (_payload: unknown, request: Request, requireOrigin: boolean) =>
    originAllowed && (!requireOrigin || request.headers.get('origin') === 'https://fixture.test'),
}))
const url = 'https://fixture.test/api/admin/integrations/stock'
const get = (siteId: string) => GET(new Request(`${url}?siteId=${siteId}`))
const post = (body: unknown, origin = 'https://fixture.test') =>
  POST(
    new Request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const configure = (siteId: string, provider = 'stock.pexels') =>
  post({ action: 'configure', siteId, provider, apiKey: fixtureKey })
const originalKey = process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
beforeAll(async () => {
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
const admin = () => ({
  id: 'fixture-admin',
  role: 'administrator',
  member: 'fixture-member',
  authorizedSiteIds: [siteA, siteB],
})
describe('Stock connection admin routes (real DB, fixture auth and origin; no provider calls)', () => {
  it('fails closed without the independent vault, and never uses another secret', async () => {
    delete process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
    user = admin()
    expect(await (await get(siteA)).json()).toMatchObject({
      connections: [],
      canManage: true,
      encryptionConfigured: false,
      verificationAvailable: false,
    })
    expect((await configure(siteA)).status).toBe(503)
    expect(
      extensionCredentialBoundary({
        PAYLOAD_SECRET: 'fixture',
        AI_CREDENTIAL_KEY_BASE64URL: randomBytes(32).toString('base64url'),
      }).configured,
    ).toBe(false)
    expect(
      extensionCredentialBoundary({ EXTENSION_CREDENTIAL_KEY_BASE64URL: 'A'.repeat(42) + 'B' })
        .configured,
    ).toBe(false)
  })
  it('rejects strangers, foreign sites, wrong origin and contributor management', async () => {
    process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL = randomBytes(32).toString('base64url')
    user = null
    expect((await get(siteA)).status).toBe(403)
    expect((await configure(siteA)).status).toBe(403)
    user = admin()
    expect((await get(siteC)).status).toBe(403)
    expect(
      (
        await post(
          { action: 'configure', siteId: siteA, provider: 'stock.pexels', apiKey: fixtureKey },
          'https://foreign.test',
        )
      ).status,
    ).toBe(403)
    originAllowed = false
    expect((await configure(siteA)).status).toBe(403)
    originAllowed = true
    teamRole = 'author'
    expect(await (await get(siteA)).json()).toMatchObject({ canManage: false })
    expect((await configure(siteA)).status).toBe(403)
    user = { ...admin(), role: 'owner', member: 'fixture-member', isGlobalOwner: false }
    expect((await configure(siteA)).status).toBe(403)
    teamRole = 'administrator'
    user = admin()
    expect((await configure(siteA, 'stock.unsplash')).status).toBe(400)
    expect((await post({ action: 'test', siteId: siteA })).status).toBe(400)
    expect(
      (
        await post({
          action: 'configure',
          siteId: siteA,
          provider: 'stock.pexels',
          apiKey: 'A'.repeat(5000),
        })
      ).status,
    ).toBe(400)
    expect(await (await get(siteA)).json()).toMatchObject({ connections: [] })
  })
  it('rejects a site denied by the native Sites read gate even with a grant', async () => {
    user = admin()
    teamRole = 'administrator'
    siteReadAllowed = false
    try {
      expect((await get(siteA)).status).toBe(403)
      expect((await configure(siteA)).status).toBe(403)
    } finally {
      siteReadAllowed = true
    }
  })
  it('saves a real encrypted row without returning the key; isolates sites; disconnects even without vault', async () => {
    user = admin()
    const saved = await configure(siteA)
    expect(saved.status).toBe(200)
    expect(saved.headers.get('cache-control')).toBe('private, no-store')
    const receipt = await saved.json()
    expect(receipt).toMatchObject({
      connection: { status: 'unconfigured', scopes: [], capabilities: [] },
      verificationAvailable: false,
    })
    const id = receipt.connection.id
    expect(JSON.stringify(receipt)).not.toContain(fixtureKey)
    expect(receipt.connection).not.toHaveProperty('credentialRef')
    const stored = (
      await pool.query(
        'SELECT credential_envelope, credential_ref FROM extension_runtime_connections WHERE id=$1',
        [id],
      )
    ).rows[0]
    expect(JSON.stringify(stored)).not.toContain(fixtureKey)
    expect(extensionCredentialBoundary().cipher.decrypt(stored.credential_envelope)).toMatchObject({
      apiKey: fixtureKey,
      siteId: siteA,
    })
    expect(await (await get(siteB)).json()).toMatchObject({ connections: [] })
    expect((await post({ action: 'disconnect', siteId: siteB, connectionId: id })).status).toBe(403)
    delete process.env.EXTENSION_CREDENTIAL_KEY_BASE64URL
    expect((await post({ action: 'disconnect', siteId: siteA, connectionId: id })).status).toBe(200)
    const disconnected = (
      await pool.query(
        'SELECT credential_envelope, credential_ref,status FROM extension_runtime_connections WHERE id=$1',
        [id],
      )
    ).rows[0]
    expect(disconnected).toEqual({
      credential_envelope: null,
      credential_ref: null,
      status: 'disconnected',
    })
  })
})
