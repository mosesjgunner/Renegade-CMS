import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { EncryptedCredentialBoundary } from '../../src/modules/extensions/connection-runtime'
import { PostgresProviderConnectionStore } from '../../src/modules/extensions/provider-connection-store'
import {
  createStockProbeAdapter,
  PostgresStockSearchCache,
  searchStockMedia,
  STOCK_SEARCH_DAILY_LIMIT,
} from '../../src/modules/media/stock-media-search'
import type { StockProvider } from '../../src/modules/media/stock-media-contract'

const siteA = randomUUID(),
  siteB = randomUUID()
const keySecret = randomBytes(32).toString('hex')
const cipher = new EncryptedCredentialBoundary({
  activeKeyId: 'v1',
  keys: { v1: randomBytes(32).toString('base64url') },
})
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
const image = {
  id: 123,
  pageURL: 'https://pixabay.com/photos/synthetic-123/',
  user: 'Fixture creator',
  largeImageURL: 'https://cdn.pixabay.com/photo/example.jpg',
  previewURL: 'https://cdn.pixabay.com/photo/preview.jpg',
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
let pool: Pool, secondPool: Pool
const store = (siteId: string, db = pool) =>
  new PostgresProviderConnectionStore(db, cipher, {
    siteId,
    actorId: 'probe-fixture',
    authorize: async (id) => {
      if (id !== siteId) throw Error('Denied')
    },
  })
const budgetKey = (provider: StockProvider, apiKey: string) =>
  createHmac('sha256', keySecret)
    .update(JSON.stringify(['stock-budget:v1', provider, apiKey]))
    .digest('hex')
const probe =
  (
    provider: StockProvider,
    siteId: string,
    connectionId: string,
    fetcher: typeof fetch,
    db = pool,
    lookup = resolve,
  ) =>
  (credential: { apiKey: string }) =>
    createStockProbeAdapter({
      provider,
      siteId,
      connectionId,
      credential,
      cache: new PostgresStockSearchCache(db),
      keySecret,
      fetcher,
      resolve: lookup,
    })
const searchDeps = (siteId: string, fetcher: typeof fetch) => ({
  cache: new PostgresStockSearchCache(secondPool),
  keySecret,
  fetcher,
  resolve,
  authorize: async (requestedSite: string) => {
    if (requestedSite !== siteId) throw Error('Denied')
  },
  findConnection: (site: string, id: string) => store(siteId, secondPool).findConnection(site, id),
  credentials: store(siteId, secondPool),
})
const fixtureKey = (provider: StockProvider) => `fixture-${provider}-${randomUUID()}`

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  secondPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  for (const site of [siteA, siteB])
    await pool.query(
      "INSERT INTO sites (id,name,slug,lifecycle) VALUES($1::uuid,$1::text,$1::text,'active')",
      [site],
    )
})
afterAll(async () => {
  await pool.end()
  await secondPool.end()
})

describe('SP-12C shared, unregistered stock verification adapter (fixture transport only)', () => {
  for (const provider of ['pexels', 'pixabay'] as const) {
    it(`verifies ${provider} only from a fresh usable response; shares cache and quota with normal search`, async () => {
      const key = fixtureKey(provider),
        connection = await store(siteA).configure(`stock.${provider}`, key)
      const fetcher = vi.fn(async (url: URL | string, init?: RequestInit) => {
        const u = new URL(String(url))
        expect(u.origin).toBe(
          provider === 'pexels' ? 'https://api.pexels.com' : 'https://pixabay.com',
        )
        expect(u.pathname).toBe(provider === 'pexels' ? '/v1/search' : '/api/')
        expect(u.searchParams.get(provider === 'pexels' ? 'query' : 'q')).toBe('landscape')
        if (provider === 'pexels') {
          expect(new Headers(init?.headers).get('Authorization')).toBe(key)
          expect(u.searchParams.has('key')).toBe(false)
        } else {
          expect(u.searchParams.get('key')).toBe(key)
          expect(u.searchParams.get('safesearch')).toBe('true')
        }
        return provider === 'pexels' ? json({ photos: [photo] }) : json({ hits: [image] })
      })
      expect(
        await store(siteA).testConnection(
          connection.id,
          probe(provider, siteA, connection.id, fetcher as typeof fetch),
        ),
      ).toMatchObject({
        status: 'active',
        capabilities: [{ key: 'media.stock.search', support: 'supported' }],
      })
      const result = await searchStockMedia(
        { provider, siteId: siteA, connectionId: connection.id, kind: 'image', query: 'landscape' },
        searchDeps(siteA, fetcher as typeof fetch),
      )
      expect(result.cached).toBe(true)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(
        (
          await pool.query('SELECT used FROM stock_media_search_budget WHERE account_key=$1', [
            budgetKey(provider, key),
          ])
        ).rows[0].used,
      ).toBe(1)
      const prior = (await store(siteA).list()).find((item) => item.id === connection.id)!
      const before = (
        await pool.query(
          'SELECT revision, tested_at FROM extension_runtime_connections WHERE id=$1',
          [connection.id],
        )
      ).rows[0]
      const deferred = await store(siteA, secondPool).testConnection(
        connection.id,
        probe(provider, siteA, connection.id, fetcher as typeof fetch, secondPool),
      )
      expect(deferred).toEqual({ ...prior, verificationDeferred: true })
      expect(
        (
          await pool.query(
            'SELECT revision, tested_at FROM extension_runtime_connections WHERE id=$1',
            [connection.id],
          )
        ).rows[0],
      ).toEqual(before)
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM integration_audit_events WHERE site_id=$1 AND action='connection.tested' AND subject->>'connectionId'=$2",
            [siteA, connection.id],
          )
        ).rows[0].count,
      ).toBe(1)
      // Re-entering the same key creates a new unverified credential reference.
      // The cached result cannot be promoted to a new external-health proof.
      await store(siteA).configure(`stock.${provider}`, key)
      expect(
        await store(siteA).testConnection(
          connection.id,
          probe(provider, siteA, connection.id, fetcher as typeof fetch, secondPool),
        ),
      ).toMatchObject({
        status: 'unconfigured',
        capabilities: [],
        lastHealthCheckAt: null,
        verificationDeferred: true,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
    })
  }
  it('rechecks current authority and revision before reporting a cached result', async () => {
    const key = fixtureKey('pexels')
    const c = await store(siteA).configure('stock.pexels', key)
    const fetcher = vi.fn(async () => json({ photos: [photo] }))
    await store(siteA).testConnection(c.id, probe('pexels', siteA, c.id, fetcher as typeof fetch))
    let checks = 0
    const denied = new PostgresProviderConnectionStore(secondPool, cipher, {
      siteId: siteA,
      actorId: 'probe-deferred-fixture',
      authorize: async (_site, action) => {
        if (action === 'manage' && ++checks === 2) throw Error('Denied after cache lookup')
      },
    })
    await expect(
      denied.testConnection(c.id, probe('pexels', siteA, c.id, fetcher as typeof fetch)),
    ).rejects.toThrow(/Denied after cache lookup/)
    expect((await store(siteA).findConnection(siteA, c.id))?.status).toBe('active')
    checks = 0
    const rotated = new PostgresProviderConnectionStore(secondPool, cipher, {
      siteId: siteA,
      actorId: 'probe-rotating-fixture',
      authorize: async (_site, action) => {
        if (action === 'manage' && ++checks === 2)
          await store(siteA).configure('stock.pexels', fixtureKey('pexels'))
      },
    })
    await expect(
      rotated.testConnection(c.id, probe('pexels', siteA, c.id, fetcher as typeof fetch)),
    ).rejects.toThrow(/changed/)
    expect(await store(siteA).findConnection(siteA, c.id)).toMatchObject({
      status: 'unconfigured',
      lastHealthCheckAt: null,
      capabilities: [],
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('rejects wrong site/connection binding before transport and denies a missing budget', async () => {
    const key = fixtureKey('pexels')
    const connection = await store(siteA).configure('stock.pexels', key)
    const fetcher = vi.fn(async () => json({ photos: [photo] }))
    expect(
      await store(siteA).testConnection(
        connection.id,
        probe('pexels', siteB, connection.id, fetcher as typeof fetch),
      ),
    ).toMatchObject({ status: 'degraded' })
    expect(
      await store(siteA).testConnection(
        connection.id,
        probe('pexels', siteA, randomUUID(), fetcher as typeof fetch),
      ),
    ).toMatchObject({ status: 'degraded' })
    expect(fetcher).not.toHaveBeenCalled()
    await pool.query(
      "INSERT INTO stock_media_search_budget(account_key,window_until,used,blocked_until) VALUES($1,now()+interval '24 hours',$2,now())",
      [budgetKey('pexels', key), STOCK_SEARCH_DAILY_LIMIT],
    )
    expect(
      await store(siteA).testConnection(
        connection.id,
        probe('pexels', siteA, connection.id, fetcher as typeof fetch),
      ),
    ).toMatchObject({ status: 'degraded' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('honors provider 429 cooldown across sites and never publishes a key or raw error', async () => {
    const key = fixtureKey('pixabay')
    const a = await store(siteA).configure('stock.pixabay', key)
    const b = await store(siteB).configure('stock.pixabay', key)
    const fetcher = vi.fn(async () => json({ error: key }, 429, { 'retry-after': '7200' }))
    const result = await store(siteA).testConnection(
      a.id,
      probe('pixabay', siteA, a.id, fetcher as typeof fetch),
    )
    expect(result).toMatchObject({ status: 'degraded', capabilities: [] })
    expect(JSON.stringify(result)).not.toContain(key)
    const budget = (
      await pool.query(
        'SELECT blocked_until,used FROM stock_media_search_budget WHERE account_key=$1',
        [budgetKey('pixabay', key)],
      )
    ).rows[0]
    expect(new Date(budget.blocked_until).getTime() - Date.now()).toBeGreaterThan(7100 * 1000)
    expect(
      await store(siteB).testConnection(
        b.id,
        probe('pixabay', siteB, b.id, fetcher as typeof fetch),
      ),
    ).toMatchObject({ status: 'degraded' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('fails closed for redirects, unsafe DNS, invalid JSON/metadata, and empty results', async () => {
    for (const response of [
      () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret' } }),
      () => new Response('invalid', { headers: { 'content-type': 'application/json' } }),
      () =>
        json({
          photos: [
            { ...photo, src: { ...photo.src, large: 'https://unknown.example.test/secret' } },
          ],
        }),
      () => json({ photos: [] }),
      () => json({ photos: [photo] }, 401),
    ]) {
      const key = fixtureKey('pexels'),
        c = await store(siteA).configure('stock.pexels', key)
      const fetcher = vi.fn(async () => response())
      expect(
        await store(siteA).testConnection(
          c.id,
          probe('pexels', siteA, c.id, fetcher as typeof fetch),
        ),
      ).toMatchObject({ status: 'degraded', capabilities: [] })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
    const c = await store(siteA).configure('stock.pexels', fixtureKey('pexels'))
    const fetcher = vi.fn(async () => json({ photos: [photo] }))
    expect(
      await store(siteA).testConnection(
        c.id,
        probe('pexels', siteA, c.id, fetcher as typeof fetch, pool, async () => [
          { address: '127.0.0.1' },
        ]),
      ),
    ).toMatchObject({ status: 'degraded', capabilities: [] })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('leaves a rotated key unconfigured when the old fixture probe finishes late', async () => {
    const c = await store(siteA).configure('stock.pexels', fixtureKey('pexels'))
    let start!: () => void, finish!: () => void
    const began = new Promise<void>((r) => {
      start = r
    })
    const release = new Promise<void>((r) => {
      finish = r
    })
    const fetcher = vi.fn(async () => {
      start()
      await release
      return json({ photos: [photo] })
    })
    const pending = store(siteA).testConnection(
      c.id,
      probe('pexels', siteA, c.id, fetcher as typeof fetch),
    )
    await began
    await store(siteA).configure('stock.pexels', fixtureKey('pexels'))
    finish()
    await expect(pending).rejects.toThrow(/changed/)
    expect(await store(siteA).findConnection(siteA, c.id)).toMatchObject({
      status: 'unconfigured',
      capabilities: [],
    })
  })
})
