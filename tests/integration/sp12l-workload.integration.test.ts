/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Opt-in SP-12L self-rehearsal workload for a disposable migrated database.
 * This is a fixture load probe, not a production or independent certification.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import { Pool } from 'pg'
import sharp from 'sharp'
import config from '@payload-config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import { installStarter } from '@/modules/starters/service'
import type { StarterId } from '@/modules/starters/contracts'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { loadConfig } from '@/modules/core/config'
import { POST as preflight } from '../../src/app/(frontend)/api/migration/legacy/preflight/route'
import { POST as execute } from '../../src/app/(frontend)/api/migration/legacy/execute/route'
import {
  EncryptedCredentialBoundary,
  ProviderConnectionRuntime,
  type CredentialEnvelope,
  type ProviderConnection,
} from '@/modules/extensions/connection-runtime'
import { PostgresStockSearchCache, searchStockMedia } from '@/modules/media/stock-media-search'

const enabled = process.env.SP12L_WORKLOAD === '1'
const kitIds: StarterId[] = [
  'local-services',
  'restaurant-cafe',
  'creator-portfolio',
  'publication-community',
  'agency-consulting',
  'podcast-media',
  'magazine',
  'retail-storefront',
  'professional-practice',
  'nonprofit',
]
const suffix = randomUUID().slice(0, 8)
let payload: Payload
let pool: Pool
let cookie: string
let media: Buffer
const keyring = {
  activeKeyId: 'fixture-v1',
  keys: { 'fixture-v1': randomBytes(32).toString('base64url') },
}
const encrypted = new EncryptedCredentialBoundary(keyring)
const envelopes = new Map<string, CredentialEnvelope>()
const runtime = new ProviderConnectionRuntime(
  [],
  {
    async put(id, envelope) {
      envelopes.set(id, envelope)
      return id
    },
    async get(id) {
      return envelopes.get(id) ?? null
    },
    async delete(id) {
      envelopes.delete(id)
    },
  },
  encrypted,
)
const fixtureSecret = randomBytes(32).toString('hex')
const searchDurations: number[] = []
const importDurations: number[] = []
const installDurations: number[] = []
let providerCalls = 0
let maxRunnerRss = process.memoryUsage().rss
const siteIds: string[] = []

function request(action: string, body: unknown) {
  return new Request('http://localhost:3110/api/migration/legacy/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  })
}
async function json(response: Response) {
  const data = await response.json()
  expect(response.ok, JSON.stringify(data)).toBe(true)
  return data
}
function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.ceil(p * sorted.length) - 1] ?? null
}
function snapshot(index: number) {
  const fixture = JSON.parse(readFileSync('tests/fixtures/wordpress-rest/snapshot.json', 'utf8'))
  const base = fixture.collections.posts[0].records[0]
  fixture.siteTitle = 'SP12L synthetic legacy ' + index
  fixture.collections.posts = Array.from({ length: 5 }, (_, page) => ({
    page: page + 1,
    totalPages: 5,
    records: Array.from({ length: 100 }, (_, row) => {
      const i = page * 100 + row
      return {
        ...base,
        id: 1000 + i,
        slug: 'legacy-item-' + i,
        title: { rendered: 'Synthetic legacy article ' + i },
        link: fixture.sourceOrigin + '/legacy-item-' + i,
        content: {
          rendered: '<p>Original local fixture content ' + i + '</p>',
          protected: false,
        },
        ...(i < 125 ? { featured_media: 30 } : { featured_media: 0 }),
      }
    }),
    ...(page < 4
      ? {
          next: fixture.sourceOrigin + '/wp-json/wp/v2/posts?page=' + (page + 2),
        }
      : {}),
  }))
  fixture.collections.pages = [{ page: 1, totalPages: 1, records: [] }]
  fixture.collections.media[0].records = [
    { ...fixture.collections.media[0].records[0], post: 1000 },
  ]
  return JSON.stringify(fixture)
}
type PreparedLegacy = { input: Record<string, unknown>; runId: string; sourceBytes: number }
type ImportResult = { siteId: string; posts: number; bytes: number; mediaReferences: number }
let busyImports = 0
async function prepareLegacy(index: number): Promise<PreparedLegacy> {
  const source = snapshot(index)
  expect(Buffer.byteLength(source)).toBeLessThanOrEqual(1024 * 1024)
  const input = {
    pkg: {
      wxr: source,
      mediaFiles: { 'rest-image.png': { fileName: 'rest-image.png', buffer: media } },
    },
    options: {
      targetSiteMode: 'new-isolated-site',
      newSiteSlug: 'sp12l-legacy-' + suffix + '-' + index,
    },
  }
  const plan = await json(await preflight(request('preflight', input)))
  expect(plan.sourceSummary.posts).toBe(500)
  return { input, runId: plan.runId, sourceBytes: Buffer.byteLength(source) }
}
async function executeLegacy(prepared: PreparedLegacy): Promise<ImportResult | null> {
  const started = performance.now()
  const response = await execute(request('execute', { ...prepared.input, runId: prepared.runId }))
  if (!response.ok) {
    const data = await response.json()
    if (response.status === 409 && String(data.error).includes('REST snapshot import is running')) {
      busyImports++
      return null
    }
    throw new Error('Legacy import failed: ' + JSON.stringify(data))
  }
  const result = await json(response)
  expect(result.stage).toBe('imported')
  expect(result.createdEntityIds.contentIds).toHaveLength(500)
  expect(result.createdEntityIds.mediaIds).toHaveLength(1)
  const rows = await payload.count({
    collection: 'content',
    where: { and: [{ site: { equals: result.siteId } }, { status: { equals: 'draft' } }] },
    overrideAccess: true,
  } as never)
  expect(rows.totalDocs).toBe(500)
  const actualRefs = await payload.count({
    collection: 'content',
    where: { and: [{ site: { equals: result.siteId } }, { heroMedia: { exists: true } }] },
    overrideAccess: true,
  } as never)
  expect(actualRefs.totalDocs).toBe(125)
  importDurations.push(performance.now() - started)
  return {
    siteId: result.siteId,
    posts: rows.totalDocs,
    bytes: prepared.sourceBytes,
    mediaReferences: actualRefs.totalDocs,
  }
}
async function importPair() {
  const prepared = await Promise.all([prepareLegacy(0), prepareLegacy(1)])
  const attempts = await Promise.allSettled(prepared.map(executeLegacy))
  const results: ImportResult[] = []
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]
    if (attempt.status === 'rejected') throw attempt.reason
    // The current REST adapter uses a conservative busy guard. Preserve the
    // original preflight receipt and retry only after the other import settled.
    const result = attempt.value ?? (await executeLegacy(prepared[i]))
    if (!result) throw new Error('Import remained busy after the peer settled.')
    results.push(result)
  }
  return results
}
function syntheticConnection(siteId: string, index: number): ProviderConnection {
  const id = 'stock-fixture-' + suffix + '-' + index
  envelopes.set(id, encrypted.encrypt({ apiKey: 'fixture-key-only-' + suffix + '-' + index }))
  return {
    id,
    siteId,
    providerKey: 'stock.pixabay',
    externalAccountId: id,
    label: 'SP12L fixture only',
    status: 'active',
    credentialRef: id,
    encryptedSecretRef: null,
    scopes: ['stock.search'],
    expiresAt: null,
    refreshMetadata: null,
    capabilities: [
      {
        key: 'media.stock.search',
        support: 'supported',
        observedAt: new Date().toISOString(),
      },
    ],
    lastHealthCheckAt: null,
    lastError: null,
    auditEventIds: [],
  }
}
async function searchWave(
  cache: PostgresStockSearchCache,
  connections: ProviderConnection[],
  wave: number,
) {
  await Promise.all(
    connections.map(async (row) => {
      const begin = performance.now()
      const result = await searchStockMedia(
        {
          siteId: row.siteId,
          connectionId: row.id,
          provider: 'pixabay',
          kind: 'image',
          query: 'fixture wave ' + wave,
        },
        {
          cache,
          authorize: async (site) => {
            if (site !== row.siteId) throw Error('site mismatch')
          },
          findConnection: async () => row,
          credentials: runtime,
          keySecret: fixtureSecret,
          resolve: async () => [{ address: '93.184.216.34' }],
          fetcher: (async () => {
            providerCalls++
            await delay(200)
            return new Response(
              JSON.stringify({
                hits: [
                  {
                    id: 123,
                    pageURL: 'https://pixabay.com/photos/synthetic-123/',
                    user: 'Fixture creator',
                    largeImageURL: 'https://cdn.pixabay.com/photo/example.jpg',
                    previewURL: 'https://cdn.pixabay.com/photo/preview.jpg',
                  },
                ],
              }),
              { headers: { 'content-type': 'application/json' } },
            )
          }) as typeof fetch,
        },
      )
      expect(result.results).toHaveLength(1)
      searchDurations.push(performance.now() - begin)
    }),
  )
}
describe.skipIf(!enabled)(
  'SP12L local 10-site workload rehearsal (not independent acceptance)',
  () => {
    beforeAll(async () => {
      assertFixtureSafeDatabase(process.env.DATABASE_URL)
      payload = await getPayload({ config })
      pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 })
      const owner = await payload.create({
        collection: 'users',
        data: {
          email: 'sp12l-' + suffix + '@example.test',
          role: 'owner',
          isGlobalOwner: true,
        },
        overrideAccess: true,
      })
      const session = await createPasskeySession(
        { id: String(owner.id), email: owner.email },
        loadConfig().payloadSecret,
        async (id, expiry) => {
          await payload.db.pool.query(
            'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES ($1,$2,$3)',
            [id, owner.id, expiry],
          )
        },
      )
      cookie = 'renegade-passkey=' + session.token
      media = await sharp({
        create: { width: 4, height: 4, channels: 3, background: '#112233' },
      })
        .png()
        .toBuffer()
    }, 120_000)
    afterAll(async () => {
      await pool?.end()
      await payload?.destroy()
    })
    it('installs actual kits, expands to 100 pages, and overlaps two imports with 30+ timed searches', async () => {
      const cpuStart = process.cpuUsage()
      const rssTimer = setInterval(() => {
        maxRunnerRss = Math.max(maxRunnerRss, process.memoryUsage().rss)
      }, 100)
      const start = performance.now()
      let totalPages = 0
      try {
        for (const starterId of kitIds) {
          const begun = performance.now()
          const site = await payload.create({
            collection: 'sites',
            data: {
              name: 'SP12L ' + starterId,
              slug: 'sp12l-' + starterId + '-' + suffix,
              lifecycle: 'active',
              communityRegistrationPolicy: 'open',
              commentReactionCodes: ['thumbs_up'],
            },
            overrideAccess: true,
          })
          const siteId = String(site.id)
          siteIds.push(siteId)
          const installed = await installStarter(payload, {
            siteId,
            starterId,
          })
          expect(installed.success).toBe(true)
          expect(installed.verification?.verified).toBe(true)
          const pages = await payload.find({
            collection: 'page-layouts',
            where: {
              and: [{ site: { equals: siteId } }, { surface: { equals: 'page' } }],
            },
            depth: 0,
            limit: 100,
            overrideAccess: true,
          } as never)
          const native = pages.docs[0] as any
          expect(native).toBeTruthy()
          // Extend each actual starter to at least ten site-owned layout drafts,
          // preserving the original starter blocks and media references.
          for (let i = pages.docs.length; i < 10; i++) {
            await payload.create({
              collection: 'page-layouts',
              data: {
                site: siteId,
                path: '/sp12l-extra-' + i,
                name: 'Workload page ' + i,
                themeId: native.themeId,
                surface: 'page',
                slot: 'main',
                layoutVersion: native.layoutVersion,
                status: 'draft',
                visibility: 'public',
                blocks: native.blocks,
                unknownBlocks: native.unknownBlocks ?? [],
                revision: 1,
              },
              overrideAccess: true,
            } as never)
          }
          const counted = await payload.count({
            collection: 'page-layouts',
            where: { and: [{ site: { equals: siteId } }, { surface: { equals: 'page' } }] },
            overrideAccess: true,
          } as never)
          expect(counted.totalDocs).toBeGreaterThanOrEqual(10)
          totalPages += counted.totalDocs
          installDurations.push(performance.now() - begun)
          console.log('SP12L starter installed:', starterId, 'pages:', counted.totalDocs)
        }
        expect(siteIds).toHaveLength(10)
        expect(totalPages).toBeGreaterThanOrEqual(100)
        const cache = new PostgresStockSearchCache(pool)
        const connections = siteIds.map(syntheticConnection)
        const searches = (async () => {
          await searchWave(cache, connections, 0)
          await searchWave(cache, connections, 1)
          await searchWave(cache, connections, 2)
          await searchWave(cache, connections, 2)
        })()
        const [imports] = await Promise.all([importPair(), searches])
        expect(imports.reduce((sum, r) => sum + r.posts, 0)).toBe(1000)
        expect(imports.reduce((sum, r) => sum + r.mediaReferences, 0)).toBe(250)
        expect(searchDurations).toHaveLength(40)
        expect(providerCalls).toBe(30)
        const db = await pool.query('SELECT pg_database_size(current_database()) AS bytes')
        const result = {
          kind: 'SP12L local self-rehearsal; no external provider; not reference VPS or independent acceptance',
          sites: siteIds.length,
          nativeStarterPages: totalPages,
          isolatedLegacyTargets: 2,
          imports,
          search: {
            observations: searchDurations.length,
            fixtureProviderCalls: providerCalls,
            stubDelayMs: 200,
            p50Ms: percentile(searchDurations, 0.5),
            p95Ms: percentile(searchDurations, 0.95),
            maxMs: Math.max(...searchDurations),
          },
          installDurationsMs: installDurations,
          importDurationsMs: importDurations,
          busyImports,
          concurrentImports: busyImports
            ? 'Contender refused by current REST busy guard; retried after peer settled'
            : 'Both accepted concurrently',
          elapsedMs: performance.now() - start,
          runnerCpuMicros: process.cpuUsage(cpuStart),
          runnerPeakRssBytes: maxRunnerRss,
          databaseBytes: db.rows[0].bytes,
          queueLag: 'Not measured: snapshot import route executed directly; no worker claim',
          referenceHost: 'Not verified: local rehearsal, not a dedicated 2 vCPU/4 GiB VPS',
        }
        console.log(JSON.stringify(result))
        if (process.env.SP12L_RECEIPT)
          writeFileSync(process.env.SP12L_RECEIPT, JSON.stringify(result, null, 2))
      } finally {
        clearInterval(rssTimer)
      }
    }, 1_200_000)
  },
)
