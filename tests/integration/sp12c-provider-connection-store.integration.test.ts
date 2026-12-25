import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { EncryptedCredentialBoundary } from '../../src/modules/extensions/connection-runtime'
import { PostgresProviderConnectionStore } from '../../src/modules/extensions/provider-connection-store'
import { developmentEmailAdapter } from '../../src/modules/extensions/reference-adapters'
import type { ProviderAdapter } from '../../src/modules/extensions/contracts'
import { PostgresStockSearchCache } from '../../src/modules/media/stock-media-search'
import {
  searchStockPicker,
  resolveStockSelection,
} from '../../src/modules/media/stock-media-selection'

const siteA = randomUUID(),
  siteB = randomUUID()
const secret = randomBytes(32).toString('hex')
const keyring = { activeKeyId: 'v1', keys: { v1: randomBytes(32).toString('base64url') } }
const cipher = new EncryptedCredentialBoundary(keyring)
const fixtureKey = 'fixture-only-key'
let pool: Pool, freshPool: Pool
const scope = (siteId: string, manage = true) => ({
  siteId,
  actorId: 'fixture-operator',
  authorize: async (requestedSiteId: string, access: 'read' | 'manage') => {
    if (requestedSiteId !== siteId || (!manage && access === 'manage')) throw new Error('Denied')
  },
})
const storage = (siteId: string, db = pool, manage = true, boundary = cipher) =>
  new PostgresProviderConnectionStore(db, boundary, scope(siteId, manage))
const testAdapter = (
  provider: 'stock.pexels' | 'stock.pixabay',
  test: ProviderAdapter['test'] = async () => ({
    capabilities: [
      { key: 'media.stock.search', support: 'supported', observedAt: new Date().toISOString() },
    ],
  }),
): ProviderAdapter => ({
  ...developmentEmailAdapter,
  contract: { ...developmentEmailAdapter.contract, key: provider, group: 'Media' },
  test,
})
beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  freshPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  for (const siteId of [siteA, siteB]) {
    await pool.query(
      "INSERT INTO sites (id,name,slug,lifecycle) VALUES ($1::uuid,$1::text,$1::text,'active')",
      [siteId],
    )
  }
})
afterAll(async () => {
  await pool.end()
  await freshPool.end()
})

describe('SP-12C shared durable provider connection backing', () => {
  it('starts disabled; stores encrypted credentials and safe site projection atomically with audit', async () => {
    const a = storage(siteA),
      b = storage(siteB)
    expect(await a.list()).toEqual([])
    await expect(storage(siteA, pool, false).configure('stock.pexels', fixtureKey)).rejects.toThrow(
      /Denied/,
    )
    await expect(a.configure('stock.unsplash', fixtureKey)).rejects.toThrow(/Invalid/)
    const configured = await a.configure('stock.pexels', fixtureKey)
    expect(configured).toMatchObject({ status: 'unconfigured', scopes: [], capabilities: [] })
    expect(configured).not.toHaveProperty('credentialRef')
    const row = (
      await pool.query(
        'SELECT credential_envelope, credential_ref FROM extension_runtime_connections WHERE id=$1',
        [configured.id],
      )
    ).rows[0]
    expect(JSON.stringify(row)).not.toContain(fixtureKey)
    expect(row.credential_envelope).toMatchObject({ algorithm: 'aes-256-gcm', keyId: 'v1' })
    const internal = (await a.findConnection(siteA, configured.id))!
    expect(await a.credential(internal)).toBeNull()
    expect(await b.findConnection(siteA, configured.id)).toBeNull()
    expect(await b.findConnection(siteB, configured.id)).toBeNull()
    expect(await b.credential(internal)).toBeNull()
    await expect(b.disconnect(configured.id)).rejects.toThrow(/unavailable/)
    const tested = await a.testConnection(configured.id, (credential) => {
      expect(credential.apiKey).toBe(fixtureKey)
      return testAdapter('stock.pexels')
    })
    expect(tested).toMatchObject({ status: 'active', scopes: ['stock.search'] })
    const reload = storage(siteA, freshPool)
    const current = (await reload.findConnection(siteA, configured.id))!
    expect(await reload.credential(current)).toEqual({ apiKey: fixtureKey })
    expect(await reload.list()).toEqual([tested])
    const audits = (
      await pool.query(
        "SELECT action,subject,outcome FROM integration_audit_events WHERE site_id=$1 AND subject->>'connectionId'=$2 ORDER BY occurred_at",
        [siteA, configured.id],
      )
    ).rows
    expect(audits.map((row) => row.action)).toEqual(['connection.configured', 'connection.tested'])
    expect(JSON.stringify(audits)).not.toContain(fixtureKey)
    expect(JSON.stringify(audits)).not.toContain(row.credential_ref)
  })

  it('rejects cross-site credential swaps and missing encryption keys; key edit and disconnect revoke stale refs', async () => {
    const a = storage(siteA),
      b = storage(siteB)
    const target = await b.configure('stock.pexels', 'other-fixture-key')
    await b.testConnection(target.id, () => testAdapter('stock.pexels'))
    const active = await a.configure('stock.pexels', fixtureKey)
    await a.testConnection(active.id, () => testAdapter('stock.pexels'))
    const aRecord = (await a.findConnection(siteA, active.id))!
    const bRecord = (await b.findConnection(siteB, target.id))!
    expect(await b.credential({ ...bRecord, credentialRef: aRecord.credentialRef })).toBeNull()
    expect(await a.credential({ ...aRecord, providerKey: 'stock.pixabay' })).toBeNull()
    const wrongCipher = new EncryptedCredentialBoundary({
      activeKeyId: 'v2',
      keys: { v2: randomBytes(32).toString('base64url') },
    })
    await expect(storage(siteA, pool, true, wrongCipher).credential(aRecord)).rejects.toThrow(
      /decrypted/,
    )
    const rotated = await a.configure('stock.pexels', 'rotated-fixture-key')
    expect(rotated.id).toBe(active.id)
    expect(rotated.status).toBe('unconfigured')
    expect(await a.credential(aRecord)).toBeNull()
    await a.testConnection(active.id, () => testAdapter('stock.pexels'))
    const newRecord = (await a.findConnection(siteA, active.id))!
    expect(await a.credential(newRecord)).toEqual({ apiKey: 'rotated-fixture-key' })
    await a.disconnect(active.id)
    expect(await a.credential(newRecord)).toBeNull()
    expect((await a.list()).find((value) => value.id === active.id)).toMatchObject({
      status: 'disconnected',
      scopes: [],
      capabilities: [],
    })
    expect(
      (
        await pool.query(
          'SELECT credential_ref,credential_envelope FROM extension_runtime_connections WHERE id=$1',
          [active.id],
        )
      ).rows[0],
    ).toEqual({ credential_ref: null, credential_envelope: null })
  })

  it('does not hold a database client across test I/O; stale test cannot activate a rotated credential', async () => {
    const a = storage(siteA)
    const row = await a.configure('stock.pixabay', fixtureKey)
    let allowFinish!: () => void, entered!: () => void
    const started = new Promise<void>((r) => {
        entered = r
      }),
      release = new Promise<void>((r) => {
        allowFinish = r
      })
    const pending = a.testConnection(row.id, () =>
      testAdapter('stock.pixabay', async () => {
        entered()
        await release
        return {
          capabilities: [
            {
              key: 'media.stock.search',
              support: 'supported',
              observedAt: new Date().toISOString(),
            },
          ],
        }
      }),
    )
    await started
    await a.configure('stock.pixabay', 'rotated-fixture-key')
    allowFinish()
    await expect(pending).rejects.toThrow(/changed/)
    expect((await a.findConnection(siteA, row.id))?.status).toBe('unconfigured')
    const degraded = await a.testConnection(row.id, () =>
      testAdapter('stock.pixabay', async () => {
        throw new Error('credential=rotated-fixture-key')
      }),
    )
    expect(degraded.status).toBe('degraded')
    expect(JSON.stringify(degraded)).not.toContain('rotated-fixture-key')
    expect(await a.credential((await a.findConnection(siteA, row.id))!)).toBeNull()
  })

  it('preserves monetization-owned connections and does not grant capabilities on an incomplete fixture test', async () => {
    const legacy = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'provider_connections'",
    )
    expect(legacy.rows.map((row) => row.column_name)).toContain('provider_id')
    expect(legacy.rows.map((row) => row.column_name)).not.toContain('credential_envelope')
    const a = storage(siteB)
    const row = await a.configure('stock.pixabay', fixtureKey)
    const factory = vi.fn(() => testAdapter('stock.pixabay', async () => ({ capabilities: [] })))
    await expect(storage(siteB, pool, false).testConnection(row.id, factory)).rejects.toThrow(
      /Denied/,
    )
    expect(factory).not.toHaveBeenCalled()
    expect(await a.testConnection(row.id, factory)).toMatchObject({
      status: 'degraded',
      capabilities: [],
      scopes: [],
    })
    expect(await a.credential((await a.findConnection(siteB, row.id))!)).toBeNull()
  })

  it('connects the persisted runtime to signed stock search and rejects a revoked selection', async () => {
    const a = storage(siteA),
      row = await a.configure('stock.pixabay', fixtureKey)
    await a.testConnection(row.id, () => testAdapter('stock.pixabay'))
    const reloaded = storage(siteA, freshPool)
    const fetcher = vi.fn(async (url: string | URL) => {
      expect(new URL(String(url)).searchParams.get('key')).toBe(fixtureKey)
      return new Response(
        JSON.stringify({
          hits: [
            {
              id: 42,
              pageURL: 'https://pixabay.com/photos/fixture-42/',
              user: 'Fixture creator',
              largeImageURL: 'https://cdn.pixabay.com/photo/fixture.jpg',
              previewURL: 'https://cdn.pixabay.com/photo/preview.jpg',
            },
          ],
        }),
        { headers: { 'content-type': 'application/json' } },
      )
    })
    const ctx = { actorId: 'fixture-editor', siteId: siteA, secret }
    const deps = {
      cache: new PostgresStockSearchCache(freshPool),
      authorize: async (siteId: string) => {
        if (siteId !== siteA) throw new Error('Denied')
      },
      findConnection: reloaded.findConnection.bind(reloaded),
      credentials: reloaded,
      keySecret: secret,
      fetcher: fetcher as typeof fetch,
      resolve: async () => [{ address: '93.184.216.34' }],
    }
    const picker = await searchStockPicker(
      { siteId: siteA, connectionId: row.id, provider: 'pixabay', kind: 'image', query: 'fixture' },
      ctx,
      deps,
    )
    expect(picker.results[0]).toMatchObject({ providerId: '42' })
    expect(await resolveStockSelection(picker.results[0].selection, ctx, deps)).toMatchObject({
      providerId: '42',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    await a.disconnect(row.id)
    await expect(
      resolveStockSelection(picker.results[0].selection, ctx, deps),
    ).rejects.toMatchObject({ status: 403 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
