import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import { Pool } from 'pg'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import {
  issueAppDomainChallenge,
  issuePreviewPair,
  redeemPreviewPair,
  readAppSettings,
  saveAppSettings,
  verifyAppDomainChallenge,
  type AppDraft,
  type ImageReceipt,
  type SettingsScope,
  type AppSettingsPool,
} from '@/modules/app-builder/settings'
import type { Site } from '@/payload-types'

let payload: Payload
let db: Pool
let pool: AppSettingsPool
let sa: SettingsScope
let sb: SettingsScope
const icon = randomUUID(),
  splash = randomUUID(),
  foreign = randomUUID()
let imageAvailable = true
const tag = randomUUID().slice(0, 8)
let draft: AppDraft
const resolve = async (mediaId: string): Promise<ImageReceipt | null> => {
  if (!imageAvailable || !([icon, splash, foreign] as string[]).includes(mediaId)) return null
  return {
    mediaId,
    siteId: mediaId === foreign ? sb.siteId : sa.siteId,
    sha256: 'a'.repeat(64),
    approved: true,
    exportAllowed: true,
    mimeType: 'image/png',
    width: 1024,
    height: 1024,
  }
}
const createSite = async (slug: string): Promise<Site> =>
  payload.create({
    collection: 'sites',
    data: {
      name: slug,
      slug,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
const write = (revision: number, key = randomUUID(), values = draft) => ({
  audience: 'reader',
  expectedRevision: revision,
  idempotencyKey: key,
  draft: values,
})
beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL)
  payload = await getPayload({ config, key: 'app01a-settings-' + tag })
  db = new Pool({
    connectionString: process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  })
  pool = db as unknown as AppSettingsPool
  const [a, b] = await Promise.all([
    createSite('app-test-a-' + tag),
    createSite('app-test-b-' + tag),
  ])
  sa = {
    siteId: String(a.id),
    actorId: randomUUID(),
    canRead: true,
    canWrite: true,
    enabled: true,
    canonicalOrigin: 'https://a-' + tag + '.example.test',
  }
  sb = {
    ...sa,
    siteId: String(b.id),
    actorId: randomUUID(),
    canonicalOrigin: 'https://b-' + tag + '.example.test',
  }
  draft = {
    name: 'Fixture reader',
    shortName: 'Reader',
    locale: 'en-US',
    locales: ['en-US'],
    colors: { primary: '#123456', background: '#ffffff', foreground: '#111111' },
    androidId: 'com.example.reader' + tag.replace(/^[0-9]/, 'x'),
    versionName: '0.1.0',
    versionCode: 1,
    features: ['articles', 'podcasts'],
    navigation: ['articles', 'podcasts'],
    usageDescriptions: [],
    metadata: { supportPath: '/support', privacyPath: '/privacy', ageRating: 'unrated' },
    icon,
    splash,
  }
})
afterAll(async () => {
  await db?.end()
  await payload?.destroy()
})
describe('APP-01A durable settings', () => {
  it('refuses crossed assets, missing rights and low contrast before any draft exists', async () => {
    await expect(
      saveAppSettings(
        pool,
        sa,
        write(0, randomUUID(), { ...draft, icon: foreign }),
        resolve,
        async () => sa,
      ),
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      saveAppSettings(
        pool,
        sa,
        write(0, randomUUID(), { ...draft, colors: { ...draft.colors, foreground: '#ffffff' } }),
        resolve,
        async () => sa,
      ),
    ).rejects.toMatchObject({ status: 422 })
    expect((await readAppSettings(pool, sa, 'reader')).revision).toBe(0)
  })
  it('creates a server identity, reopens after a new pool, preserves revision and exact retry', async () => {
    const key = randomUUID(),
      request = write(0, key)
    const first = await saveAppSettings(pool, sa, request, resolve, async () => sa)
    expect(first).toMatchObject({
      revision: 1,
      domainStatus: 'unverified',
      buildStatus: 'unconfigured',
    })
    expect(first.appId).toBeTruthy()
    const reopenedPool = new Pool({
      connectionString: process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    })
    try {
      expect(
        await readAppSettings(reopenedPool as unknown as AppSettingsPool, sa, 'reader'),
      ).toEqual(first)
    } finally {
      await reopenedPool.end()
    }
    expect(await saveAppSettings(pool, sa, request, resolve, async () => sa)).toEqual(first)
    await expect(
      saveAppSettings(
        pool,
        sa,
        write(0, key, { ...draft, name: 'Changed' }),
        resolve,
        async () => sa,
      ),
    ).rejects.toMatchObject({ status: 409 })
    expect((await readAppSettings(pool, sb, 'reader')).revision).toBe(0)
    await expect(readAppSettings(pool, { ...sa, enabled: false }, 'reader')).rejects.toMatchObject({
      status: 404,
    })
    expect((await readAppSettings(pool, { ...sa, canWrite: false }, 'reader')).revision).toBe(1)
    await expect(
      saveAppSettings(pool, { ...sa, canWrite: false }, write(1), resolve, async () => sa),
    ).rejects.toMatchObject({ status: 404 })
  })
  it('serializes two concurrent changes and preserves old revisions and locked identity', async () => {
    const both = await Promise.allSettled(
      ['Reorder A', 'Reorder B'].map((name) =>
        saveAppSettings(
          pool,
          sa,
          write(1, randomUUID(), { ...draft, name, navigation: ['podcasts', 'articles'] }),
          resolve,
          async () => sa,
        ),
      ),
    )
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    const rejected = both.find((x) => x.status === 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', reason: { status: 409 } })
    const current = await readAppSettings(pool, sa, 'reader')
    expect(current.revision).toBe(2)
    expect(current.spec?.navigation).toEqual(['podcasts', 'articles'])
    const receipts = await db.query(
      'SELECT revision FROM app_builder_revisions WHERE site_id=$1 ORDER BY revision',
      [sa.siteId],
    )
    expect(receipts.rows.map((x) => x.revision)).toEqual([1, 2])
    await expect(
      saveAppSettings(
        pool,
        sa,
        write(2, randomUUID(), { ...draft, androidId: 'com.example.changed' }),
        resolve,
        async () => sa,
      ),
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      saveAppSettings(pool, sa, write(2), resolve, async () => ({ ...sa, canWrite: false })),
    ).rejects.toMatchObject({ status: 404 })
    imageAvailable = false
    await expect(
      saveAppSettings(pool, sa, write(2), resolve, async () => sa),
    ).rejects.toMatchObject({ status: 422 })
    imageAvailable = true
    expect((await readAppSettings(pool, sa, 'reader')).revision).toBe(2)
  })
  it('verifies an exact one-use TXT proof, never another site or arbitrary domain', async () => {
    const challenge = await issueAppDomainChallenge(pool, sa)
    expect(challenge.record).toBe('_renegade-app.' + new URL(sa.canonicalOrigin!).host)
    expect(
      await verifyAppDomainChallenge(
        pool,
        sa,
        async () => [['wrong']],
        async () => sa,
      ),
    ).toBe(false)
    expect(
      await verifyAppDomainChallenge(
        pool,
        sb,
        async () => [[challenge.value]],
        async () => sb,
      ),
    ).toBe(false)
    await expect(
      verifyAppDomainChallenge(
        pool,
        sa,
        async () => [[challenge.value]],
        async () => ({ ...sa, canWrite: false }),
      ),
    ).rejects.toMatchObject({ status: 404 })
    expect(
      await verifyAppDomainChallenge(
        pool,
        sa,
        async () => [[challenge.value.slice(0, 20), challenge.value.slice(20)]],
        async () => sa,
      ),
    ).toBe(true)
    expect(
      await verifyAppDomainChallenge(
        pool,
        sa,
        async () => [[challenge.value]],
        async () => sa,
      ),
    ).toBe(false)
    expect((await readAppSettings(pool, sa, 'reader')).domainStatus).toBe('verified')
    expect(
      (
        await readAppSettings(
          pool,
          { ...sa, canonicalOrigin: 'https://other.example.test' },
          'reader',
        )
      ).domainStatus,
    ).toBe('unverified')
    expect(
      (await readAppSettings(pool, { ...sa, canonicalOrigin: null }, 'reader')).domainStatus,
    ).toBe('unconfigured')
  })
  it('pairs only the current scoped revision with one-use and expiry', async () => {
    const now = new Date()
    const pair = await issuePreviewPair(pool, sa, 'reader', now)
    expect(await redeemPreviewPair(pool, sb, pair.token, now)).toBeNull()
    expect(
      await redeemPreviewPair(pool, { ...sa, actorId: randomUUID() }, pair.token, now),
    ).toBeNull()
    const pairResult = await redeemPreviewPair(pool, sa, pair.token, now)
    expect(pairResult).toMatchObject({ simulation: true, spec: { revision: 2, siteId: sa.siteId } })
    expect(await redeemPreviewPair(pool, sa, pair.token, now)).toBeNull()
    const replaced = await issuePreviewPair(pool, sa, 'reader', now)
    const expired = await issuePreviewPair(pool, sa, 'reader', now)
    expect(await redeemPreviewPair(pool, sa, replaced.token, now)).toBeNull()
    expect(await redeemPreviewPair(pool, sa, expired.token, new Date(expired.expiresAt))).toBeNull()
    const stale = await issuePreviewPair(pool, sa, 'reader', now)
    await saveAppSettings(
      pool,
      sa,
      write(2, randomUUID(), { ...draft, name: 'Latest version' }),
      resolve,
      async () => sa,
    )
    expect(await redeemPreviewPair(pool, sa, stale.token, now)).toBeNull()
  })
  it('measures 1,000 scoped small reads at concurrency ten in the fixture store', async () => {
    const timings: number[] = []
    const start = performance.now(),
      cpu = process.cpuUsage()
    for (let batch = 0; batch < 100; batch++) {
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          const before = performance.now()
          const view = await readAppSettings(pool, sa, 'reader')
          expect(view.spec?.siteId).toBe(sa.siteId)
          timings.push(performance.now() - before)
        }),
      )
    }
    timings.sort((a, b) => a - b)
    const p95 = timings[Math.ceil(timings.length * 0.95) - 1]
    const result = {
      reads: timings.length,
      concurrency: 10,
      p95Ms: p95,
      elapsedMs: performance.now() - start,
      cpu: process.cpuUsage(cpu),
      rssBytes: process.memoryUsage().rss,
    }
    console.log('APP01A STORE LOAD', JSON.stringify(result))
    if (process.env.APP_PRO_LOAD_RECEIPT)
      writeFileSync(process.env.APP_PRO_LOAD_RECEIPT, JSON.stringify(result, null, 2) + '\n')
    expect(timings).toHaveLength(1000)
    expect(p95).toBeLessThan(1000)
  })
})
