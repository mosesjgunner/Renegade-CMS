import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  EncryptedCredentialBoundary,
  ProviderConnectionRuntime,
  type CredentialEnvelope,
  type ProviderConnection,
} from '../../src/modules/extensions/connection-runtime'
import {
  PostgresStockSearchCache,
  searchStockMedia,
  STOCK_SEARCH_DAILY_LIMIT,
} from '../../src/modules/media/stock-media-search'

import {
  searchStockPicker,
  resolveStockSelection,
} from '../../src/modules/media/stock-media-selection'
import { STOCK_POLICY_VERSION } from '../../src/modules/media/stock-media-contract'

let pool: Pool
let restartedPool: Pool
const secret = randomBytes(32).toString('hex')
const fixtureKey = 'fixture-only-key-never-real'
const hash = (parts: unknown[]) =>
  createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex')
const keyFor = (
  row: ProviderConnection,
  provider: 'pexels' | 'pixabay',
  query: string,
  key = fixtureKey,
) =>
  hash([
    'stock-cache:v1',
    STOCK_POLICY_VERSION,
    row.siteId,
    row.id,
    hash(['stock-budget:v1', provider, key]),
    provider,
    'image',
    query,
    1,
  ])

const scope = randomUUID()
const keyring = { activeKeyId: 'v1', keys: { v1: randomBytes(32).toString('base64url') } }
const envelopes = new Map<string, CredentialEnvelope>()
const runtime = new ProviderConnectionRuntime(
  [],
  {
    async put(id, envelope) {
      envelopes.set(id, envelope)
      return id
    },
    async get(ref) {
      return envelopes.get(ref) ?? null
    },
    async delete(ref) {
      envelopes.delete(ref)
    },
  },
  new EncryptedCredentialBoundary(keyring),
)
const connection = (
  provider: 'pexels' | 'pixabay',
  siteId: string,
  id: string,
): ProviderConnection => ({
  id,
  siteId,
  providerKey: `stock.${provider}`,
  externalAccountId: id,
  label: 'Synthetic stock connection',
  status: 'active',
  credentialRef: id,
  encryptedSecretRef: null,
  scopes: ['stock.search'],
  expiresAt: null,
  refreshMetadata: null,
  capabilities: [
    { key: 'media.stock.search', support: 'supported', observedAt: '2026-12-24T00:00:00.000Z' },
  ],
  lastHealthCheckAt: null,
  lastError: null,
  auditEventIds: [],
})
async function configured(
  provider: 'pexels' | 'pixabay',
  siteId: string,
  id: string,
  key = fixtureKey,
) {
  envelopes.set(id, new EncryptedCredentialBoundary(keyring).encrypt({ apiKey: key }))
  return connection(provider, siteId, id)
}
const resolve = async () => [{ address: '93.184.216.34' }]
const image = {
  id: 123,
  pageURL: 'https://pixabay.com/photos/synthetic-123/',
  user: 'Fixture creator',
  largeImageURL: 'https://cdn.pixabay.com/photo/example.jpg',
  previewURL: 'https://cdn.pixabay.com/photo/preview.jpg',
}
const photo = {
  id: 456,
  url: 'https://www.pexels.com/photo/synthetic-456/',
  photographer: 'Fixture photographer',
  src: {
    large: 'https://images.pexels.com/photos/example.jpg',
    medium: 'https://images.pexels.com/photos/preview.jpg',
  },
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const deps = (cache: PostgresStockSearchCache, row: ProviderConnection, fetcher: typeof fetch) => ({
  cache,
  authorize: async (siteId: string) => {
    if (siteId !== row.siteId) throw new Error('Permission denied')
  },
  findConnection: async (_siteId: string, _id: string) => row,
  credentials: runtime,
  keySecret: secret,
  fetcher,
  resolve,
})
const request = (row: ProviderConnection, provider: 'pixabay' | 'pexels', query: string) => ({
  siteId: row.siteId,
  connectionId: row.id,
  provider,
  kind: 'image' as const,
  query,
})
beforeAll(() => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  restartedPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
})
afterAll(async () => {
  await pool.end()
  await restartedPool.end()
})

describe('SP12C durable stock search', () => {
  it('caches for 24h across independent pools and separates site, connection, and rotated key', async () => {
    const a = await configured('pixabay', scope + 'a', scope + 'conn-a')
    const b = await configured('pixabay', scope + 'b', scope + 'conn-b')
    const sameSite = await configured('pixabay', scope + 'a', scope + 'conn-c')
    const fetcher = vi.fn(async (url: URL | string) => {
      const target = new URL(String(url))
      expect(target.origin).toBe('https://pixabay.com')
      expect(target.pathname).toBe('/api/')
      expect(target.searchParams.get('key')).toBe(fixtureKey)
      expect(target.searchParams.get('safesearch')).toBe('true')
      return json({ hits: [image] })
    })
    const cache = new PostgresStockSearchCache(pool)
    const other = new PostgresStockSearchCache(restartedPool)
    const input = request(a, 'pixabay', 'mountains')
    expect(await searchStockMedia(input, deps(cache, a, fetcher as typeof fetch))).toMatchObject({
      cached: false,
      results: [{ providerId: '123' }],
    })
    expect(await searchStockMedia(input, deps(other, a, fetcher as typeof fetch))).toMatchObject({
      cached: true,
      results: [{ providerId: '123' }],
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(
      (
        await searchStockMedia(
          request(b, 'pixabay', 'mountains'),
          deps(other, b, fetcher as typeof fetch),
        )
      ).cached,
    ).toBe(false)
    expect(
      (
        await searchStockMedia(
          request(sameSite, 'pixabay', 'mountains'),
          deps(other, sameSite, fetcher as typeof fetch),
        )
      ).cached,
    ).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(3)
    const rotated = await configured('pixabay', a.siteId, a.id, 'rotated-fixture-key')
    const rotatedFetch = vi.fn(async () => json({ hits: [image] }))
    expect(
      (await searchStockMedia(input, deps(other, rotated, rotatedFetch as typeof fetch))).cached,
    ).toBe(false)
    expect(rotatedFetch).toHaveBeenCalledTimes(1)
    const rows = await pool.query(
      'SELECT cache_key, results, EXTRACT(epoch FROM (valid_until-now())) AS remaining FROM stock_media_search_cache WHERE cache_key = ANY($1)',
      [
        [
          keyFor(a, 'pixabay', 'mountains'),
          keyFor(b, 'pixabay', 'mountains'),
          keyFor(sameSite, 'pixabay', 'mountains'),
          keyFor(rotated, 'pixabay', 'mountains', 'rotated-fixture-key'),
        ],
      ],
    )
    expect(rows.rows).toHaveLength(4)
    expect(
      rows.rows.every((row) => Number(row.remaining) > 86300 && Number(row.remaining) <= 86400),
    ).toBe(true)
    expect(JSON.stringify(rows.rows)).not.toContain(fixtureKey)
    expect(JSON.stringify(rows.rows)).not.toContain('mountains')
  })

  it('prevents concurrent identical searches from duplicating requests and does not block ordinary SQL', async () => {
    const row = await configured('pexels', scope + 'c', scope + 'conn-d')
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      started = resolve
    })
    const fetcher = vi.fn(async (url: URL | string, init?: RequestInit) => {
      expect(new URL(String(url)).pathname).toBe('/v1/search')
      expect(new Headers(init?.headers).get('authorization')).toBe(fixtureKey)
      started()
      await waiting
      return json({ photos: [photo] })
    })
    const input = request(row, 'pexels', 'ocean')
    const first = searchStockMedia(
      input,
      deps(new PostgresStockSearchCache(pool), row, fetcher as typeof fetch),
    )
    await entered
    try {
      await expect(
        searchStockMedia(
          input,
          deps(new PostgresStockSearchCache(restartedPool), row, fetcher as typeof fetch),
        ),
      ).rejects.toMatchObject({ status: 409 })
      expect((await pool.query('SELECT 1 AS available')).rows[0].available).toBe(1)
    } finally {
      release()
    }
    expect((await first).cached).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('refuses revoked or wrong-site credentials even for an old cached search and sanitizes errors', async () => {
    const row = await configured('pixabay', scope + 'd', scope + 'conn-e')
    const fetcher = vi.fn(async () => json({ hits: [image] }))
    const cache = new PostgresStockSearchCache(pool)
    const input = request(row, 'pixabay', 'lake')
    await searchStockMedia(input, deps(cache, row, fetcher as typeof fetch))
    await expect(
      searchStockMedia(input, deps(cache, { ...row, status: 'revoked' }, fetcher as typeof fetch)),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      searchStockMedia(
        { ...input, siteId: scope + 'elsewhere' },
        { ...deps(cache, row, fetcher as typeof fetch), authorize: async () => undefined },
      ),
    ).rejects.toMatchObject({ status: 403 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const bad = vi.fn(async () => {
      throw new Error(`url?key=${fixtureKey}`)
    })
    await expect(
      searchStockMedia({ ...input, query: 'different' }, deps(cache, row, bad as typeof fetch)),
    ).rejects.toMatchObject({ status: 502, message: 'Stock-media search could not be completed.' })
  })

  it('refreshes expired cached results, refuses redirects, and shares provider cooldown without sharing results', async () => {
    const row = await configured(
      'pixabay',
      scope + 'expiry',
      scope + 'conn-expiry',
      'fixture-expiry-key',
    )
    const sibling = await configured(
      'pixabay',
      scope + 'sibling',
      scope + 'conn-sibling',
      'fixture-expiry-key',
    )
    const cache = new PostgresStockSearchCache(pool)
    const input = request(row, 'pixabay', 'expiry')
    const fetcher = vi.fn(async () => json({ hits: [{ ...image, id: 9571 }] }))
    const source = deps(cache, row, fetcher as typeof fetch)
    await searchStockMedia(input, source)
    await pool.query(
      "UPDATE stock_media_search_cache SET valid_until = now()-interval '1 second', lease_until = now()-interval '1 second' WHERE cache_key = $1",
      [keyFor(row, 'pixabay', 'expiry', 'fixture-expiry-key')],
    )
    expect((await searchStockMedia(input, source)).cached).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(2)
    const redirected = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example/collect' } }),
    )
    await expect(
      searchStockMedia(
        { ...input, query: 'redirect' },
        deps(cache, row, redirected as typeof fetch),
      ),
    ).rejects.toMatchObject({ status: 502 })
    expect(redirected).toHaveBeenCalledTimes(1)
    const rate = vi.fn(
      async () => new Response('quota', { status: 429, headers: { 'retry-after': '120' } }),
    )
    await expect(
      searchStockMedia({ ...input, query: 'rate' }, deps(cache, row, rate as typeof fetch)),
    ).rejects.toMatchObject({ status: 429 })
    const never = vi.fn(async () => json({ hits: [image] }))
    await expect(
      searchStockMedia(
        request(sibling, 'pixabay', 'rate'),
        deps(cache, sibling, never as typeof fetch),
      ),
    ).rejects.toMatchObject({ status: 429 })
    expect(never).not.toHaveBeenCalled()
    expect((await searchStockMedia(input, source)).cached).toBe(true)
  })

  it('refuses reflected provider keys and checks actor permission before connection or cache reads', async () => {
    const row = await configured(
      'pixabay',
      scope + 'redaction',
      scope + 'conn-redaction',
      'reflect-fixture-key',
    )
    const input = request(row, 'pixabay', 'redaction')
    const cache = new PostgresStockSearchCache(pool)
    const reflected = vi.fn(async () =>
      json({
        hits: [
          {
            ...image,
            largeImageURL: 'https://cdn.pixabay.com/photo/example.jpg?key=reflect-fixture-key',
          },
        ],
      }),
    )
    await expect(
      searchStockMedia(input, deps(cache, row, reflected as typeof fetch)),
    ).rejects.toMatchObject({ status: 502 })
    expect(
      JSON.stringify((await pool.query('SELECT results FROM stock_media_search_cache')).rows),
    ).not.toContain('reflect-fixture-key')
    const lookup = vi.fn(async () => row)
    await expect(
      searchStockMedia(input, {
        ...deps(cache, row, reflected as typeof fetch),
        authorize: async () => {
          throw new Error('denied')
        },
        findConnection: lookup,
      }),
    ).rejects.toMatchObject({ status: 403 })
    expect(lookup).not.toHaveBeenCalled()
    expect(reflected).toHaveBeenCalledTimes(1)
  })

  it('reclaims expired leases, enforces durable account quota, and honors provider cooldown', async () => {
    const one = new PostgresStockSearchCache(pool)
    const two = new PostgresStockSearchCache(restartedPool)
    const key = randomBytes(32).toString('hex')
    const first = await one.claim(key)
    expect(first.state).toBe('claimed')
    await pool.query(
      "UPDATE stock_media_search_cache SET lease_until=now()-interval '1 second' WHERE cache_key=$1",
      [key],
    )
    const replacement = await two.claim(key)
    expect(replacement.state).toBe('claimed')
    if (first.state !== 'claimed' || replacement.state !== 'claimed')
      throw new Error('Missing lease')
    expect(await one.complete(key, first.token, [])).toBe(false)
    expect(await two.complete(key, replacement.token, [])).toBe(true)
    expect(await one.claim(key)).toEqual({ state: 'cached', results: [] })
    const account = randomBytes(32).toString('hex')
    const attempts = await Promise.all(
      Array.from({ length: STOCK_SEARCH_DAILY_LIMIT + 4 }, (_, i) =>
        (i % 2 ? one : two).reserve(account),
      ),
    )
    expect(attempts.filter(Boolean)).toHaveLength(STOCK_SEARCH_DAILY_LIMIT)
    const cooldownAccount = randomBytes(32).toString('hex')
    expect(await one.reserve(cooldownAccount)).toBe(true)
    await one.cooldown(cooldownAccount, 60)
    expect(await two.reserve(cooldownAccount)).toBe(false)
  })
})

describe('SP12C reviewed stock selection boundary', () => {
  it('projects only safe fields and rechecks actor, site, expiry, signature, connection and key', async () => {
    const row = await configured('pixabay', scope + 'picker', scope + 'picker-conn')
    const cache = new PostgresStockSearchCache(pool)
    const requestDeps = deps(cache, row, vi.fn(async () => json({ hits: [image] })) as typeof fetch)
    const input = request(row, 'pixabay', 'picker mountains')
    const context = { siteId: row.siteId, actorId: 'editor-a', secret }
    const now = Date.now()
    const picker = await searchStockPicker(input, context, requestDeps, now)
    const token = picker.results[0].selection
    expect(picker.results[0]).toMatchObject({ providerId: '123', policy: STOCK_POLICY_VERSION })
    const projection = JSON.stringify(picker)
    expect(projection).not.toContain(image.largeImageURL)
    expect(projection).not.toContain(image.previewURL)
    expect(projection).not.toContain(fixtureKey)
    const decoded = Buffer.from(token.split('.')[0], 'base64url').toString()
    expect(decoded).not.toContain(image.largeImageURL)
    expect(decoded).not.toContain(fixtureKey)
    expect(decoded).not.toContain('connectionBinding')
    expect(await resolveStockSelection(token, context, requestDeps, now)).toMatchObject({
      providerId: '123',
      directUrl: image.largeImageURL,
    })
    expect(requestDeps.fetcher).toHaveBeenCalledTimes(1)
    const bad = token[0] === 'a' ? 'b' : 'a'
    await expect(
      resolveStockSelection(bad + token.slice(1), context, requestDeps, now),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveStockSelection(token, { ...context, actorId: 'editor-b' }, requestDeps, now),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveStockSelection(token, { ...context, siteId: 'different-site' }, requestDeps, now),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveStockSelection(token, context, requestDeps, now + 300_000),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveStockSelection(
        token,
        context,
        {
          ...requestDeps,
          authorize: async () => {
            throw new Error('denied')
          },
        },
        now,
      ),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveStockSelection(
        token,
        context,
        { ...requestDeps, findConnection: async () => ({ ...row, status: 'revoked' as const }) },
        now,
      ),
    ).rejects.toMatchObject({ status: 403 })
    expect(requestDeps.fetcher).toHaveBeenCalledTimes(1)
    await configured('pixabay', row.siteId, row.id, 'rotated-fixture-key')
    await expect(resolveStockSelection(token, context, requestDeps, now)).rejects.toMatchObject({
      status: 409,
    })
    expect(requestDeps.fetcher).toHaveBeenCalledTimes(2)
    const refreshed = await searchStockPicker(input, context, requestDeps, now)
    await expect(
      resolveStockSelection(refreshed.results[0].selection, context, requestDeps, now),
    ).resolves.toMatchObject({ providerId: '123' })
  })

  it('refuses changed source metadata after a cached selection was reviewed', async () => {
    const row = await configured('pexels', scope + 'changed', scope + 'changed-conn')
    const cache = new PostgresStockSearchCache(pool)
    const input = request(row, 'pexels', 'changed source')
    const context = { siteId: row.siteId, actorId: 'editor-a', secret }
    const original = await searchStockPicker(
      input,
      context,
      deps(cache, row, async () => json({ photos: [photo] })),
      Date.now(),
    )
    await pool.query('DELETE FROM stock_media_search_cache WHERE cache_key = $1', [
      keyFor(row, 'pexels', input.query),
    ])
    await expect(
      resolveStockSelection(
        original.results[0].selection,
        context,
        deps(cache, row, async () =>
          json({ photos: [{ ...photo, photographer: 'Different creator' }] }),
        ),
      ),
    ).rejects.toMatchObject({ status: 409 })
  })
})
